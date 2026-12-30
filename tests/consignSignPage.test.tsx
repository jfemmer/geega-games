// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ACKNOWLEDGMENTS, DECLINE_INSURANCE_ACK, DECLINE_RISK_PROBLEM } from "../src/store/lib/consignmentAgreement";
import { parseEstimatorConfig } from "../src/store/lib/consignmentConfig";

// The consignor's signing page (/consign/sign?t=…): a signed-out visitor is
// asked to sign in and brought back; nothing is pre-selected; "I've reviewed
// the agreement" unlocks only once its end has been on screen; signing sends
// exactly the answers given with the hash of the text shown. Shipping risk is
// stated before the insurance choice, Option A is marked Recommended (with
// today's cost), and declining needs its own risk confirmation.

const auth = { user: { id: "pat", email: "pat@x.com" } as { id: string; email: string } | null, loading: false };
vi.mock("../src/store/lib/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("../src/store/lib/router", () => ({
  Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
  useRouter: () => ({ navigate: () => {}, path: "/consign/sign", query: new URLSearchParams("t=TOKEN123") }),
}));
vi.mock("../src/store/lib/useSEO", () => ({ useSEO: () => {} }));

const signAgreement = vi.fn();
// The estimator's rates: offline unless a test loads them.
const estimator: { state: unknown } = { state: { status: "error", message: "offline" } };
const RATES = {
  channels: {
    website: { channel: "website", marketplaceBps: 0, marketplaceThresholdCents: null, marketplaceAboveThresholdBps: null, marketplaceBase: "item", perOrderCents: 0, perOrderSmallCents: null, perOrderSmallMaxCents: null, processingBps: 290, processingFixedCents: 30, processingBase: "item_shipping_tax", effectiveFrom: "2026-10-01T05:00:00Z" },
  },
  settings: { buyerTerms: { website: { salesTaxBps: 0, shippingCents: 550, freeShippingAtCents: 7500 } }, payoutMethods: ["paypal"], inspectionDays: 3, initialTermDays: 90, minCardValueCents: 0, defaultPostageCents: 500, estimatorInsuranceDefault: true },
  insurance: {
    service: "USPS Ground Advantage",
    brackets: [{ premiumCents: 0, maxValueCents: 10000 }, { premiumCents: 450, maxValueCents: 20000 }, { premiumCents: 455, maxValueCents: 30000 }],
    stepCents: 10000,
    stepPremiumCents: 150,
    maxInsurableCents: 500000,
    includedCoverageCents: 10000,
    effectiveFrom: "2026-10-04T05:00:00Z",
  },
  commission: { tiers: [{ rateBps: 2000, maxPriceCents: 15000 }, { rateBps: 1000, maxPriceCents: null }], effectiveFrom: "2026-10-01T05:00:00Z" },
};
vi.mock("../src/store/lib/consignmentApi", () => ({
  CONSIGN_SIGN_PATH: "/consign/sign",
  useEstimatorConfig: () => estimator.state,
  signedAgreementUrl: vi.fn(),
  signAgreement: (input: unknown) => signAgreement(input),
  loadInvite: vi.fn(async () => ({
    status: "pending",
    agreementId: "a1",
    consignmentLabel: "GG-C-1001",
    consignorName: "Pat Consignor",
    versionNumber: 1,
    title: "Geega Games Consignment Agreement",
    renderedMd: "## 1. Parties\n\n**1.1 Terms.** The terms.",
    agreementSha256: "f".repeat(64),
    expiresAt: "2026-11-11T00:00:00Z",
    terms: {
      capturedAt: "2026-10-28T00:00:00Z",
      channels: {
        website: { channel: "website", marketplaceBps: 0, marketplaceThresholdCents: null, marketplaceAboveThresholdBps: null, marketplaceBase: "item", perOrderCents: 0, perOrderSmallCents: null, perOrderSmallMaxCents: null, processingBps: 290, processingFixedCents: 30, processingBase: "item_shipping_tax" },
        tcgplayer: { channel: "tcgplayer", marketplaceBps: 1075, marketplaceThresholdCents: null, marketplaceAboveThresholdBps: null, marketplaceBase: "item_shipping", perOrderCents: 0, perOrderSmallCents: null, perOrderSmallMaxCents: null, processingBps: 250, processingFixedCents: 30, processingBase: "item_shipping_tax" },
        ebay: { channel: "ebay", marketplaceBps: 1325, marketplaceThresholdCents: 750000, marketplaceAboveThresholdBps: 235, marketplaceBase: "item_shipping_tax", perOrderCents: 40, perOrderSmallCents: 30, perOrderSmallMaxCents: 1000, processingBps: 0, processingFixedCents: 0, processingBase: "item_shipping_tax" },
      },
      commissionTiers: [{ maxPriceCents: 15000, rateBps: 2000 }, { maxPriceCents: null, rateBps: 1000 }],
      insurance: { service: "USPS Ground Advantage", includedCoverageCents: 10000, effectiveFrom: null },
      minCardValueCents: 0,
      initialTermDays: 90,
      inspectionDays: 3,
      payoutMethods: ["paypal"],
      supportEmail: "support@geega-games.com",
    },
  })),
}));

// jsdom has no layout: the test decides when the agreement's end is "on screen".
let reveal: (() => void) | null = null;
class FakeObserver {
  constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {
    reveal = () => this.cb([{ isIntersecting: true }]);
  }
  disconnect() {}
}

const { default: ConsignSignPage } = await import("../src/store/pages/ConsignSignPage");

beforeEach(() => {
  auth.user = { id: "pat", email: "pat@x.com" };
  estimator.state = { status: "error", message: "offline" };
  signAgreement.mockReset();
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeObserver;
  reveal = null;
});
afterEach(cleanup);

describe("ConsignSignPage", () => {
  it("asks a signed-out visitor to sign in, and brings them back", () => {
    auth.user = null;
    render(<ConsignSignPage />);
    expect(screen.getByRole("heading", { name: "Sign in to open your agreement" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", `/login?next=${encodeURIComponent("/consign/sign?t=TOKEN123")}`);
  });

  it("pre-selects nothing, and locks the review acknowledgment until the end is reached", async () => {
    render(<ConsignSignPage />);
    await screen.findByRole("heading", { name: "Geega Games Consignment Agreement" });
    for (const radio of screen.getAllByRole("radio")) expect(radio).not.toBeChecked();
    for (const box of screen.getAllByRole("checkbox")) expect(box).not.toBeChecked();
    const reviewed = screen.getByRole("checkbox", { name: /reviewed this entire agreement/ });
    expect(reviewed).toBeDisabled();
    act(() => reveal?.());
    expect(reviewed).toBeEnabled();
  });

  it("explains what's missing instead of signing", async () => {
    render(<ConsignSignPage />);
    await screen.findByRole("heading", { name: "Geega Games Consignment Agreement" });
    fireEvent.click(screen.getByRole("button", { name: "Sign the agreement" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Answer Yes or No for each sales channel.");
    expect(signAgreement).not.toHaveBeenCalled();
  });

  it("signs with exactly the answers given and the hash of the text shown", async () => {
    signAgreement.mockResolvedValue({ ok: true, agreementId: "a1", pdfReady: true });
    render(<ConsignSignPage />);
    await screen.findByRole("heading", { name: "Geega Games Consignment Agreement" });
    act(() => reveal?.());
    fireEvent.click(screen.getByLabelText("Yes, approve Geega Games website sales"));
    fireEvent.click(screen.getByLabelText("No, decline TCGplayer sales"));
    fireEvent.click(screen.getByLabelText("Yes, approve eBay sales"));
    fireEvent.click(screen.getByLabelText(/Option B: Decline additional insurance/));
    for (const a of ACKNOWLEDGMENTS) fireEvent.click(screen.getByRole("checkbox", { name: a.label }));
    fireEvent.change(screen.getByLabelText("Full legal name"), { target: { value: "Pat Consignor" } });
    fireEvent.change(screen.getByLabelText(/Electronic signature/), { target: { value: "Pat Consignor" } });
    // Declining isn't enough on its own: the risk has to be accepted separately.
    fireEvent.click(screen.getByRole("button", { name: "Sign the agreement" }));
    expect(screen.getByRole("alert")).toHaveTextContent(DECLINE_RISK_PROBLEM);
    expect(signAgreement).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: DECLINE_INSURANCE_ACK.label }));
    expect(
      screen.getByText(/You're approving sales on Geega Games website, eBay, and you decline additional insurance and accept the risk/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign the agreement" }));
    await waitFor(() => expect(signAgreement).toHaveBeenCalledTimes(1));
    expect(signAgreement.mock.calls[0][0]).toEqual({
      t: "TOKEN123",
      agreementSha256: "f".repeat(64),
      acknowledgments: { ...Object.fromEntries(ACKNOWLEDGMENTS.map((a) => [a.key, true])), [DECLINE_INSURANCE_ACK.key]: true },
      channels: { website: true, tcgplayer: false, ebay: true },
      additionalInsurance: false,
      legalName: "Pat Consignor",
      typedSignature: "Pat Consignor",
    });
    const done = await screen.findByRole("heading", { name: "Thanks, your agreement is signed" });
    expect(within(done.parentElement!).getByRole("status")).toHaveTextContent("We've emailed you a PDF copy.");
  });

  it("says shipping risk is the consignor's and recommends Option A, with today's cost", async () => {
    estimator.state = { status: "ready", config: parseEstimatorConfig(RATES) };
    render(<ConsignSignPage />);
    await screen.findByRole("heading", { name: "Geega Games Consignment Agreement" });
    const step = screen.getByRole("heading", { name: "3. Shipping insurance" }).closest("section")!;
    expect(within(step).getByRole("note")).toHaveTextContent(/Shipping risk is yours\..*We strongly recommend insuring every shipment\./);
    const optionA = within(step).getByLabelText(/Option A: Approve additional insurance/);
    const optionB = within(step).getByLabelText(/Option B: Decline additional insurance and accept the risk/);
    // Recommended, listed first, and nothing chosen for them.
    expect(optionA.closest("label")).toHaveTextContent(/^Recommended/);
    expect(optionA.compareDocumentPosition(optionB) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(optionA).not.toBeChecked();
    expect(optionB).not.toBeChecked();
    expect(optionA.closest("label")).toHaveTextContent(
      "Packages worth $100.00 or less cost nothing extra. Above that, the premium comes out of that sale: a package with one $200.00 card costs about $4.50 to insure, lowering your payout by about $4.05.",
    );
    expect(within(step).getByText(/Until we receive it, the cards are at your risk/)).toBeInTheDocument();
  });

  it("asks again before declining, and makes switching back to insurance one tap", async () => {
    signAgreement.mockResolvedValue({ ok: true, agreementId: "a1", pdfReady: true });
    render(<ConsignSignPage />);
    await screen.findByRole("heading", { name: "Geega Games Consignment Agreement" });
    act(() => reveal?.());
    expect(screen.queryByRole("checkbox", { name: DECLINE_INSURANCE_ACK.label })).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Option B: Decline additional insurance/));
    const confirm = screen.getByRole("checkbox", { name: DECLINE_INSURANCE_ACK.label });
    expect(confirm).not.toBeChecked();
    expect(screen.getByRole("group", { name: "Confirm declining insurance" })).toHaveTextContent(/Are you sure\?/);
    fireEvent.click(confirm);
    fireEvent.click(screen.getByRole("button", { name: "Approve insurance instead" }));
    expect(screen.getByLabelText(/Option A: Approve additional insurance/)).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: DECLINE_INSURANCE_ACK.label })).not.toBeInTheDocument();
    // Choosing Option B again asks again.
    fireEvent.click(screen.getByLabelText(/Option B: Decline additional insurance/));
    expect(screen.getByRole("checkbox", { name: DECLINE_INSURANCE_ACK.label })).not.toBeChecked();
    fireEvent.click(screen.getByLabelText(/Option A: Approve additional insurance/));

    // Signing with Option A sends no risk confirmation.
    fireEvent.click(screen.getByLabelText("Yes, approve Geega Games website sales"));
    fireEvent.click(screen.getByLabelText("No, decline TCGplayer sales"));
    fireEvent.click(screen.getByLabelText("No, decline eBay sales"));
    for (const a of ACKNOWLEDGMENTS) fireEvent.click(screen.getByRole("checkbox", { name: a.label }));
    fireEvent.change(screen.getByLabelText("Full legal name"), { target: { value: "Pat Consignor" } });
    fireEvent.change(screen.getByLabelText(/Electronic signature/), { target: { value: "Pat Consignor" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign the agreement" }));
    await waitFor(() => expect(signAgreement).toHaveBeenCalledTimes(1));
    const sent = JSON.parse(JSON.stringify(signAgreement.mock.calls[0][0]));
    expect(sent.additionalInsurance).toBe(true);
    expect(sent.acknowledgments).toEqual(Object.fromEntries(ACKNOWLEDGMENTS.map((a) => [a.key, true])));
    const done = await screen.findByRole("heading", { name: "Thanks, your agreement is signed" });
    expect(done.parentElement).toHaveTextContent(/Insure the package for the full value of the cards: until we receive it, they're at your risk\./);
  });
});
