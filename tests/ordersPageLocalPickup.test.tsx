// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Order } from "../src/admin/types";

// A local pickup order on the admin Orders page: it waits under "Awaiting
// payment" with its cards held; staff record the in-person payment (Venmo or
// cash, after a confirmation), then mark it picked up. It never offers
// shipping, labels or an address.

const mocked = vi.hoisted(() => ({
  order: null as Order | null,
  counts: {} as Record<string, number>,
  markPickupPaid: vi.fn(),
  markPickedUp: vi.fn(),
}));

vi.mock("../src/supabase", () => ({
  isSupabaseConfigured: false,
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  },
}));

vi.mock("../src/admin/repositories", () => ({
  orderRepository: {
    list: async () => (mocked.order ? [mocked.order] : []),
    get: async () => mocked.order,
    counts: async () => mocked.counts,
    shippingSetup: async () => ({ easypostConnected: true }),
    setStatus: async () => mocked.order,
    toggleItemPacked: async () => mocked.order,
    addNote: async () => mocked.order,
    ship: async () => mocked.order,
    buyLabel: async () => mocked.order,
    markPickupPaid: mocked.markPickupPaid,
    markPickedUp: mocked.markPickedUp,
  },
  scryfallRepository: { resolveExact: async () => null },
}));

const { ToastProvider } = await import("../src/admin/components/ui/ToastProvider");
const { OrdersPage } = await import("../src/admin/pages/OrdersPage");

function pickupOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: "order-1",
    orderNumber: "#1A2B3C4D",
    channel: "online",
    customerId: null,
    customerName: "Jordan Vega",
    customerEmail: "jordan@example.com",
    shipRecipient: "",
    shipLine1: "",
    shipLine2: null,
    shipCity: "",
    shipState: "",
    shipPostalCode: "",
    shipCountry: "",
    paymentStatus: "unpaid",
    paymentProvider: null,
    status: "pending_payment",
    carrier: null,
    trackingNumber: null,
    shippingMethod: null,
    labelUrl: null,
    postageCostCents: null,
    shippingService: null,
    items: [],
    subtotalCents: 2000,
    discountCents: 100,
    shippingCents: 0,
    taxCents: 0,
    totalCents: 1900,
    amountDueCents: 1900,
    internalNotes: null,
    timeline: [],
    emails: [],
    createdAt: "2026-12-10T22:00:00Z",
    paidAt: null,
    shippedAt: null,
    deliveredAt: null,
    cancelledAt: null,
    ...overrides,
  } as Order;
}

async function openOrder(order: Order) {
  mocked.order = order;
  render(
    <ToastProvider>
      <OrdersPage query={new URLSearchParams(`order=${order.id}`)} onNavigate={() => {}} />
    </ToastProvider>,
  );
  return screen.findByRole("dialog", { name: order.orderNumber });
}

beforeEach(() => {
  mocked.counts = {};
  mocked.markPickupPaid.mockReset();
  mocked.markPickedUp.mockReset();
});
afterEach(cleanup);

describe("a local pickup order", () => {
  it("is recorded paid by Venmo only after a confirmation", async () => {
    const order = pickupOrder();
    mocked.markPickupPaid.mockResolvedValue({ ...order, status: "paid", paymentStatus: "paid" });
    const drawer = await openOrder(order);

    expect(within(drawer).getByText(/These cards are held for the customer/)).toBeInTheDocument();
    expect(within(drawer).getByText(/Local pickup — paid in person/)).toBeInTheDocument();
    expect(within(drawer).queryByText("Ship to")).toBeNull();
    expect(within(drawer).queryByRole("button", { name: /Ship order|Print/ })).toBeNull();

    fireEvent.click(within(drawer).getByRole("button", { name: "Paid by Venmo" }));
    const confirm = await screen.findByRole("dialog", { name: "Record a Venmo payment?" });
    expect(confirm).toHaveTextContent("$19.00 for #1A2B3C4D");
    expect(mocked.markPickupPaid).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole("button", { name: "Paid by Venmo" }));
    await waitFor(() => expect(mocked.markPickupPaid).toHaveBeenCalledWith("order-1", "venmo"));
  });

  it("can be recorded as cash", async () => {
    mocked.markPickupPaid.mockResolvedValue(pickupOrder({ status: "paid", paymentStatus: "paid" }));
    const drawer = await openOrder(pickupOrder());
    fireEvent.click(within(drawer).getByRole("button", { name: "Paid in cash" }));
    const confirm = await screen.findByRole("dialog", { name: "Record a cash payment?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Paid in cash" }));
    await waitFor(() => expect(mocked.markPickupPaid).toHaveBeenCalledWith("order-1", "cash"));
  });

  it("is handed over once paid, never shipped", async () => {
    const paid = pickupOrder({ status: "paid", paymentStatus: "paid", paymentProvider: "manual" });
    mocked.markPickedUp.mockResolvedValue({ ...paid, status: "delivered" });
    const drawer = await openOrder(paid);
    expect(within(drawer).queryByRole("button", { name: /Paid by Venmo/ })).toBeNull();
    fireEvent.click(within(drawer).getByRole("button", { name: "Mark picked up" }));
    await waitFor(() => expect(mocked.markPickedUp).toHaveBeenCalledWith("order-1"));
  });

  it("says Ready for pickup, not ready to ship, when packed", async () => {
    const drawer = await openOrder(
      pickupOrder({
        status: "packing",
        paymentStatus: "paid",
        items: [
          {
            id: "i1",
            cardName: "Sol Ring",
            setName: "CMR",
            setCode: "cmr",
            collectorNumber: "1",
            imageUrl: null,
            condition: "NM",
            finish: "nonfoil",
            variantType: null,
            quantity: 1,
            unitPriceCents: 2000,
            lineTotalCents: 2000,
            packed: true,
            colors: null,
            typeLine: null,
            rarity: null,
          },
        ],
      }),
    );
    expect(within(drawer).getByRole("button", { name: "Mark ready for pickup" })).toBeInTheDocument();
    expect(within(drawer).getByRole("button", { name: "Mark picked up" })).toBeInTheDocument();
  });

  it("has its own tab while some are waiting", async () => {
    mocked.counts = { awaiting_payment: 1, needs_packing: 0 };
    await openOrder(pickupOrder());
    expect(await screen.findByRole("tab", { name: /Awaiting payment/ })).toBeInTheDocument();
  });
});
