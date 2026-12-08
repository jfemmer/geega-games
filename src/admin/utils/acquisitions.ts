import { leadSourceBucket, type LeadSourceFields } from "../../store/lib/attribution";
import {
  dealCostCents,
  expectedProfitCents,
  realizedProfitCents,
  type DealNumbers,
} from "../../store/lib/bulkBuying";

// The Acquisitions page's arithmetic: people who visited the sell pages, how
// many became leads, offers and purchases, and what those made — by where they
// came from and by the page they landed on.

export interface AcquisitionLead extends DealNumbers {
  status: string;
  offerSentAt: string | null;
  source: LeadSourceFields;
}

export interface SellVisits {
  sources: { referrerHost: string | null; utmSource: string | null; visits: number }[];
  pages: { path: string; visits: number; fromSearch: number }[];
}

export const NO_VISITS: SellVisits = { sources: [], pages: [] };

export interface AcquisitionTotals {
  visits: number;
  leads: number;
  /** Got as far as an offer. */
  qualified: number;
  bought: number;
  /** Paid for what was bought, gas and postage included. */
  spentCents: number;
  /** Expected profit on what was bought, where both sides are filled in. */
  expectedProfitCents: number;
  realizedProfitCents: number;
}

export interface AcquisitionRow extends AcquisitionTotals {
  key: string;
}

const empty = (): AcquisitionTotals => ({
  visits: 0,
  leads: 0,
  qualified: 0,
  bought: 0,
  spentCents: 0,
  expectedProfitCents: 0,
  realizedProfitCents: 0,
});

/** Reached an offer, or further: a lead worth having. */
export function isQualified(lead: Pick<AcquisitionLead, "status" | "offerSentAt">): boolean {
  return lead.offerSentAt !== null || ["offer_made", "accepted", "completed"].includes(lead.status);
}

export function isBought(lead: Pick<AcquisitionLead, "status">): boolean {
  return lead.status === "completed";
}

function addLead(t: AcquisitionTotals, lead: AcquisitionLead): void {
  t.leads += 1;
  if (isQualified(lead)) t.qualified += 1;
  if (!isBought(lead)) return;
  t.bought += 1;
  t.spentCents += dealCostCents(lead) ?? 0;
  t.expectedProfitCents += expectedProfitCents(lead) ?? 0;
  t.realizedProfitCents += realizedProfitCents(lead) ?? 0;
}

/** Best money first, then most leads, then most visits. */
function ranked(map: Map<string, AcquisitionTotals>): AcquisitionRow[] {
  return [...map.entries()]
    .map(([key, t]) => ({ key, ...t }))
    .sort(
      (a, b) =>
        b.expectedProfitCents - a.expectedProfitCents ||
        b.leads - a.leads ||
        b.visits - a.visits ||
        a.key.localeCompare(b.key),
    );
}

function bucket(map: Map<string, AcquisitionTotals>, key: string): AcquisitionTotals {
  const found = map.get(key);
  if (found) return found;
  const made = empty();
  map.set(key, made);
  return made;
}

export function summarizeAcquisitions(
  leads: AcquisitionLead[],
  visits: SellVisits,
): { totals: AcquisitionTotals; bySource: AcquisitionRow[]; byPage: (AcquisitionRow & { fromSearch: number })[] } {
  const totals = empty();
  const sources = new Map<string, AcquisitionTotals>();
  const pages = new Map<string, AcquisitionTotals>();
  const search = new Map<string, number>();

  for (const v of visits.sources) {
    totals.visits += v.visits;
    bucket(sources, leadSourceBucket({ utmSource: v.utmSource, referrerHost: v.referrerHost })).visits += v.visits;
  }
  for (const p of visits.pages) {
    bucket(pages, p.path).visits += p.visits;
    search.set(p.path, (search.get(p.path) ?? 0) + p.fromSearch);
  }
  for (const lead of leads) {
    addLead(totals, lead);
    addLead(bucket(sources, leadSourceBucket(lead.source)), lead);
    addLead(bucket(pages, lead.source.landingPath ?? "Not known"), lead);
  }

  return {
    totals,
    bySource: ranked(sources),
    byPage: ranked(pages).map((row) => ({ ...row, fromSearch: search.get(row.key) ?? 0 })),
  };
}

/** "12%", or "—" when there's nothing to divide by. */
export function rate(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—";
}
