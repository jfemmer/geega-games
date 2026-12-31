// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { DECLINE_INSURANCE_ACK } from "../src/store/lib/consignmentAgreement";
import type { MyConsignment } from "../src/store/lib/consignmentApi";

// Account > Consignments, shipping insurance: a consignor who declined sees a
// warning with a one-tap "Turn on insurance"; switching to Option B needs the
// separate risk confirmation before it can be saved; a signed consignment
// waiting for cards says to insure the package; a closed one has no switch.

vi.mock("../src/store/lib/router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

const rows: { value: MyConsignment[] } = { value: [] };
const setInsuranceElection = vi.fn();
vi.mock("../src/store/lib/consignmentApi", () => ({
  loadMyConsignments: vi.fn(async () => rows.value),
  setInsuranceElection: (input: unknown) => setInsuranceElection(input),
  signedAgreementUrl: vi.fn(),
  useEstimatorConfig: () => ({ status: "error", message: "offline" }),
}));

const { MyConsignments } = await import("../src/store/components/consignment/MyConsignments");

const terms = {
  capturedAt: "2026-12-01T00:00:00Z",
  channels: {},
  commissionTiers: [{ maxPriceCents: null, rateBps: 1000 }],
  insurance: { service: "USPS Ground Advantage", includedCoverageCents: 10000, effectiveFrom: null },
  minCardValueCents: 0,
  initialTermDays: 90,
  inspectionDays: 3,
  payoutMethods: ["paypal"],
  supportEmail: "support@geega-games.com",
};

function consignment(over: Partial<MyConsignment> & { insured: boolean }): MyConsignment {
  const { insured, ...rest } = over;
  return {
    id: "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1",
    consignmentNumber: 1001,
    status: "active",
    signedAt: "2026-12-01T00:00:00Z",
    termStartedAt: null,
    initialTermDays: 90,
    elections: { channels: { website: true }, additionalInsurance: insured },
    agreements: [
      {
        id: "a1",
        status: "signed",
        versionNumber: 1,
        invitedAt: "2026-11-30T00:00:00Z",
        expiresAt: "2026-12-14T00:00:00Z",
        signedAt: "2026-12-01T00:00:00Z",
        agreementSha256: "f".repeat(64),
        hasPdf: true,
        pdfSha256: "e".repeat(64),
        terms,
      },
    ],
    ...rest,
  };
}

beforeEach(() => {
  setInsuranceElection.mockReset();
});
afterEach(cleanup);

describe("Account > Consignments: shipping insurance", () => {
  it("warns a consignor who declined, and turns insurance on in one tap", async () => {
    rows.value = [consignment({ insured: false })];
    setInsuranceElection.mockResolvedValue({ ok: true, changed: true, additionalInsurance: true, emailed: true });
    render(<MyConsignments />);
    const section = (await screen.findByRole("heading", { name: "Shipping insurance" })).closest("section")!;
    expect(within(section).getByRole("note")).toHaveTextContent(
      "You've declined additional insurance. If a package with your cards worth more than $100.00 is lost or damaged, you lose everything above that. We strongly recommend turning it on.",
    );
    fireEvent.click(within(section).getByRole("button", { name: "Turn on insurance" }));
    await waitFor(() => expect(setInsuranceElection).toHaveBeenCalledWith({ consignmentId: "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1", additionalInsurance: true, acceptRisk: false }));
    expect(await within(section).findByRole("status")).toHaveTextContent(
      "Insurance is on for every package we ship from now on. We've emailed you a confirmation.",
    );
    expect(within(section).getByText(/Additional insurance is on \(recommended\)/)).toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: "Turn on insurance" })).not.toBeInTheDocument();
    expect(screen.getByText("Approved (Option A, recommended)")).toBeInTheDocument();
  });

  it("needs the risk confirmation before declining can be saved", async () => {
    rows.value = [consignment({ insured: true })];
    setInsuranceElection.mockResolvedValue({ ok: true, changed: true, additionalInsurance: false, emailed: true });
    render(<MyConsignments />);
    const section = (await screen.findByRole("heading", { name: "Shipping insurance" })).closest("section")!;
    fireEvent.click(within(section).getByText("Change my insurance choice"));
    const save = within(section).getByRole("button", { name: "Save my choice" });
    expect(save).toBeDisabled(); // nothing changed yet
    fireEvent.click(within(section).getByLabelText(/Option B: Decline additional insurance/));
    expect(save).toBeDisabled(); // not until the risk is accepted
    fireEvent.click(within(section).getByRole("checkbox", { name: DECLINE_INSURANCE_ACK.label }));
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() =>
      expect(setInsuranceElection).toHaveBeenCalledWith({ consignmentId: "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1", additionalInsurance: false, acceptRisk: true }),
    );
    expect(await within(section).findByRole("note")).toHaveTextContent(/You've declined additional insurance/);
    expect(screen.getByText("Declined (Option B): you bear any loss above the included coverage")).toBeInTheDocument();
  });

  it("shows the server's refusal", async () => {
    rows.value = [consignment({ insured: false })];
    setInsuranceElection.mockRejectedValue(new Error("This consignment is closed, so there's nothing left to ship."));
    render(<MyConsignments />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on insurance" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This consignment is closed, so there's nothing left to ship.");
  });

  it("tells a consignor who just signed to insure the package they send", async () => {
    rows.value = [consignment({ insured: true, status: "signed" })];
    render(<MyConsignments />);
    expect(await screen.findByText(/Next: send us your cards\./)).toBeInTheDocument();
    expect(screen.getByText(/Until we receive them, they're at your risk\./)).toBeInTheDocument();
  });

  it("has no switch once the consignment is closed", async () => {
    rows.value = [consignment({ insured: false, status: "closed" })];
    render(<MyConsignments />);
    await screen.findByRole("heading", { name: "GG-C-1001" });
    expect(screen.queryByRole("heading", { name: "Shipping insurance" })).not.toBeInTheDocument();
  });

  it("shows a sold card's payout in the agreement's order: shipping, then selling fees, then commission", async () => {
    rows.value = [
      consignment({
        insured: true,
        sales: [
          {
            id: "s1",
            cardName: "Sheoldred, the Apocalypse",
            setCode: "dmu",
            collectorNumber: "107",
            channel: "ebay",
            quantity: 1,
            unitPriceCents: 20000,
            grossCents: 20000,
            soldAt: "2026-12-10T00:00:00Z",
            shippedAt: "2026-12-11T00:00:00Z",
            deliveredAt: "2026-12-14T00:00:00Z",
            payableAt: "2026-12-19T00:00:00Z",
            status: "settled",
            cancelReason: null,
            settlement: {
              marketplaceFeeCents: 2700,
              processingFeeCents: 0,
              postageCents: 500,
              insuranceCents: 450,
              otherExpenseCents: 0,
              otherExpenseNote: null,
              netSaleCents: 16350,
              commissionRateBps: 1000,
              commissionCents: 1635,
              payoutCents: 14715,
              settledAt: "2026-12-21T00:00:00Z",
            },
            payoutId: null,
          },
        ],
      }),
    ];
    render(<MyConsignments />);
    const detail = (await screen.findByText("Your payout: $147.15")).closest("details")!;
    expect([...detail.querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual([
      "Final selling price",
      "Postage (after the buyer's shipping)",
      "Shipping insurance",
      "Marketplace fee",
      "Net sale amount",
      "Commission (10%)",
      "Your payout",
    ]);
  });
});
