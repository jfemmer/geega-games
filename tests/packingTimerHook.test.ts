import { beforeEach, describe, expect, it, vi } from "vitest";

// The owner's automatic packing timer is driven by the order status endpoint
// (api/admin/index.ts → resource=orders&action=set-status): "Start packing"
// starts it, "Mark ready to ship" or cancelling stops it — only for the owner,
// and a timer problem never fails the order update.

const ORDER = "aaaaaaaa-1111-4111-8111-111111111111";

const state: {
  role: string;
  order: Record<string, unknown> | null;
  updatePayload: Record<string, unknown> | null;
  rpcCalls: { fn: string; args: Record<string, unknown> }[];
  rpcError: { message: string; code?: string } | null;
} = { role: "admin", order: null, updatePayload: null, rpcCalls: [], rpcError: null };

vi.mock("../api/_lib/supabaseAdmin.js", () => ({
  getSupabaseAdmin: () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "owner-1", app_metadata: { role: state.role } } }, error: null }),
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });
      return state.rpcError ? { data: null, error: state.rpcError } : { data: { state: "running" }, error: null };
    },
    from: (table: string) => {
      if (table === "admin_audit_log") return { insert: async () => ({ error: null }) };
      if (table !== "orders") throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.order, error: null }) }) }),
        update: (payload: Record<string, unknown>) => ({
          eq: async () => {
            state.updatePayload = payload;
            return { error: null };
          },
        }),
      };
    },
  }),
}));

vi.mock("../api/_lib/orderStatusEmail.js", () => ({ sendOrderStatusEmail: async () => ({ status: "sent" }) }));

const { default: handler } = await import("../api/admin/index.ts");

async function setStatus(status: string) {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    setHeader() {},
  };
  await handler(
    {
      method: "POST",
      headers: { authorization: "Bearer token", "content-type": "application/json" },
      query: { resource: "orders", action: "set-status" },
      body: { orderId: ORDER, status },
    } as never,
    res as never,
  );
  return res;
}

const order = (status: string) => ({ id: ORDER, status, packed_at: null, ready_at: null, cancelled_at: null, channel: "online", shipping_method: "pwe" });
const timerOps = () => state.rpcCalls.filter((c) => c.fn === "biz_timer_op").map((c) => [c.args.p_op, (c.args.p_args as { orderId: string }).orderId, c.args.p_user]);

beforeEach(() => {
  state.role = "admin";
  state.order = order("paid");
  state.updatePayload = null;
  state.rpcCalls = [];
  state.rpcError = null;
});

describe("automatic packing timer", () => {
  it("starts when the owner starts packing and stops when the order leaves packing", async () => {
    expect((await setStatus("packing")).statusCode).toBe(200);
    state.order = order("packing");
    expect((await setStatus("ready_to_ship")).statusCode).toBe(200);
    state.order = order("packing");
    await setStatus("cancelled");
    expect(timerOps()).toEqual([
      ["pack_start", ORDER, "owner-1"],
      ["pack_done", ORDER, "owner-1"],
      ["pack_done", ORDER, "owner-1"],
    ]);
  });

  it("does nothing when the status doesn't move into or out of packing", async () => {
    state.order = order("packing");
    await setStatus("packing"); // pressed twice
    state.order = order("paid");
    await setStatus("cancelled");
    expect(timerOps()).toEqual([]);
  });

  it("never tracks staff time", async () => {
    state.role = "staff";
    await setStatus("packing");
    expect(state.updatePayload).toMatchObject({ status: "packing" });
    expect(timerOps()).toEqual([]);
  });

  it("never fails the order update when the timer can't be reached", async () => {
    state.rpcError = { message: "connection reset" };
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const res = await setStatus("packing");
    expect(res.statusCode).toBe(200);
    expect(state.updatePayload).toMatchObject({ status: "packing" });
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });
});
