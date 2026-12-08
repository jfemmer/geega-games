import { describe, expect, it } from "vitest";
import { NO_VISITS, rate, summarizeAcquisitions, type AcquisitionLead } from "../src/admin/utils/acquisitions";
import { leadCardCount, sortLeads } from "../src/admin/utils/leadSorts";
import type { BuyingLeadSummary } from "../src/admin/types";

const lead = (over: Partial<AcquisitionLead> = {}): AcquisitionLead => ({
  status: "new",
  offerSentAt: null,
  offerValueCents: null,
  purchaseAmountCents: null,
  acquisitionCostCents: null,
  expectedResaleCents: null,
  realizedRevenueCents: null,
  source: { referrerHost: "www.google.com", landingPath: "/sell-bulk-mtg-cards" },
  ...over,
});

const bought = lead({
  status: "completed",
  offerSentAt: "2026-12-01",
  offerValueCents: 30000,
  purchaseAmountCents: 28000,
  acquisitionCostCents: 2000,
  expectedResaleCents: 60000,
  realizedRevenueCents: 10000,
});

describe("summarizeAcquisitions", () => {
  it("follows sellers from visit to profit", () => {
    const { totals, bySource, byPage } = summarizeAcquisitions(
      [lead(), lead({ status: "offer_made", offerSentAt: "2026-12-02", offerValueCents: 5000 }), bought, lead({ source: {} })],
      {
        sources: [
          { referrerHost: "google.com", utmSource: null, visits: 40 },
          { referrerHost: "www.google.com", utmSource: null, visits: 2 },
          { referrerHost: null, utmSource: "flyer", visits: 5 },
        ],
        pages: [{ path: "/sell-bulk-mtg-cards", visits: 30, fromSearch: 25 }],
      },
    );
    expect(totals).toEqual({
      visits: 47,
      leads: 4,
      qualified: 2,
      bought: 1,
      spentCents: 30000,
      expectedProfitCents: 30000,
      realizedProfitCents: -20000,
    });
    expect(bySource[0]).toMatchObject({ key: "Google", visits: 42, leads: 3, bought: 1, expectedProfitCents: 30000 });
    expect(bySource.find((r) => r.key === "Flyer or sign")).toMatchObject({ visits: 5, leads: 0 });
    expect(byPage[0]).toMatchObject({ key: "/sell-bulk-mtg-cards", visits: 30, fromSearch: 25, leads: 3 });
    expect(byPage.find((r) => r.key === "Not known")).toMatchObject({ leads: 1 });
  });

  it("counts an offer as spending only once it's bought", () => {
    const { totals } = summarizeAcquisitions([lead({ status: "offer_made", offerValueCents: 90000, expectedResaleCents: 200000 })], NO_VISITS);
    expect(totals).toMatchObject({ qualified: 1, bought: 0, spentCents: 0, expectedProfitCents: 0 });
  });

  it("doesn't divide by nothing", () => {
    expect(rate(3, 0)).toBe("—");
    expect(rate(1, 3)).toBe("33%");
  });
});

describe("sorting leads", () => {
  const row = (id: string, over: Partial<BuyingLeadSummary>) =>
    ({ id, totalCards: 0, estimatedCardCount: null, collectionSize: null, offerValueCents: null, purchaseAmountCents: null, acquisitionCostCents: null, expectedResaleCents: null, realizedRevenueCents: null, ...over }) as BuyingLeadSummary;
  const rows = [
    row("small", { totalCards: 152, offerValueCents: 1000, expectedResaleCents: 3000 }),
    row("huge", { collectionSize: "10000_plus", estimatedCardCount: 40000 }),
    row("big", { collectionSize: "10000_plus", offerValueCents: 1000, expectedResaleCents: 9000 }),
  ];

  it("by size uses the best number we have", () => {
    expect(rows.map(leadCardCount)).toEqual([152, 40000, 10000]);
    expect(sortLeads(rows, "size").map((r) => r.id)).toEqual(["huge", "big", "small"]);
  });

  it("by profit puts leads with no numbers last", () => {
    expect(sortLeads(rows, "profit").map((r) => r.id)).toEqual(["big", "small", "huge"]);
    expect(sortLeads(rows, "newest")).toBe(rows);
  });
});
