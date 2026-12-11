import { beforeEach, describe, expect, it, vi } from "vitest";

// Local pickup, end to end through the real handlers (database clients
// mocked): the checkout endpoint places a signed-in customer's cart as a
// pickup order with no address and no online payment, and the admin Orders
// actions record the in-person payment (Venmo or cash), hand the cards over,
// and cancel an unpaid one so its cards go back on sale.
// The database side is tests/localPickupCheckoutDb.test.ts.

const ORDER_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

const calls = vi.hoisted(() => ({
  userRpc: vi.fn(),
  getUser: vi.fn(),
  adminRpc: vi.fn(),
  releaseUserHolds: vi.fn(),
  releaseHold: vi.fn(),
  notifyStaff: vi.fn(),
  sendOrderConfirmation: vi.fn(),
  sendOrderStatusEmail: vi.fn(),
}));

const db = vi.hoisted(() => ({
  order: null as Record<string, unknown> | null,
  updates: [] as Record<string, unknown>[],
  audit: [] as Record<string, unknown>[],
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: calls.getUser }, rpc: calls.userRpc }),
}));

vi.mock("../api/_lib/supabaseAdmin.js", () => ({
  getSupabaseAdmin: () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "staff-1", email: "jordan@geega-games.com", app_metadata: { role: "staff" } } }, error: null }),
    },
    rpc: calls.adminRpc,
    from: (table: string) => {
      if (table === "admin_audit_log") {
        return { insert: async (row: Record<string, unknown>) => (db.audit.push(row), { error: null }) };
      }
      if (table !== "orders") throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: db.order, error: null }) }) }),
        update: (payload: Record<string, unknown>) => ({
          eq: async () => (db.updates.push(payload), { error: null }),
        }),
      };
    },
  }),
}));

vi.mock("../api/_lib/checkoutHolds.js", () => ({
  releaseHold: calls.releaseHold,
  releaseUserHolds: calls.releaseUserHolds,
}));
vi.mock("../api/_lib/staffPush.js", () => ({
  notifyStaff: calls.notifyStaff,
  usd: (cents: number) => `$${(cents / 100).toFixed(2)}`,
}));
vi.mock("../api/_lib/orderConfirmation.js", () => ({
  sendOrderConfirmation: calls.sendOrderConfirmation,
  sendOrderAdminNotification: vi.fn(),
}));
vi.mock("../api/_lib/orderStatusEmail.js", () => ({ sendOrderStatusEmail: calls.sendOrderStatusEmail }));
vi.mock("../api/_lib/rateLimit.js", () => ({
  checkRateLimit: () => ({ allowed: true }),
  getClientIp: () => "203.0.113.9",
}));
vi.mock("../api/_lib/stripe.js", () => ({
  getStripe: () => {
    throw new Error("Stripe is never part of a pickup order");
  },
}));

const { default: checkout } = await import("../api/checkout/create-payment-intent.ts");
const { default: adminApi } = await import("../api/admin/index.ts");

function fakeRes() {
  return {
    statusCode: 200,
    body: undefined as unknown as Record<string, unknown>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: Record<string, unknown>) {
      this.body = payload;
      return this;
    },
    setHeader() {},
  };
}

async function postCheckout(body: Record<string, unknown>, signedIn = true) {
  const res = fakeRes();
  await checkout(
    {
      method: "POST",
      headers: { "content-type": "application/json", ...(signedIn ? { authorization: "Bearer member-token" } : {}) },
      body,
    } as never,
    res as never,
  );
  return res;
}

async function admin(action: string, body: Record<string, unknown>) {
  const res = fakeRes();
  await adminApi(
    {
      method: "POST",
      headers: { authorization: "Bearer staff-token", "content-type": "application/json" },
      query: { resource: "orders", action },
      body,
    } as never,
    res as never,
  );
  return res;
}

const open = { data: [{ paused: false, message: "" }], error: null };

beforeEach(() => {
  process.env.SUPABASE_URL = "https://db.invalid";
  process.env.STRIPE_SECRET_KEY = "sk_test_x"; // configured, and still never used for pickup
  for (const mock of Object.values(calls)) mock.mockReset();
  db.order = null;
  db.updates = [];
  db.audit = [];
  calls.getUser.mockResolvedValue({ data: { user: { id: "member-1", email: "buyer@example.com" } }, error: null });
  calls.userRpc.mockImplementation(async (fn: string) =>
    fn === "store_ordering_status" ? open : { data: [{ order_id: ORDER_ID, amount_due_cents: 1425 }], error: null },
  );
  calls.adminRpc.mockResolvedValue({ data: null, error: null });
  calls.releaseUserHolds.mockResolvedValue(undefined);
  calls.notifyStaff.mockResolvedValue({ status: "sent" });
  calls.sendOrderConfirmation.mockResolvedValue({ status: "sent" });
  calls.sendOrderStatusEmail.mockResolvedValue({ status: "sent" });
});

describe("checkout: local pickup", () => {
  it("places the signed-in customer's cart as a pickup order: no address, no payment form", async () => {
    const res = await postCheckout({ fulfillment: "pickup", storeCreditRequestedCents: 0 });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, orderId: ORDER_ID, amountDueCents: 1425, pickup: true, paid: false });
    expect(calls.userRpc).toHaveBeenCalledWith("checkout_create_pickup_order", { p_store_credit_requested_cents: 0 });
    expect(calls.userRpc.mock.calls.some(([fn]) => fn === "checkout_create_order")).toBe(false);
    // Their earlier unpaid card checkout for the same cart is released first.
    expect(calls.releaseUserHolds).toHaveBeenCalledWith("member-1");
    // Staff hear a payment is coming.
    expect(calls.notifyStaff).toHaveBeenCalledWith(
      expect.objectContaining({ key: `pickup-order:${ORDER_ID}`, kind: "order", url: `/admin_dashboard/orders?order=${ORDER_ID}` }),
    );
  });

  it("is paid on the spot when store credit covers it (and nobody needs telling)", async () => {
    calls.userRpc.mockImplementation(async (fn: string) =>
      fn === "store_ordering_status" ? open : { data: [{ order_id: ORDER_ID, amount_due_cents: 0 }], error: null },
    );
    const res = await postCheckout({ fulfillment: "pickup", storeCreditRequestedCents: 5000 });
    expect(res.body).toMatchObject({ ok: true, paid: true, amountDueCents: 0 });
    expect(calls.userRpc).toHaveBeenCalledWith("checkout_create_pickup_order", { p_store_credit_requested_cents: 5000 });
    expect(calls.notifyStaff).not.toHaveBeenCalled();
  });

  it("is for signed-in customers only", async () => {
    const res = await postCheckout({ fulfillment: "pickup", guest: { email: "g@example.com", items: [] } }, false);
    expect(res.statusCode).toBe(401);
    expect(res.body).toMatchObject({ ok: false, code: "pickup_unavailable" });
    expect(calls.userRpc).not.toHaveBeenCalled();
    expect(calls.adminRpc).not.toHaveBeenCalled();
  });

  it("says so when staff switched it off while the page was open", async () => {
    calls.userRpc.mockImplementation(async (fn: string) =>
      fn === "store_ordering_status" ? open : { data: null, error: { message: "local pickup unavailable" } },
    );
    const res = await postCheckout({ fulfillment: "pickup" });
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ ok: false, code: "pickup_unavailable" });
    expect(calls.notifyStaff).not.toHaveBeenCalled();
  });

  it("respects vacation mode before touching anything", async () => {
    calls.userRpc.mockResolvedValue({ data: [{ paused: true, message: "Back Monday" }], error: null });
    const res = await postCheckout({ fulfillment: "pickup" });
    expect(res.statusCode).toBe(503);
    expect(res.body).toMatchObject({ code: "orders_paused", message: "Back Monday" });
    expect(calls.releaseUserHolds).not.toHaveBeenCalled();
  });

  it("still needs a shipping method for a shipped order", async () => {
    const res = await postCheckout({});
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ message: "Invalid shipping method." });
  });
});

const pickupOrder = {
  id: ORDER_ID,
  channel: "online",
  shipping_method: null,
  status: "pending_payment",
  payment_status: "unpaid",
  payment_reference: null,
  amount_due_cents: 1425,
  packed_at: null,
  ready_at: null,
  cancelled_at: null,
};

describe("admin: recording the in-person payment", () => {
  it("marks it paid by Venmo through mark_order_paid, emails the receipt, and audits it", async () => {
    db.order = { ...pickupOrder };
    const res = await admin("mark-paid", { orderId: ORDER_ID, paymentMethod: "venmo" });
    expect(res.statusCode).toBe(200);
    expect(calls.adminRpc).toHaveBeenCalledWith("mark_order_paid", {
      p_order_id: ORDER_ID,
      p_provider: "manual",
      p_reference: "Venmo — local pickup (recorded by jordan@geega-games.com)",
    });
    expect(calls.sendOrderConfirmation).toHaveBeenCalledWith(ORDER_ID);
    expect(db.audit[0]).toMatchObject({ action: "order.marked_paid" });
  });

  it("records cash too, and still succeeds when the email fails", async () => {
    db.order = { ...pickupOrder };
    calls.sendOrderConfirmation.mockRejectedValueOnce(new Error("Resend is down"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await admin("mark-paid", { orderId: ORDER_ID, paymentMethod: "cash" });
    err.mockRestore();
    expect(res.statusCode).toBe(200);
    expect(calls.adminRpc.mock.calls[0][1]).toMatchObject({ p_reference: expect.stringMatching(/^Cash — local pickup/) });
  });

  it.each([
    ["a shipped order", { shipping_method: "tracked" }, 400],
    ["an in-store sale", { channel: "pos" }, 400],
    ["an order that's already paid", { payment_status: "paid", status: "paid" }, 409],
    ["a cancelled order", { status: "cancelled" }, 409],
  ])("won't mark %s paid by hand", async (_what, change, status) => {
    db.order = { ...pickupOrder, ...change };
    const res = await admin("mark-paid", { orderId: ORDER_ID, paymentMethod: "venmo" });
    expect(res.statusCode).toBe(status);
    expect(calls.adminRpc).not.toHaveBeenCalled();
  });

  it("needs to know how they paid", async () => {
    db.order = { ...pickupOrder };
    const res = await admin("mark-paid", { orderId: ORDER_ID, paymentMethod: "zelle" });
    expect(res.statusCode).toBe(400);
    expect(calls.adminRpc).not.toHaveBeenCalled();
  });
});

describe("admin: handing it over", () => {
  it("marks a paid pickup order picked up (delivered)", async () => {
    db.order = { ...pickupOrder, status: "packing", payment_status: "paid" };
    const res = await admin("picked-up", { orderId: ORDER_ID });
    expect(res.statusCode).toBe(200);
    expect(db.updates[0]).toMatchObject({ status: "delivered" });
    expect(db.audit[0]).toMatchObject({ action: "order.picked_up" });
  });

  it("won't hand over an unpaid one", async () => {
    db.order = { ...pickupOrder };
    const res = await admin("picked-up", { orderId: ORDER_ID });
    expect(res.statusCode).toBe(409);
    expect(db.updates).toHaveLength(0);
  });

  it("won't ship a pickup order", async () => {
    db.order = { ...pickupOrder, status: "ready_to_ship", payment_status: "paid" };
    const res = await admin("ship", { orderId: ORDER_ID, carrier: "USPS", trackingNumber: "9400" });
    expect(res.statusCode).toBe(409);
    expect(db.updates).toHaveLength(0);
  });
});

describe("admin: cancelling an unpaid order gives its cards back", () => {
  it("cancels a pickup order through cancel_unpaid_order (restock), then emails", async () => {
    db.order = { ...pickupOrder };
    const res = await admin("set-status", { orderId: ORDER_ID, status: "cancelled" });
    expect(res.statusCode).toBe(200);
    expect(calls.adminRpc).toHaveBeenCalledWith("cancel_unpaid_order", { p_order_id: ORDER_ID, p_reason: "Cancelled by staff" });
    expect(calls.releaseHold).not.toHaveBeenCalled();
    expect(db.updates).toHaveLength(0); // no bare status flip that would strand the cards
    expect(calls.sendOrderStatusEmail).toHaveBeenCalledWith(ORDER_ID, "cancelled");
  });

  it("releases an unpaid card checkout the same way the hold expiry does (Stripe first)", async () => {
    db.order = { ...pickupOrder, shipping_method: "tracked", payment_reference: "pi_123" };
    calls.releaseHold.mockResolvedValue("released");
    const res = await admin("set-status", { orderId: ORDER_ID, status: "cancelled" });
    expect(res.statusCode).toBe(200);
    expect(calls.releaseHold).toHaveBeenCalledWith({ id: ORDER_ID, payment_reference: "pi_123" }, "Cancelled by staff");
    expect(db.updates).toHaveLength(0);
  });

  it("refuses while that payment is going through", async () => {
    db.order = { ...pickupOrder, shipping_method: "tracked", payment_reference: "pi_123" };
    calls.releaseHold.mockResolvedValue("payment_in_flight");
    const res = await admin("set-status", { orderId: ORDER_ID, status: "cancelled" });
    expect(res.statusCode).toBe(409);
    expect(calls.sendOrderStatusEmail).not.toHaveBeenCalled();
  });

  it("cancels a paid order exactly as before (status only; refunds stay manual)", async () => {
    db.order = { ...pickupOrder, shipping_method: "tracked", status: "paid", payment_status: "paid" };
    const res = await admin("set-status", { orderId: ORDER_ID, status: "cancelled" });
    expect(res.statusCode).toBe(200);
    expect(db.updates[0]).toMatchObject({ status: "cancelled" });
    expect(calls.adminRpc).not.toHaveBeenCalled();
    expect(calls.releaseHold).not.toHaveBeenCalled();
  });
});
