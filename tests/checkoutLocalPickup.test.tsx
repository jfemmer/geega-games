// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

// The real checkout page with local pickup switched on (admin Checkout
// Settings): a signed-in customer can choose it instead of shipping. No
// address, no shipping, no payment step; the order is placed unpaid and the
// page says how to pay in person. Guests never see it, and it disappears when
// staff switch it off. The endpoint and database: tests/localPickupApi.test.ts,
// tests/localPickupCheckoutDb.test.ts.

const ORDER_ID = "11111111-2222-3333-4444-555555555555";

const world = vi.hoisted(() => ({
  user: null as { id: string } | null,
  pickup: { enabled: true, note: "Venmo @geega-games with your order number." } as { enabled: boolean; note: string } | null,
  refreshes: 0,
}));

vi.mock("../src/supabase", () => ({
  isSupabaseConfigured: false,
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: world.user ? { access_token: "member-token" } : null } }),
    },
    rpc: async (fn: string) =>
      fn === "checkout_pickup_option"
        ? { data: world.pickup ? [world.pickup] : [], error: null }
        : { data: 0, error: null },
    from: () => ({
      select: () => ({ eq: () => ({ order: () => ({ order: async () => ({ data: [], error: null }) }) }) }),
      insert: async () => ({ error: null }),
    }),
  },
}));

vi.mock("../src/store/lib/AuthContext", () => ({
  useAuth: () => ({ user: world.user, loading: false, signUp: async () => ({}) }),
}));

vi.mock("../src/store/lib/CartContext", () => ({
  useCart: () => ({
    lines: [
      {
        inventoryItemId: "inv-1",
        quantity: 1,
        name: "Gaea's Cradle",
        setCode: "usg",
        setName: "Urza's Saga",
        condition: "LP",
        finish: "nonfoil",
        imageUrl: null,
        priceCents: 2000,
        sellable: 1,
        variantType: null,
      },
    ],
    itemCount: 1,
    subtotalCents: 2000,
    discountableSubtotalCents: 2000,
    saleSavingsCents: 0,
    hasSaleOnly: false,
    loading: false,
    error: null,
    refresh: async () => {
      world.refreshes += 1;
    },
    clear: async () => {},
  }),
}));

vi.mock("../src/store/lib/router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  useRouter: () => ({ navigate: () => {}, path: "/checkout" }),
}));

vi.mock("../src/store/lib/stripeClient", () => ({ isStripeConfigured: true, getStripePromise: () => null }));
vi.mock("../src/store/lib/paypalClient", () => ({ isPayPalConfigured: false, paypalClientId: "" }));
vi.mock("../src/store/lib/guestClaims", () => ({ rememberClaim: () => {} }));
vi.mock("../src/store/lib/storeStatus", () => ({
  useStoreStatus: () => ({ ordersPaused: false, message: "", pausedUntil: null, maxOrderLines: null }),
  refreshStoreStatus: async () => ({ ordersPaused: false, message: "", pausedUntil: null, maxOrderLines: null }),
  formatReopenDate: () => "",
}));
vi.mock("../src/store/components/GoogleAddressAutocomplete", () => ({ default: () => null }));
vi.mock("@stripe/react-stripe-js", () => ({
  Elements: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PaymentElement: () => null,
  useStripe: () => null,
  useElements: () => null,
}));
vi.mock("@paypal/react-paypal-js", () => ({
  FUNDING: {},
  PayPalButtons: () => null,
  PayPalScriptProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  usePayPalScriptReducer: () => [{ isPending: false, isRejected: false }],
}));

const { default: CheckoutPage } = await import("../src/store/pages/CheckoutPage");

const fetchSpy = vi.fn();
const elementProto = Element.prototype as unknown as { scrollIntoView?: unknown };

beforeEach(() => {
  elementProto.scrollIntoView = vi.fn();
  world.user = { id: "member-1" };
  world.pickup = { enabled: true, note: "Venmo @geega-games with your order number." };
  world.refreshes = 0;
  fetchSpy.mockReset();
  fetchSpy.mockResolvedValue({
    ok: true,
    json: async () => ({ ok: true, orderId: ORDER_ID, amountDueCents: 1900, pickup: true, paid: false }),
  });
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete elementProto.scrollIntoView;
});

const pickupChoice = () => screen.findByLabelText(/Local pickup/);

describe("local pickup at checkout", () => {
  it("is offered to a signed-in customer while it's on, and replaces the address and shipping", async () => {
    render(<CheckoutPage />);
    const choice = await pickupChoice();
    expect(screen.getByLabelText("Ship it to me")).toBeChecked();
    expect(screen.getByText("Shipping address")).toBeInTheDocument();

    fireEvent.click(choice);
    expect(screen.queryByText("Shipping address")).toBeNull();
    expect(screen.queryByText("Shipping method")).toBeNull();
    expect(screen.queryByLabelText("Address line 1")).toBeNull();
    expect(screen.getByText("None (pickup)")).toBeInTheDocument();
    // What staff wrote, where the customer decides.
    expect(screen.getByText("Venmo @geega-games with your order number.")).toBeInTheDocument();
    expect(screen.getByText(/Pay in person by Venmo or cash/)).toBeInTheDocument();
    // Member discount still applies: 5% of $20.00, and no shipping.
    expect(screen.getAllByText("$19.00").length).toBeGreaterThan(0);
  });

  it("places the order with no address and no payment step, then says how to pay", async () => {
    render(<CheckoutPage />);
    fireEvent.click(await pickupChoice());
    const place = screen.getByRole("button", { name: "Place pickup order" });
    expect(place).toBeEnabled(); // no address needed
    fireEvent.click(place);

    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    const [url, init] = fetchSpy.mock.calls[0] as [string, { headers: Record<string, string>; body: string }];
    expect(url).toBe("/api/checkout/create-payment-intent");
    expect(init.headers.Authorization).toBe("Bearer member-token");
    expect(JSON.parse(init.body)).toEqual({ fulfillment: "pickup", storeCreditRequestedCents: 0 });

    expect(await screen.findByRole("heading", { name: "Pickup order placed" })).toBeInTheDocument();
    expect(screen.getByText("$19.00")).toBeInTheDocument();
    expect(screen.getByText(/Nothing was charged online/)).toBeInTheDocument();
    expect(screen.getByText("Venmo @geega-games with your order number.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View order" })).toHaveAttribute("href", `/account/orders/${ORDER_ID}`);
    expect(world.refreshes).toBeGreaterThan(0); // the cart is re-read: the order holds the cards now
  });

  it("goes back to shipping when staff switched it off while the page was open", async () => {
    fetchSpy.mockResolvedValue({
      ok: false,
      json: async () => ({
        ok: false,
        code: "pickup_unavailable",
        message: "Local pickup isn’t available right now. Please choose shipping instead.",
      }),
    });
    render(<CheckoutPage />);
    fireEvent.click(await pickupChoice());
    fireEvent.click(screen.getByRole("button", { name: "Place pickup order" }));

    expect(await screen.findByText("Local pickup isn’t available right now. Please choose shipping instead.")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Local pickup/)).toBeNull();
    expect(screen.getByText("Shipping address")).toBeInTheDocument();
  });

  it("isn't offered while it's off", async () => {
    world.pickup = { enabled: false, note: "" };
    render(<CheckoutPage />);
    await screen.findByText("Shipping address");
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText("Delivery")).toBeNull();
    expect(screen.queryByLabelText(/Local pickup/)).toBeNull();
  });

  it("isn't offered to guests", async () => {
    world.user = null;
    render(<CheckoutPage />);
    await screen.findByText("Shipping address");
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByLabelText(/Local pickup/)).toBeNull();
  });
});
