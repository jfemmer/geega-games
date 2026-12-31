// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { parseEstimatorConfig } from "../src/store/lib/consignmentConfig";
import { estimatePayout } from "../src/store/lib/consignmentMath";
import { formatCents } from "../src/store/lib/money";
import type { MyConsignedCard, MyConsignment } from "../src/store/lib/consignmentApi";

// Account > Consignments, minimum prices: once a card is graded and valued,
// the consignor sees its condition and our estimate, enters the lowest price
// they'll accept per card (fees not included), sees about what they'd receive
// at that price, and saves; a set minimum can be changed for unsold cards.

vi.mock("../src/store/lib/router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

const RATES = {
  channels: {
    website: { channel: "website", marketplaceBps: 0, marketplaceThresholdCents: null, marketplaceAboveThresholdBps: null, marketplaceBase: "item", perOrderCents: 0, perOrderSmallCents: null, perOrderSmallMaxCents: null, processingBps: 290, processingFixedCents: 30, processingBase: "item_shipping_tax", effectiveFrom: "2026-10-01T05:00:00Z" },
    ebay: { channel: "ebay", marketplaceBps: 1325, marketplaceThresholdCents: 750000, marketplaceAboveThresholdBps: 235, marketplaceBase: "item_shipping_tax", perOrderCents: 40, perOrderSmallCents: 30, perOrderSmallMaxCents: 1000, processingBps: 0, processingFixedCents: 0, processingBase: "item_shipping_tax", effectiveFrom: "2026-10-01T05:00:00Z" },
  },
  settings: {
    buyerTerms: { website: { salesTaxBps: 0, shippingCents: 550, freeShippingAtCents: 7500 }, ebay: { salesTaxBps: 700, shippingCents: 500, freeShippingAtCents: null } },
    payoutMethods: ["paypal"], inspectionDays: 5, initialTermDays: 90, minCardValueCents: 0, defaultPostageCents: 500, estimatorInsuranceDefault: true,
  },
  insurance: { service: "USPS Ground Advantage", brackets: [{ premiumCents: 0, maxValueCents: 10000 }, { premiumCents: 450, maxValueCents: 20000 }], stepCents: 10000, stepPremiumCents: 150, maxInsurableCents: 500000, includedCoverageCents: 10000, effectiveFrom: "2026-10-04T05:00:00Z" },
  commission: { tiers: [{ rateBps: 2000, maxPriceCents: 15000 }, { rateBps: 1000, maxPriceCents: null }], effectiveFrom: "2026-10-01T05:00:00Z" },
};
const CONFIG = parseEstimatorConfig(RATES)!;

const rows: { value: MyConsignment[] } = { value: [] };
const setMinPrices = vi.fn();
vi.mock("../src/store/lib/consignmentApi", () => ({
  loadMyConsignments: vi.fn(async () => rows.value),
  setMinPrices: (input: unknown) => setMinPrices(input),
  setInsuranceElection: vi.fn(),
  signedAgreementUrl: vi.fn(),
  useEstimatorConfig: () => ({ status: "ready", config: CONFIG }),
}));

const { MyConsignments } = await import("../src/store/components/consignment/MyConsignments");

const terms = {
  capturedAt: "2026-12-01T00:00:00Z",
  channels: {},
  commissionTiers: [{ maxPriceCents: 15000, rateBps: 2000 }, { maxPriceCents: null, rateBps: 1000 }],
  insurance: { service: "USPS Ground Advantage", includedCoverageCents: 10000, effectiveFrom: null },
  minCardValueCents: 0,
  initialTermDays: 90,
  inspectionDays: 5,
  payoutMethods: ["paypal"],
  supportEmail: "support@geega-games.com",
};

const card = (over: Partial<MyConsignedCard>): MyConsignedCard => ({
  id: "d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1",
  cardName: "Sol Ring",
  setCode: "cmr",
  setName: "Commander Legends",
  collectorNumber: "472",
  finish: "nonfoil",
  imageUrl: null,
  status: "accepted",
  quantitySubmitted: 3,
  quantityAccepted: 3,
  quantityRejected: 0,
  declaredCondition: "NM",
  condition: "LP",
  listPriceCents: 225,
  estimatedValueCents: 225,
  minPriceCents: null,
  minPriceSetAt: null,
  needsMinimum: true,
  rejectionReason: null,
  receivedAt: "2026-12-20T00:00:00Z",
  ...over,
});

function consignment(cards: MyConsignedCard[], over: Partial<MyConsignment> = {}): MyConsignment {
  return {
    id: "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1",
    consignmentNumber: 1001,
    status: "inventory_received",
    signedAt: "2026-12-01T00:00:00Z",
    termStartedAt: null,
    initialTermDays: 90,
    elections: { channels: { website: true, tcgplayer: false, ebay: true }, additionalInsurance: true },
    agreements: [
      { id: "a1", status: "signed", versionNumber: 1, invitedAt: "2026-11-30T00:00:00Z", expiresAt: "2026-12-14T00:00:00Z", signedAt: "2026-12-01T00:00:00Z", agreementSha256: "f".repeat(64), hasPdf: true, pdfSha256: "e".repeat(64), terms },
    ],
    cards,
    ...over,
  };
}

const payoutAt = (cents: number) => {
  const p = (["website", "ebay"] as const).map((channel) => estimatePayout({ priceCents: cents, channel, additionalInsurance: true }, CONFIG)!.payoutCents);
  return { low: Math.min(...p), high: Math.max(...p) };
};

beforeEach(() => {
  setMinPrices.mockReset();
});
afterEach(cleanup);

describe("Account > Consignments: minimum prices", () => {
  it("shows the grade and our estimate, and what they'd receive at the minimum they type", async () => {
    rows.value = [consignment([card({})])];
    render(<MyConsignments />);
    const section = (await screen.findByRole("heading", { name: "Set your minimum prices" })).closest("section")!;
    expect(section).toHaveTextContent("Fees aren't included: shipping comes out of the sale first, then selling fees, then our commission, so you'll receive less than your minimum. We won't list a card until you set its minimum.");
    expect(section).toHaveTextContent("We've graded your card. Set the lowest price you'll accept from a buyer, per card.");
    expect(section).toHaveTextContent("ConditionLightly Played (you described it as Near Mint)");
    expect(section).toHaveTextContent("Our estimated value$2.25 per card");
    expect(section).toHaveTextContent("3 cards");

    const input = within(section).getByLabelText("Your minimum per card for Sol Ring");
    fireEvent.change(input, { target: { value: "20" } });
    const p = payoutAt(2000);
    expect(within(section).getByText(/If it sells for \$20\.00, you'd receive about/)).toHaveTextContent(
      `${formatCents(p.low)}–${formatCents(p.high)}, depending on where it sells, after shipping, fees and our commission.`,
    );
    expect(within(section).getByText(/above our estimate, so it may take longer to sell/)).toBeInTheDocument();

    fireEvent.click(within(section).getByRole("button", { name: "Use $2.25" }));
    expect(input).toHaveValue("2.25");
    expect(within(section).queryByText(/above our estimate/)).toBeNull();
    // The card list says it's waiting on them.
    expect(screen.getByText("Set your minimum")).toBeInTheDocument();
  });

  it("warns when fees would use up the whole sale", async () => {
    rows.value = [consignment([card({ cardName: "Plains", estimatedValueCents: 10, listPriceCents: 10 })])];
    render(<MyConsignments />);
    fireEvent.change(await screen.findByLabelText("Your minimum per card for Plains"), { target: { value: "0.10" } });
    expect(screen.getByText(/shipping and fees would use up the sale, so you'd receive nothing for it/)).toBeInTheDocument();
  });

  it("checks each amount before saving, then saves and shows the minimum", async () => {
    const other = card({ id: "d2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2", cardName: "Jace, the Mind Sculptor", estimatedValueCents: 20000, listPriceCents: 20000 });
    rows.value = [consignment([card({}), other])];
    setMinPrices.mockResolvedValue({
      ok: true,
      updated: [{ lotId: "d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1", cardName: "Sol Ring", minPriceCents: 200, previousMinPriceCents: null, listPriceRaisedTo: null, listed: false }],
      stillWaiting: 1,
    });
    render(<MyConsignments />);
    const section = (await screen.findByRole("heading", { name: "Set your minimum prices" })).closest("section")!;
    fireEvent.change(within(section).getByLabelText("Your minimum per card for Sol Ring"), { target: { value: "abc" } });
    fireEvent.click(within(section).getByRole("button", { name: "Save minimum price" }));
    expect(within(section).getByRole("alert")).toHaveTextContent("Enter a dollar amount, like 12.50.");
    expect(setMinPrices).not.toHaveBeenCalled();

    fireEvent.change(within(section).getByLabelText("Your minimum per card for Sol Ring"), { target: { value: "$2" } });
    fireEvent.click(within(section).getByRole("button", { name: "Save minimum price" }));
    await waitFor(() =>
      expect(setMinPrices).toHaveBeenCalledWith({
        consignmentId: "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1",
        prices: [{ lotId: "d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1", minPriceCents: 200 }],
      }),
    );
    expect(await within(section).findByRole("status")).toHaveTextContent("Saved 1 minimum price. 1 card still needs a minimum.");
    expect(within(section).getByText(/Your minimum:/).closest("p")).toHaveTextContent("Your minimum: $2.00 per card");
    // Jace still waits for one.
    expect(within(section).getByLabelText("Your minimum per card for Jace, the Mind Sculptor")).toBeInTheDocument();
  });

  it("changes a minimum that's set, and says when the listing rose to meet it", async () => {
    rows.value = [consignment([card({ status: "listed", needsMinimum: false, minPriceCents: 175, minPriceSetAt: "2026-12-21T00:00:00Z" })], { status: "active" })];
    setMinPrices.mockResolvedValue({
      ok: true,
      updated: [{ lotId: "d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1", cardName: "Sol Ring", minPriceCents: 300, previousMinPriceCents: 175, listPriceRaisedTo: 300, listed: true }],
      stillWaiting: 0,
    });
    render(<MyConsignments />);
    const section = (await screen.findByRole("heading", { name: "Your minimum prices" })).closest("section")!;
    expect(within(section).queryByLabelText("Your minimum per card for Sol Ring")).toBeNull();
    fireEvent.click(within(section).getByRole("button", { name: "Change the minimum for Sol Ring" }));
    fireEvent.change(within(section).getByLabelText("Your minimum per card for Sol Ring"), { target: { value: "3.00" } });
    fireEvent.click(within(section).getByRole("button", { name: "Save minimum price" }));
    expect(await within(section).findByRole("status")).toHaveTextContent(
      "Saved 1 minimum price. We raised the listing price to your new minimum for Sol Ring. We'll list your cards once they're ready.",
    );
    expect(screen.getByText(/listed at \$3\.00/)).toBeInTheDocument();
  });

  it("isn't offered once the consignment has ended, or before anything is accepted", async () => {
    rows.value = [consignment([card({})], { status: "terminated" })];
    render(<MyConsignments />);
    await screen.findByRole("heading", { name: "GG-C-1001" });
    expect(screen.queryByRole("heading", { name: /minimum prices/ })).toBeNull();
    cleanup();
    rows.value = [consignment([card({ status: "received", needsMinimum: false, estimatedValueCents: null, listPriceCents: null })])];
    render(<MyConsignments />);
    await screen.findByRole("heading", { name: "GG-C-1001" });
    expect(screen.queryByRole("heading", { name: /minimum prices/ })).toBeNull();
  });
});
