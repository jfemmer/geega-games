// Buying bulk: the arithmetic and wording shared by the bulk landing page
// (/sell-bulk-mtg-cards), the calculator (/mtg-bulk-calculator), the sell form,
// the admin and the API.
//
// Owner's rule: no bulk rate, minimum or shipping promise is published until
// the owner sets it. Rates live in the database (bulk_buy_rates,
// bulk_buy_settings — migration 20261208220000) with nothing in them to start
// with, and the value estimate stays hidden until the owner turns it on in
// admin → Acquisitions → Bulk rates. Never type a rate into this file or a page.
//
// Pure module — no React, no DOM, no import.meta.env; the API imports it too.

export const BULK_PATH = "/sell-bulk-mtg-cards";
export const BULK_CALCULATOR_PATH = "/mtg-bulk-calculator";

/** The two kinds of bulk a seller can pick (sell_submissions.collection_types). */
export const BULK_COLLECTION_TYPES = ["bulk_cards", "bulk_rares"] as const;

// ---- Counting cards without counting them -----------------------------------
// Physical facts, all approximate: a Magic card weighs about 1.8 g and is
// about 0.3 mm thick, so roughly 250 to the pound and 80 to the inch.

export const CARDS_PER_POUND = 250;
export const CARDS_PER_INCH = 80;
/** Card stock plus the boxes and padding around it. */
export const PACKING_WEIGHT_FACTOR = 1.1;
/** A box one person can lift, well inside USPS's 70 lb limit. */
export const COMFORTABLE_BOX_POUNDS = 40;
export const MAX_CARD_COUNT = 5_000_000;

export type CountMethod = "weight" | "length" | "boxes" | "count";

function positive(n: number): number {
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function cardsFromPounds(pounds: number): number {
  return Math.min(Math.round(positive(pounds) * CARDS_PER_POUND), MAX_CARD_COUNT);
}

export function cardsFromInches(inches: number): number {
  return Math.min(Math.round(positive(inches) * CARDS_PER_INCH), MAX_CARD_COUNT);
}

/** `boxes` boxes sold as holding `capacity` cards, each about `fullPercent` full. */
export function cardsFromBoxes(boxes: number, capacity: number, fullPercent: number): number {
  const full = Math.min(Math.max(positive(fullPercent), 0), 100) / 100;
  return Math.min(Math.round(positive(boxes) * positive(capacity) * full), MAX_CARD_COUNT);
}

/** A count nobody should read as exact: 2 figures under 10,000, 3 above it. */
export function roundCount(cards: number): number {
  const n = positive(cards);
  if (n < 100) return Math.round(n);
  const step = n < 1_000 ? 10 : n < 10_000 ? 100 : n < 100_000 ? 500 : 1_000;
  return Math.round(n / step) * step;
}

/** What a shipment of this many cards weighs, boxes included, in whole pounds. */
export function packedPounds(cards: number): number {
  const n = positive(cards);
  return n === 0 ? 0 : Math.max(1, Math.round((n / CARDS_PER_POUND) * PACKING_WEIGHT_FACTOR));
}

/** How many boxes to split it into so each can be lifted. */
export function shippingBoxes(cards: number): number {
  const lb = packedPounds(cards);
  return lb === 0 ? 0 : Math.ceil(lb / COMFORTABLE_BOX_POUNDS);
}

/** What's left of a per-1,000 offer after postage, in cents (can be negative). */
export function netAfterPostageCents(cards: number, ratePerThousandCents: number, postageCents: number): number {
  return Math.round((positive(cards) / 1000) * positive(ratePerThousandCents)) - Math.round(positive(postageCents));
}

/** The sell form's size choice for a card count (sell_collection_size). */
export function collectionSizeFor(cards: number): string {
  const n = positive(cards);
  if (n === 0) return "";
  if (n < 100) return "under_100";
  if (n < 500) return "100_to_500";
  if (n < 1_000) return "500_to_1000";
  if (n < 5_000) return "1000_to_5000";
  if (n < 10_000) return "5000_to_10000";
  return "10000_plus";
}

/** "/sell-bulk-mtg-cards?cards=12000#quick-quote": the bulk page's form with the count filled in. */
export function bulkQuotePath(cards?: number): string {
  const n = cards ? Math.min(Math.round(positive(cards)), MAX_CARD_COUNT) : 0;
  return `${BULK_PATH}${n > 0 ? `?cards=${n}` : ""}#quick-quote`;
}

/** "12,000" or "~ 12000 cards" → 12000; null for anything that isn't a sensible count. */
export function parseCardCount(input: unknown): number | null {
  const digits =
    typeof input === "number" ? String(Math.round(input)) : typeof input === "string" ? input.replace(/[^\d]/g, "") : "";
  if (!digits || digits.length > 8) return null;
  const n = Number(digits);
  return n >= 1 && n <= MAX_CARD_COUNT ? n : null;
}

// ---- What the seller can tell us (all optional) -----------------------------

export interface Choice {
  value: string;
  label: string;
}

/** sell_submissions.sorted_state */
export const SORTED_STATES: readonly Choice[] = [
  { value: "unsorted", label: "Unsorted" },
  { value: "partly", label: "Partly sorted" },
  { value: "sorted", label: "Sorted" },
  { value: "not_sure", label: "Not sure" },
];

/** sell_submissions.overall_condition */
export const OVERALL_CONDITIONS: readonly Choice[] = [
  { value: "mostly_clean", label: "Mostly clean" },
  { value: "mixed", label: "A mix" },
  { value: "played", label: "Mostly played" },
  { value: "damaged", label: "Some water or mold damage" },
  { value: "not_sure", label: "Not sure" },
];

export function choiceLabel(choices: readonly Choice[], value: string | null | undefined): string | null {
  return choices.find((c) => c.value === value)?.label ?? null;
}

export interface SellerExtras {
  estimatedCardCount: number | null;
  sortedState: string | null;
  overallCondition: string | null;
  askingPriceCents: number | null;
}

export const MAX_ASKING_PRICE_CENTS = 100_000_000;

/** Cleans whatever a form sent. Anything odd becomes null: these are all optional. */
export function cleanSellerExtras(raw: unknown): SellerExtras {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const oneOf = (choices: readonly Choice[], v: unknown) =>
    typeof v === "string" && choices.some((c) => c.value === v) ? v : null;
  const price = r.askingPriceCents;
  return {
    estimatedCardCount: parseCardCount(r.estimatedCardCount),
    sortedState: oneOf(SORTED_STATES, r.sortedState),
    overallCondition: oneOf(OVERALL_CONDITIONS, r.overallCondition),
    askingPriceCents:
      typeof price === "number" && Number.isInteger(price) && price > 0 && price <= MAX_ASKING_PRICE_CENTS ? price : null,
  };
}

/** The same answers as plain lines, for emails and as a fallback in a lead's notes. */
export function describeSellerExtras(extras: SellerExtras): string[] {
  const lines: string[] = [];
  if (extras.estimatedCardCount) lines.push(`About ${extras.estimatedCardCount.toLocaleString("en-US")} cards`);
  const sorted = choiceLabel(SORTED_STATES, extras.sortedState);
  if (sorted) lines.push(`Sorted? ${sorted}`);
  const condition = choiceLabel(OVERALL_CONDITIONS, extras.overallCondition);
  if (condition) lines.push(`Condition: ${condition}`);
  if (extras.askingPriceCents) {
    lines.push(
      `Asking price: ${(extras.askingPriceCents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" })}`,
    );
  }
  return lines;
}

// ---- Rates (owner-set, off until turned on) ---------------------------------

export const BULK_CATEGORIES = [
  { key: "commons_uncommons", label: "Commons & uncommons", hint: "Black or silver set symbol" },
  { key: "rares", label: "Bulk rares", hint: "Gold set symbol, low value" },
  { key: "mythics", label: "Bulk mythics", hint: "Orange-red set symbol, low value" },
  { key: "foils", label: "Bulk foils", hint: "Shiny commons and uncommons" },
  { key: "basic_lands", label: "Basic lands", hint: "Plains, Island, Swamp, Mountain, Forest" },
  { key: "unsorted", label: "Unsorted, all mixed", hint: "Everything together, not separated" },
] as const;

export type BulkCategory = (typeof BULK_CATEGORIES)[number]["key"];

export function isBulkCategory(value: unknown): value is BulkCategory {
  return BULK_CATEGORIES.some((c) => c.key === value);
}

export const MAX_BULK_RATE_CENTS = 1_000_000;

export interface PublicBulkRates {
  /** The owner has turned the value estimate on and at least one rate is live. */
  estimatorEnabled: boolean;
  rates: { category: BulkCategory; ratePerThousandCents: number }[];
  minimumCards: number | null;
  shippingNote: string | null;
}

export const NO_BULK_RATES: PublicBulkRates = {
  estimatorEnabled: false,
  rates: [],
  minimumCards: null,
  shippingNote: null,
};

/** Reads what bulk_buy_public() returned; anything unexpected reads as "no rates". */
export function parsePublicBulkRates(raw: unknown): PublicBulkRates {
  if (!raw || typeof raw !== "object") return NO_BULK_RATES;
  const r = raw as Record<string, unknown>;
  const rates = (Array.isArray(r.rates) ? r.rates : []).flatMap((entry) => {
    const e = (entry ?? {}) as Record<string, unknown>;
    const cents = e.ratePerThousandCents;
    return isBulkCategory(e.category) && typeof cents === "number" && cents > 0
      ? [{ category: e.category, ratePerThousandCents: cents }]
      : [];
  });
  return {
    estimatorEnabled: r.estimatorEnabled === true && rates.length > 0,
    rates,
    minimumCards: typeof r.minimumCards === "number" && r.minimumCards > 0 ? r.minimumCards : null,
    shippingNote: typeof r.shippingNote === "string" && r.shippingNote.trim() ? r.shippingNote.trim() : null,
  };
}

export function bulkEstimateCents(
  rates: PublicBulkRates["rates"],
  counts: Partial<Record<BulkCategory, number>>,
): number {
  return rates.reduce(
    (sum, r) => sum + Math.round((positive(counts[r.category] ?? 0) / 1000) * r.ratePerThousandCents),
    0,
  );
}

// ---- Deal math (admin only) -------------------------------------------------

export interface DealNumbers {
  offerValueCents: number | null;
  purchaseAmountCents: number | null;
  /** Gas, postage, fees: what it cost to get the cards beyond the price paid. */
  acquisitionCostCents: number | null;
  /** What staff expect the cards to bring in, after selling fees. */
  expectedResaleCents: number | null;
  /** What they've actually brought in so far. */
  realizedRevenueCents: number | null;
}

/** What the cards cost: the purchase amount, or the offer while nothing's been bought yet. */
export function dealCostCents(d: DealNumbers): number | null {
  const price = d.purchaseAmountCents ?? d.offerValueCents;
  return price == null ? null : price + (d.acquisitionCostCents ?? 0);
}

export function expectedProfitCents(d: DealNumbers): number | null {
  const cost = dealCostCents(d);
  return cost == null || d.expectedResaleCents == null ? null : d.expectedResaleCents - cost;
}

/** Only once bought: revenue so far, less what was actually paid. Negative until it has paid for itself. */
export function realizedProfitCents(d: DealNumbers): number | null {
  if (d.purchaseAmountCents == null || d.realizedRevenueCents == null) return null;
  return d.realizedRevenueCents - d.purchaseAmountCents - (d.acquisitionCostCents ?? 0);
}
