// A consignor's minimum price for a card, in plain terms: what they'd
// actually receive if it sells at that minimum (fees not included in the
// minimum: marketplace fees, processing, postage, any insurance and our
// commission all come out of it), and a word of warning when the minimum is
// above our estimate or too low to leave them anything. Used by the minimum
// price form in Account > Consignments.
//
// Pure module: no React, browser or Supabase imports.

import { CONSIGNMENT_CHANNELS, estimatePayout, type ConsignmentChannel, type EstimateSettings } from "./consignmentMath.js";

/** Above this share of our estimate, the consignor is told it may sell slowly. */
export const ABOVE_ESTIMATE_RATIO = 1.25;

/** The highest minimum the database takes: $1,000,000. */
export const MAX_MINIMUM_CENTS = 100_000_000;

export interface PayoutRange {
  /** Lowest estimated payout across the channels they approved. */
  lowCents: number;
  highCents: number;
}

/**
 * What the consignor would receive for one card sold at `priceCents`, across
 * the sales channels they approved (each with its own fees). Null when no
 * approved channel has rates set up.
 */
export function payoutAtMinimum(
  settings: EstimateSettings,
  approved: readonly ConsignmentChannel[],
  priceCents: number,
  additionalInsurance: boolean,
): PayoutRange | null {
  const payouts = CONSIGNMENT_CHANNELS.filter((c) => approved.includes(c) && settings.channels[c])
    .map((channel) => estimatePayout({ priceCents, channel, additionalInsurance }, settings)?.payoutCents)
    .filter((p): p is number => typeof p === "number");
  if (payouts.length === 0) return null;
  return { lowCents: Math.min(...payouts), highCents: Math.max(...payouts) };
}

export type MinimumNote = "above_estimate" | "nothing_left";

/** Notes worth showing beside a minimum: above our estimate, or so low that fees use it all. */
export function minimumNotes(minCents: number, estimatedValueCents: number | null, payout: PayoutRange | null): MinimumNote[] {
  const notes: MinimumNote[] = [];
  if (estimatedValueCents != null && estimatedValueCents > 0 && minCents > estimatedValueCents * ABOVE_ESTIMATE_RATIO) notes.push("above_estimate");
  if (payout && payout.highCents <= 0) notes.push("nothing_left");
  return notes;
}
