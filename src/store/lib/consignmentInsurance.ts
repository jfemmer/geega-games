// What additional shipping insurance costs a consignor, in words they can
// weigh: the premium for a package holding one example card, and how much
// less they'd receive for it (the premium less the commission on it). Used by
// the insurance choice on the signing page and in Account > Consignments.
//
// Pure module: no React, browser or Supabase imports.

import { CONSIGNMENT_CHANNELS, compareInsurance } from "./consignmentMath";
import type { EstimatorConfig } from "./consignmentConfig";

export interface InsuranceCostExample {
  /** The example card's price. */
  cardCents: number;
  /** The USPS premium for a package holding just that card. */
  premiumCents: number;
  /** How much less the consignor would receive for it (premium less the commission on it). */
  payoutDropCents: number;
}

/**
 * What insuring a package with one example card costs at the rates in force,
 * for the copy. The card is $200, or twice the included coverage if that's
 * more, so the example always needs additional insurance. Null when the
 * rates aren't loaded or no channel has fees set up.
 */
export function insuranceCostExample(config: EstimatorConfig | null | undefined): InsuranceCostExample | null {
  if (!config) return null;
  const channel = config.channels.website ? "website" : CONSIGNMENT_CHANNELS.find((c) => config.channels[c]);
  if (!channel) return null;
  const cardCents = Math.max(20000, config.insurance.includedCoverageCents * 2);
  const cmp = compareInsurance({ priceCents: cardCents, channel }, config);
  if (!cmp || cmp.withInsurance.insuranceCents <= 0) return null;
  return { cardCents, premiumCents: cmp.withInsurance.insuranceCents, payoutDropCents: cmp.payoutDifferenceCents };
}
