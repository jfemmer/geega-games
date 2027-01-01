// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ACKNOWLEDGMENTS } from "../src/store/lib/consignmentAgreement";

// Signing an updated agreement opened from the account (/consign/sign?a=…):
// the page says what changed, that the current agreement stays in force
// until they sign, and shows their current answer next to each question;
// signing sends the agreement id (no link secret) and the done screen speaks
// to an update, not a first consignment.

const auth = { user: { id: "pat", email: "pat@x.com" } as { id: string; email: string } | null, loading: false };
vi.mock("../src/store/lib/AuthContext", () => ({ useAuth: () => auth }));
vi.mock("../src/store/lib/router", () => ({
  Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
  useRouter: () => ({ navigate: () => {}, path: "/consign/sign", query: new URLSearchParams("a=a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2") }),
}));
vi.mock("../src/store/lib/useSEO", () => ({ useSEO: () => {} }));

const fees = (channel: string) => ({
  channel, marketplaceBps: 1075, marketplaceThresholdCents: null, marketplaceAboveThresholdBps: null, marketplaceBase: "item_shipping",
  perOrderCents: 0, perOrderSmallCents: null, perOrderSmallMaxCents: null, processingBps: 250, processingFixedCents: 30, processingBase: "item_shipping_tax",
});
const signAgreement = vi.fn();
const loadInvite = vi.fn();
vi.mock("../src/store/lib/consignmentApi", () => ({
  CONSIGN_SIGN_PATH: "/consign/sign",
  useEstimatorConfig: () => ({ status: "error", message: "offline" }),
  signedAgreementUrl: vi.fn(),
  signAgreement: (input: unknown) => signAgreement(input),
  loadInvite: (source: unknown) => loadInvite(source),
}));

class FakeObserver {
  constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {}
  observe() {
    this.cb([{ isIntersecting: true }]);
  }
  disconnect() {}
}

const { default: ConsignSignPage } = await import("../src/store/pages/ConsignSignPage");

const AGREEMENT = "a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2";

beforeEach(() => {
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeObserver;
  signAgreement.mockReset();
  loadInvite.mockReset();
  loadInvite.mockResolvedValue({
    status: "pending",
    agreementId: AGREEMENT,
    consignmentLabel: "GG-C-1001",
    consignorName: "Pat Consignor",
    versionNumber: 2,
    title: "Geega Games Consignment Agreement",
    renderedMd: "## 1. Parties\n\n**1.1 Terms.** The terms.",
    agreementSha256: "f".repeat(64),
    expiresAt: "2027-01-14T00:00:00Z",
    terms: {
      capturedAt: "2026-12-31T00:00:00Z",
      channels: { website: fees("website"), tcgplayer: fees("tcgplayer") },
      commissionTiers: [{ maxPriceCents: null, rateBps: 1000 }],
      insurance: { service: "USPS Ground Advantage", includedCoverageCents: 10000, effectiveFrom: null },
      minCardValueCents: 0,
      initialTermDays: 90,
      inspectionDays: 5,
      payoutMethods: ["paypal"],
      supportEmail: "support@geega-games.com",
    },
    revision: {
      signedVersionNumber: 1,
      signedAt: "2026-11-01T18:00:00Z",
      changeSummary: "You can turn channels off in your account.",
      current: { channels: { website: true, tcgplayer: false }, additionalInsurance: true },
    },
  });
});
afterEach(cleanup);

describe("ConsignSignPage: an updated agreement", () => {
  it("opens from the account by agreement id, and says what changed and what stays in force", async () => {
    render(<ConsignSignPage />);
    await screen.findByRole("heading", { name: "Your updated consignment agreement" });
    expect(loadInvite).toHaveBeenCalledWith({ agreementId: AGREEMENT });
    const box = screen.getByRole("region", { name: "What's changed" });
    expect(box).toHaveTextContent("What changed: You can turn channels off in your account.");
    expect(box).toHaveTextContent("Your current agreement (version 1, signed November 1, 2026) stays in effect until you sign this one.");
    expect(box).toHaveTextContent("If you don't sign it, your current agreement continues.");
    expect(screen.getAllByText(/^Right now:/).map((n) => n.textContent)).toEqual([
      "Right now: Yes, approved",
      "Right now: No, declined",
      "Right now: Option A, additional insurance approved",
    ]);
    // Still nothing pre-selected: they answer again.
    for (const radio of screen.getAllByRole("radio")) expect(radio).not.toBeChecked();
  });

  it("signs with the agreement id, and confirms the update", async () => {
    signAgreement.mockResolvedValue({ ok: true, agreementId: AGREEMENT, pdfReady: true, revision: true });
    render(<ConsignSignPage />);
    await screen.findByRole("heading", { name: "Your updated consignment agreement" });
    fireEvent.click(screen.getByLabelText("Yes, approve Geega Games website sales"));
    fireEvent.click(screen.getByLabelText("Yes, approve TCGplayer sales"));
    fireEvent.click(screen.getByLabelText(/Option A/));
    for (const a of ACKNOWLEDGMENTS) fireEvent.click(screen.getByRole("checkbox", { name: a.label }));
    fireEvent.change(screen.getByLabelText("Full legal name"), { target: { value: "Pat Consignor" } });
    fireEvent.change(screen.getByLabelText(/Electronic signature/), { target: { value: "Pat Consignor" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign the updated agreement" }));
    await waitFor(() => expect(signAgreement).toHaveBeenCalledTimes(1));
    const input = signAgreement.mock.calls[0][0];
    // eBay has no fees in this agreement, so it isn't offered: a No, not a question.
    expect(input).toMatchObject({ agreementId: AGREEMENT, channels: { website: true, tcgplayer: true, ebay: false }, additionalInsurance: true });
    expect(input).not.toHaveProperty("t");
    await act(async () => {});
    expect(await screen.findByRole("heading", { name: "Thanks, your updated agreement is signed" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("GG-C-1001: the updated agreement is now in effect.");
    expect(screen.queryByText(/send us your cards/i)).not.toBeInTheDocument();
  });
});
