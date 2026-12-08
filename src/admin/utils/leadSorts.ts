import { expectedProfitCents } from "../../store/lib/bulkBuying";
import type { BuyingLeadSummary } from "../types";

// How the Buying Leads list can be ordered. "Newest first" is the order the
// list is loaded in.

export type LeadSort = "newest" | "size" | "profit";

export const LEAD_SORTS: { key: LeadSort; label: string }[] = [
  { key: "newest", label: "Newest first" },
  { key: "size", label: "Biggest collection first" },
  { key: "profit", label: "Most expected profit first" },
];

/** The fewest cards each size means, to compare with a count the seller gave. */
const SIZE_FLOOR: Record<string, number> = {
  "10000_plus": 10_000,
  "5000_to_10000": 5_000,
  "1000_to_5000": 1_000,
  "500_to_1000": 500,
  "100_to_500": 100,
  under_100: 1,
};

export function leadCardCount(l: BuyingLeadSummary): number {
  return Math.max(l.estimatedCardCount ?? 0, l.totalCards, l.collectionSize ? (SIZE_FLOOR[l.collectionSize] ?? 0) : 0);
}

export function sortLeads(rows: BuyingLeadSummary[], sort: LeadSort): BuyingLeadSummary[] {
  if (sort === "size") return [...rows].sort((a, b) => leadCardCount(b) - leadCardCount(a));
  if (sort === "profit") {
    return [...rows].sort((a, b) => (expectedProfitCents(b) ?? -Infinity) - (expectedProfitCents(a) ?? -Infinity) || 0);
  }
  return rows;
}
