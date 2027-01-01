// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { channelApprovalText } from "../src/store/lib/consignmentAgreement";
import type { MyAgreement, MyConsignment } from "../src/store/lib/consignmentApi";

// Account > Consignments: sales channels and agreements waiting for a
// signature. Turning a channel off asks once more (with when listings come
// down), the last channel can't be turned off, and turning one on needs the
// approval box; an agreement waiting (first or updated) opens right from the
// account; replaced agreements stay downloadable.

vi.mock("../src/store/lib/router", () => ({
  Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}));

const rows: { value: MyConsignment[] } = { value: [] };
const setChannel = vi.fn();
vi.mock("../src/store/lib/consignmentApi", () => ({
  accountSignPath: (id: string) => `/consign/sign?a=${id}`,
  loadMyConsignments: vi.fn(async () => rows.value),
  setChannel: (input: unknown) => setChannel(input),
  setInsuranceElection: vi.fn(),
  signedAgreementUrl: vi.fn(),
  useEstimatorConfig: () => ({ status: "error", message: "offline" }),
}));

const { MyConsignments } = await import("../src/store/components/consignment/MyConsignments");

const fees = (channel: string) => ({
  channel, marketplaceBps: 1075, marketplaceThresholdCents: null, marketplaceAboveThresholdBps: null, marketplaceBase: "item_shipping",
  perOrderCents: 0, perOrderSmallCents: null, perOrderSmallMaxCents: null, processingBps: 250, processingFixedCents: 30, processingBase: "item_shipping_tax",
});
const terms = {
  capturedAt: "2026-12-01T00:00:00Z",
  channels: { website: fees("website"), tcgplayer: fees("tcgplayer"), ebay: fees("ebay") },
  commissionTiers: [{ maxPriceCents: null, rateBps: 1000 }],
  insurance: { service: "USPS Ground Advantage", includedCoverageCents: 10000, effectiveFrom: null },
  minCardValueCents: 0,
  initialTermDays: 90,
  inspectionDays: 5,
  payoutMethods: ["paypal"],
  supportEmail: "support@geega-games.com",
} as unknown as MyAgreement["terms"];

const agreement = (over: Partial<MyAgreement>): MyAgreement => ({
  id: "a1",
  status: "signed",
  versionNumber: 1,
  invitedAt: "2026-11-30T00:00:00Z",
  expiresAt: "2026-12-14T00:00:00Z",
  signedAt: "2026-12-01T18:00:00Z",
  supersededAt: null,
  agreementSha256: "f".repeat(64),
  hasPdf: true,
  pdfSha256: "e".repeat(64),
  terms,
  ...over,
});

function consignment(over: Partial<MyConsignment> = {}): MyConsignment {
  return {
    id: "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1",
    consignmentNumber: 1001,
    status: "active",
    signedAt: "2026-12-01T00:00:00Z",
    termStartedAt: null,
    initialTermDays: 90,
    elections: { channels: { website: true, tcgplayer: true, ebay: false }, additionalInsurance: true },
    agreements: [agreement({})],
    ...over,
  };
}

beforeEach(() => {
  setChannel.mockReset();
});
afterEach(cleanup);

const channelSection = async () => (await screen.findByRole("heading", { name: "Sales channels" })).closest("section")!;
const row = (section: HTMLElement, name: string) => within(section).getByText(name, { selector: ".gg-myconsign__chname" }).closest("li")!;

describe("Account > Consignments: sales channels", () => {
  it("asks once more before turning a channel off, then shows the change", async () => {
    rows.value = [consignment()];
    setChannel.mockResolvedValue({ ok: true, changed: true, channel: "tcgplayer", on: false, channels: { website: true, tcgplayer: false, ebay: false }, websiteCopiesRemoved: 0, emailed: true });
    render(<MyConsignments />);
    const section = await channelSection();
    const tcg = row(section, "TCGplayer");
    expect(within(tcg).getByText("On")).toBeInTheDocument();
    fireEvent.click(within(tcg).getByRole("button", { name: "Turn off" }));
    expect(tcg).toHaveTextContent(/Turn off TCGplayer\? We'll take your cards off TCGplayer by \w+day, \w+ \d+ \(within 2 business days\)\./);
    expect(setChannel).not.toHaveBeenCalled();
    fireEvent.click(within(tcg).getByRole("button", { name: "Turn off TCGplayer" }));
    await waitFor(() => expect(setChannel).toHaveBeenCalledWith({ consignmentId: "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1", channel: "tcgplayer", on: false, approve: false }));
    expect(await within(section).findByRole("status")).toHaveTextContent(/TCGplayer is off\. We'll take your cards off TCGplayer by .+ We've emailed you a record\./);
    expect(within(row(section, "TCGplayer")).getByText("Off")).toBeInTheDocument();
    // The facts list follows.
    expect(screen.getByText(/Geega Games website: Yes · TCGplayer: No · eBay: No/)).toBeInTheDocument();
  });

  it("won't turn off the only channel left", async () => {
    rows.value = [consignment({ elections: { channels: { website: true, tcgplayer: false, ebay: false }, additionalInsurance: true } })];
    render(<MyConsignments />);
    const site = row(await channelSection(), "Geega Games website");
    expect(within(site).getByRole("button", { name: "Turn off" })).toBeDisabled();
    expect(site).toHaveTextContent("This is your only channel, so it stays on.");
  });

  it("turns a channel on only after the approval box is ticked", async () => {
    rows.value = [consignment()];
    setChannel.mockResolvedValue({ ok: true, changed: true, channel: "ebay", on: true, channels: { website: true, tcgplayer: true, ebay: true }, websiteCopiesRemoved: 0, emailed: true });
    render(<MyConsignments />);
    const ebay = row(await channelSection(), "eBay");
    fireEvent.click(within(ebay).getByRole("button", { name: "Turn on" }));
    expect(ebay).toHaveTextContent(/Fees from your agreement:/);
    const go = within(ebay).getByRole("button", { name: "Turn on eBay" });
    expect(go).toBeDisabled();
    fireEvent.click(within(ebay).getByRole("checkbox", { name: channelApprovalText("ebay") }));
    fireEvent.click(go);
    await waitFor(() => expect(setChannel).toHaveBeenCalledWith(expect.objectContaining({ channel: "ebay", on: true, approve: true })));
  });

  it("shows the server's refusal", async () => {
    rows.value = [consignment()];
    setChannel.mockRejectedValue(new Error("This consignment has ended, so its channels can't change."));
    render(<MyConsignments />);
    const section = await channelSection();
    fireEvent.click(within(row(section, "TCGplayer")).getByRole("button", { name: "Turn off" }));
    fireEvent.click(within(row(section, "TCGplayer")).getByRole("button", { name: "Turn off TCGplayer" }));
    expect(await within(section).findByRole("alert")).toHaveTextContent("This consignment has ended");
  });

  it("isn't offered once the consignment has ended", async () => {
    rows.value = [consignment({ status: "terminated" })];
    render(<MyConsignments />);
    await screen.findByText("GG-C-1001");
    expect(screen.queryByRole("heading", { name: "Sales channels" })).not.toBeInTheDocument();
  });
});

describe("Account > Consignments: agreements", () => {
  it("opens a first agreement right from the account", async () => {
    rows.value = [consignment({ status: "awaiting_signature", signedAt: null, agreements: [agreement({ id: "a9", status: "pending", signedAt: null, hasPdf: false, pdfSha256: null, expiresAt: "2099-01-01T00:00:00Z" })] })];
    render(<MyConsignments />);
    expect(await screen.findByRole("link", { name: "Review and sign" })).toHaveAttribute("href", "/consign/sign?a=a9");
  });

  it("says an updated agreement is waiting, what changed, and that the current one stays in force", async () => {
    rows.value = [
      consignment({
        agreements: [agreement({ id: "a2", status: "pending", versionNumber: 2, signedAt: null, hasPdf: false, pdfSha256: null, changeSummary: "Turn channels off in your account.", expiresAt: "2099-01-14T18:00:00Z" }), agreement({})],
      }),
    ];
    render(<MyConsignments />);
    const link = await screen.findByRole("link", { name: "Review and sign the update" });
    expect(link).toHaveAttribute("href", "/consign/sign?a=a2");
    const note = link.closest(".gg-myconsign__sign")!;
    expect(note).toHaveTextContent("We've updated the consignment agreement (version 2). What changed: Turn channels off in your account.");
    expect(note).toHaveTextContent("Your current agreement stays in effect until you sign the new one.");
  });

  it("says an invitation expired instead of offering a link that won't open", async () => {
    rows.value = [consignment({ agreements: [agreement({ id: "a2", status: "pending", versionNumber: 2, signedAt: null, hasPdf: false, pdfSha256: null, expiresAt: "2026-01-02T18:00:00Z" }), agreement({})] })];
    render(<MyConsignments />);
    expect(await screen.findByText(/The updated agreement we sent expired on January 2, 2026\. Contact us/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Review and sign/ })).not.toBeInTheDocument();
  });

  it("uses the agreement in force, and keeps replaced ones downloadable", async () => {
    rows.value = [
      consignment({
        agreements: [
          agreement({ id: "a2", versionNumber: 2, signedAt: "2026-12-20T18:00:00Z" }),
          agreement({ id: "a1", versionNumber: 1, supersededAt: "2026-12-20T18:00:00Z" }),
        ],
      }),
    ];
    render(<MyConsignments />);
    expect(await screen.findByText(/December 20, 2026 \(version 2\)/)).toBeInTheDocument();
    const earlier = screen.getByText("Earlier signed agreements (1)").closest("details")!;
    expect(earlier).toHaveTextContent("Version 1, signed December 1, 2026, replaced December 20, 2026.");
    expect(within(earlier).getByRole("button", { name: "Download signed agreement (PDF)" })).toBeInTheDocument();
  });
});
