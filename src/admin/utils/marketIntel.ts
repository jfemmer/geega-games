// Market Intelligence: shared by the daily job (api/_lib/marketIntel.ts), the
// admin API (api/admin/market-intel.ts) and the admin pages
// (src/admin/pages/marketIntel/). Mirrors the mi_* tables and functions in
// supabase/migrations/20261209210000_market_intelligence.sql.
// Pure module — no browser or Node APIs.
//
// Everything here is informational. Nothing in Market Intelligence changes a
// price, a listing, inventory or a purchase.

export type MiStrategy = "model" | "momentum" | "control";
export type MiStage = "pre_spike" | "in_spike";
export type MiOutcome = "pending" | "hit" | "rose_then_fell" | "failed";
/** Which Scryfall (TCGplayer market) price a prediction is about. */
export type MiFinish = "nonfoil" | "foil" | "etched";
export type MiAction = "hold" | "monitor" | "sell" | "acquire";
export type MiSellReason = "take_profit" | "time_exit" | "no_price";

/** Checkpoints after the price day a prediction was made on. */
export const MI_HORIZONS = [1, 2, 3, 7, 14, 30, 60] as const;
export type MiHorizon = (typeof MI_HORIZONS)[number];
/** The claim: the target is reached at a checkpoint within this many days. */
export const MI_WINDOW_DAYS = 30;
/** Fewer evaluated predictions than this per group and comparisons say "not enough data yet". */
export const MI_MIN_SAMPLE = 30;

export const MI_FINISHES: readonly MiFinish[] = ["nonfoil", "foil", "etched"];

export const STRATEGY_LABELS: Record<MiStrategy, string> = {
  model: "Model",
  momentum: "Momentum baseline",
  control: "Random control",
};

export const STRATEGY_DESCRIPTIONS: Record<MiStrategy, string> = {
  model: "The model's picks: cards it expects to rise.",
  momentum: "The day's biggest 7-day risers, the simple strategy the model has to beat.",
  control: "One random card per model pick, matched on finish, rarity and price, to show what chance alone does.",
};

export const STAGE_LABELS: Record<MiStage, string> = {
  pre_spike: "Before a spike",
  in_spike: "During a spike",
};

export const OUTCOME_LABELS: Record<MiOutcome, string> = {
  pending: "Waiting",
  hit: "Hit target",
  rose_then_fell: "Rose, then fell",
  failed: "Missed",
};

export const ACTION_LABELS: Record<MiAction, string> = {
  hold: "Hold",
  monitor: "Monitor",
  sell: "Consider selling",
  acquire: "Consider buying more",
};

export const SELL_REASON_LABELS: Record<MiSellReason, string> = {
  take_profit: "Took profit",
  time_exit: "Window closed",
  no_price: "No price",
};

export const FINISH_SHORT: Record<MiFinish, string> = { nonfoil: "Nonfoil", foil: "Foil", etched: "Etched" };

/** Sort orders for Prediction Results (mi_list_predictions' `sort`). */
export type MiResultSort = "newest" | "oldest" | "gain" | "drop" | "score" | "price" | "profit" | "name";
export const MI_RESULT_SORTS: readonly { value: MiResultSort; label: string; modelOnly?: boolean }[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "gain", label: "Biggest rise since predicted" },
  { value: "drop", label: "Biggest drop since predicted" },
  { value: "score", label: "Strongest signal", modelOnly: true },
  { value: "price", label: "Price: high to low" },
  { value: "profit", label: "Best simulated trade" },
  { value: "name", label: "Card name (A–Z)" },
];
export function isMiResultSort(v: unknown): v is MiResultSort {
  return typeof v === "string" && MI_RESULT_SORTS.some((s) => s.value === v);
}

/** Percent change from the predicted price to `nowCents`. */
export function changeSincePct(entryCents: number, nowCents: number | null | undefined): number | null {
  if (nowCents == null || !(entryCents > 0)) return null;
  return ((nowCents - entryCents) / entryCents) * 100;
}

/**
 * How far the price has gone from the predicted price toward the target:
 * 0 at or below the predicted price, 1 at or above the target.
 */
export function targetProgress(entryCents: number, targetCents: number, nowCents: number | null | undefined): number | null {
  if (nowCents == null || !(targetCents > entryCents)) return null;
  return Math.min(1, Math.max(0, (nowCents - entryCents) / (targetCents - entryCents)));
}

/** Where a prediction is in its window as of `today`: day 0 is the day it was made. */
export function windowDay(priceDate: string, today: string | null | undefined, windowDays: number): { day: number; closed: boolean } | null {
  if (!today) return null;
  const day = Math.max(0, daysBetween(priceDate, today));
  return { day: Math.min(day, windowDays), closed: day >= windowDays };
}

/* ------------------------------------------------------------------ *
 * Model tuning (the score's weights; changed only by the owner, from a
 * Daily Review suggestion — see marketIntelReview.ts)
 * ------------------------------------------------------------------ */

/**
 * Points each signal can add to the model's score (the bonus parts sum to
 * 100), and what each penalty takes off. The context signals (demand,
 * scarcity, banned, and the two reprint penalties) start at 0 — heuristic-v1
 * doesn't use them — until a tuning gives them weight.
 */
export interface ScoreWeights {
  persistence: number;
  breadth: number;
  finish: number;
  acceleration: number;
  steadiness: number;
  early: number;
  /** Popular in Commander decks (EDHREC rank). */
  demand: number;
  /** On the Reserved List, or few printings. */
  scarcity: number;
  /** Banned in Commander (an unban would send it up). */
  banned: number;
  /** Taken off for 3+ down days in the week. */
  manyDownDays: number;
  /** Taken off for a 30-day fall of more than 25%. */
  longFall: number;
  /** Taken off when a new printing has been announced (released within 90 days). */
  reprintSoon: number;
  /** Taken off when a new printing came out in the last 60 days. */
  recentReprint: number;
}

/** The parts that add points (rescaled to total 100). */
export const SCORE_PARTS = ["persistence", "breadth", "finish", "acceleration", "steadiness", "early", "demand", "scarcity", "banned"] as const;
export type ScorePart = (typeof SCORE_PARTS)[number];
/** The parts that take points off (each 0–50). */
export const PENALTY_PARTS = ["manyDownDays", "longFall", "reprintSoon", "recentReprint"] as const;
export type PenaltyPart = (typeof PENALTY_PARTS)[number];
/** heuristic-v1's original parts (their weights make up the legacy tuning key). */
const LEGACY_PARTS = ["persistence", "breadth", "finish", "acceleration", "steadiness", "early"] as const;
const CONTEXT_PARTS = ["demand", "scarcity", "banned", "reprintSoon", "recentReprint"] as const;

/** heuristic-v1 as first released. */
export const DEFAULT_SCORE_WEIGHTS: ScoreWeights = {
  persistence: 25,
  breadth: 20,
  finish: 10,
  acceleration: 15,
  steadiness: 15,
  early: 15,
  demand: 0,
  scarcity: 0,
  banned: 0,
  manyDownDays: 10,
  longFall: 5,
  reprintSoon: 0,
  recentReprint: 0,
};

/** The score a card needs to be picked, unless a tuning sets its own. */
export const DEFAULT_SCORE_THRESHOLD = 55;

export interface ModelTuning {
  weights: ScoreWeights;
  /** Don't pick cards already spiking (up 40%+ on the week or 25%+ in 3 days). */
  skipInSpike: boolean;
  /** The score a card needs to be picked (absent: 55). Learned tunings set their own. */
  threshold?: number;
}

export const DEFAULT_TUNING: ModelTuning = { weights: DEFAULT_SCORE_WEIGHTS, skipInSpike: false };

const round1 = (v: number) => Math.round(v * 10) / 10;

/** The bonus parts rescaled to total 100; penalties kept within 0–50; a threshold within 20–85. */
export function normalizeTuning(t: ModelTuning): ModelTuning {
  const weights = { ...DEFAULT_SCORE_WEIGHTS, ...t.weights };
  const total = SCORE_PARTS.reduce((n, k) => n + Math.max(0, weights[k] || 0), 0);
  const w = { ...weights };
  for (const k of SCORE_PARTS) w[k] = total > 0 ? round1((Math.max(0, weights[k] || 0) * 100) / total) : DEFAULT_SCORE_WEIGHTS[k];
  for (const k of PENALTY_PARTS) w[k] = round1(Math.min(50, Math.max(0, weights[k] || 0)));
  const out: ModelTuning = { weights: w, skipInSpike: Boolean(t.skipInSpike) };
  if (t.threshold != null && Number.isFinite(t.threshold) && Math.round(t.threshold) !== DEFAULT_SCORE_THRESHOLD) {
    out.threshold = Math.round(Math.min(85, Math.max(20, t.threshold)));
  }
  return out;
}

/** A short, stable identity for a tuning (same weights → same key; heuristic-v1's keys are unchanged by the context signals). */
export function tuningKey(t: ModelTuning): string {
  const n = normalizeTuning(t);
  const legacy = [...LEGACY_PARTS.map((k) => n.weights[k]), n.weights.manyDownDays, n.weights.longFall, n.skipInSpike ? 1 : 0].join("/");
  const extra = CONTEXT_PARTS.filter((k) => n.weights[k] > 0).map((k) => `${k}:${n.weights[k]}`);
  if (n.threshold != null) extra.push(`t:${n.threshold}`);
  return extra.length ? `${legacy}/${extra.join("/")}` : legacy;
}

export function isDefaultTuning(t: ModelTuning | null | undefined): boolean {
  return !t || tuningKey(t) === tuningKey(DEFAULT_TUNING);
}

/** The model's current weights when they aren't the original (mi_settings.model_weights). */
export interface AdoptedTuning {
  tuning: ModelTuning;
  /** The review setting it came from ("learned", "breadth_up", "previous", …). */
  variant: string;
  /** What the model was called before this change (for going back). */
  previousLabel?: string;
  /** What this change did to the weights before it, in words. */
  changes?: string[];
  label: string;
  adoptedAt: string;
  reviewDate: string;
  evidence: { horizon: number; days: number; picks: number; hits: number; currentPicks: number; currentHits: number; pValue: number };
  /** True when the model changed itself (self-tuning) rather than the owner. */
  auto?: boolean;
  /** The weights in use before this change (null: the original model), so a change that does worse can be undone. */
  previous?: ModelTuning | null;
}

function parseWeights(raw: unknown): ModelTuning | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  const w = t.weights as Record<string, unknown> | undefined;
  if (!w || typeof w !== "object") return null;
  const weights = { ...DEFAULT_SCORE_WEIGHTS };
  for (const k of Object.keys(DEFAULT_SCORE_WEIGHTS) as (keyof ScoreWeights)[]) {
    if (w[k] == null) continue; // a signal added later: 0 (its default)
    const v = Number(w[k]);
    if (!Number.isFinite(v) || v < 0 || v > 100) return null;
    weights[k] = v;
  }
  const threshold = t.threshold == null ? undefined : Number(t.threshold);
  return normalizeTuning({ weights, skipInSpike: t.skipInSpike === true, threshold: Number.isFinite(threshold) ? threshold : undefined });
}

/** mi_settings.model_weights → a checked AdoptedTuning, or null (unset or malformed: the original model). */
export function parseAdoptedTuning(raw: unknown): AdoptedTuning | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const tuning = parseWeights(r.tuning);
  if (!tuning) return null;
  const e = (r.evidence ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const out: AdoptedTuning = {
    tuning,
    variant: str(r.variant, 40),
    label: str(r.label, 200),
    adoptedAt: str(r.adoptedAt, 40),
    reviewDate: str(r.reviewDate, 10),
    evidence: {
      horizon: n(e.horizon),
      days: n(e.days),
      picks: n(e.picks),
      hits: n(e.hits),
      currentPicks: n(e.currentPicks),
      currentHits: n(e.currentHits),
      pValue: n(e.pValue),
    },
  };
  if (r.auto === true) out.auto = true;
  if ("previous" in r) out.previous = r.previous == null ? null : parseWeights(r.previous);
  if (typeof r.previousLabel === "string") out.previousLabel = r.previousLabel.slice(0, 200);
  if (Array.isArray(r.changes)) out.changes = r.changes.filter((c): c is string => typeof c === "string").slice(0, 20).map((c) => c.slice(0, 200));
  return out;
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

export interface MiSettings {
  enabled: boolean;
  /** Model terms (a change starts a new model version). */
  minPriceCents: number;
  targetRisePct: number;
  predictionsPerDay: number;
  /** Cost assumptions for every profit figure. */
  sellFeePct: number;
  sellFeeFixedCents: number;
  shipOutCents: number;
  buyShipCents: number;
  minMarginPct: number;
  /** Purchase-price sources. */
  useCardKingdom: boolean;
  useTcgcsv: boolean;
  /** Self-tuning: the model adopts a proven better setting by itself (at most every 14 days) and goes back if a change does worse. */
  autoTune: boolean;
  /**
   * The score's weights when the owner has adopted a Daily Review suggestion
   * (null: the original model). Read-only here: changed only by the review's
   * adopt/reset actions, never by the settings form.
   */
  modelTuning: AdoptedTuning | null;
}

export const DEFAULT_MI_SETTINGS: MiSettings = {
  enabled: true,
  minPriceCents: 500,
  targetRisePct: 20,
  predictionsPerDay: 20,
  sellFeePct: 13.25,
  sellFeeFixedCents: 30,
  shipOutCents: 100,
  buyShipCents: 100,
  minMarginPct: 15,
  useCardKingdom: true,
  useTcgcsv: false,
  autoTune: true,
  modelTuning: null,
};

/** Bounds, matching the mi_settings check constraints. */
export const MI_SETTING_LIMITS = {
  minPriceCents: [25, 1_000_000],
  targetRisePct: [5, 200],
  predictionsPerDay: [1, 50],
  sellFeePct: [0, 50],
  sellFeeFixedCents: [0, 1000],
  shipOutCents: [0, 2000],
  buyShipCents: [0, 2000],
  minMarginPct: [0, 200],
} as const satisfies Record<string, readonly [number, number]>;

type NumericSetting = keyof typeof MI_SETTING_LIMITS;

export function miSettingsFromRow(row: Record<string, unknown>): MiSettings {
  const num = (k: string, d: number) => {
    const v = Number(row[k]);
    return Number.isFinite(v) ? v : d;
  };
  const bool = (k: string, d: boolean) => (typeof row[k] === "boolean" ? (row[k] as boolean) : d);
  const d = DEFAULT_MI_SETTINGS;
  return {
    enabled: bool("enabled", d.enabled),
    minPriceCents: num("min_price_cents", d.minPriceCents),
    targetRisePct: num("target_rise_pct", d.targetRisePct),
    predictionsPerDay: num("predictions_per_day", d.predictionsPerDay),
    sellFeePct: num("sell_fee_pct", d.sellFeePct),
    sellFeeFixedCents: num("sell_fee_fixed_cents", d.sellFeeFixedCents),
    shipOutCents: num("ship_out_cents", d.shipOutCents),
    buyShipCents: num("buy_ship_cents", d.buyShipCents),
    minMarginPct: num("min_margin_pct", d.minMarginPct),
    useCardKingdom: bool("use_cardkingdom", d.useCardKingdom),
    useTcgcsv: bool("use_tcgcsv", d.useTcgcsv),
    // Only once the database has the setting (so it can always be turned off).
    autoTune: row.auto_tune === true,
    modelTuning: parseAdoptedTuning(row.model_weights),
  };
}

export function miSettingsToRow(s: MiSettings): Record<string, number | boolean> {
  return {
    enabled: s.enabled,
    min_price_cents: s.minPriceCents,
    target_rise_pct: s.targetRisePct,
    predictions_per_day: s.predictionsPerDay,
    sell_fee_pct: s.sellFeePct,
    sell_fee_fixed_cents: s.sellFeeFixedCents,
    ship_out_cents: s.shipOutCents,
    buy_ship_cents: s.buyShipCents,
    min_margin_pct: s.minMarginPct,
    use_cardkingdom: s.useCardKingdom,
    use_tcgcsv: s.useTcgcsv,
    auto_tune: s.autoTune,
  };
}

const SETTING_NAMES: Record<NumericSetting, string> = {
  minPriceCents: "Minimum card price",
  targetRisePct: "Target rise",
  predictionsPerDay: "Predictions per day",
  sellFeePct: "Selling fee %",
  sellFeeFixedCents: "Fixed selling fee",
  shipOutCents: "Shipping a sold card",
  buyShipCents: "Shipping a bought card",
  minMarginPct: "Minimum margin",
};

export type MiSettingsValidation = { ok: true; settings: MiSettings } | { ok: false; error: string };

/** A full settings object from the browser, checked field by field. */
export function validateMiSettings(input: unknown): MiSettingsValidation {
  if (!input || typeof input !== "object") return { ok: false, error: "Settings are missing." };
  const raw = input as Record<string, unknown>;
  const out = { ...DEFAULT_MI_SETTINGS };
  for (const key of ["enabled", "useCardKingdom", "useTcgcsv"] as const) {
    if (typeof raw[key] !== "boolean") return { ok: false, error: `Choose on or off for ${key}.` };
    out[key] = raw[key] as boolean;
  }
  // Optional (added later): left out, it's on.
  if (raw.autoTune !== undefined && typeof raw.autoTune !== "boolean") return { ok: false, error: "Choose on or off for self-tuning." };
  out.autoTune = raw.autoTune !== false;
  for (const key of Object.keys(MI_SETTING_LIMITS) as NumericSetting[]) {
    const v = raw[key];
    const [min, max] = MI_SETTING_LIMITS[key];
    const whole = key !== "sellFeePct";
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max || (whole && !Number.isInteger(v))) {
      return { ok: false, error: `${SETTING_NAMES[key]} must be ${whole ? "a whole number " : ""}between ${min} and ${max}.` };
    }
    out[key] = whole ? v : Math.round(v * 100) / 100;
  }
  return { ok: true, settings: out };
}

/** The settings that define the model; changing one starts a new model version. */
export function modelTermsChanged(a: MiSettings, b: MiSettings): boolean {
  return a.minPriceCents !== b.minPriceCents || a.targetRisePct !== b.targetRisePct || a.predictionsPerDay !== b.predictionsPerDay;
}

/** What a simulated buy records (the database works out every trade's money from these). */
export interface MiAssumptions {
  sell_fee_pct: number;
  sell_fee_fixed_cents: number;
  ship_out_cents: number;
  buy_ship_cents: number;
  min_margin_pct: number;
}

export function assumptionsFrom(s: MiSettings): MiAssumptions {
  return {
    sell_fee_pct: s.sellFeePct,
    sell_fee_fixed_cents: s.sellFeeFixedCents,
    ship_out_cents: s.shipOutCents,
    buy_ship_cents: s.buyShipCents,
    min_margin_pct: s.minMarginPct,
  };
}

/* ------------------------------------------------------------------ *
 * Money
 * ------------------------------------------------------------------ */

type CostTerms = Pick<MiSettings, "sellFeePct" | "sellFeeFixedCents" | "shipOutCents" | "buyShipCents" | "minMarginPct">;

/** What one copy sold at `priceCents` brings in after selling fees and shipping it out. */
export function netSaleCents(priceCents: number, s: CostTerms): number {
  return priceCents - Math.round((priceCents * s.sellFeePct) / 100) - s.sellFeeFixedCents - s.shipOutCents;
}

/** Profit on one copy bought at `buyCents` (plus shipping in) and sold at `sellCents`. */
export function estimatedProfitCents(buyCents: number, sellCents: number, s: CostTerms): number {
  return netSaleCents(sellCents, s) - (buyCents + s.buyShipCents);
}

/**
 * The lowest price one copy bought at `buyCents` (plus shipping in) can sell
 * for and still return the minimum margin after fees and shipping out — the
 * simulated portfolio's take-profit price. Same rule as public.mi_profit_price.
 */
export function profitPriceCents(buyCents: number, s: CostTerms): number {
  const cost = buyCents + s.buyShipCents;
  return Math.ceil((cost * (1 + s.minMarginPct / 100) + s.sellFeeFixedCents + s.shipOutCents) / Math.max(1 - s.sellFeePct / 100, 0.01));
}

/**
 * The most to pay for one copy (before shipping it in) so that selling at the
 * predicted value still clears the minimum margin on what was spent. Never
 * below zero.
 */
export function maxBuyCents(predictedCents: number, s: CostTerms): number {
  const net = netSaleCents(predictedCents, s);
  const allIn = Math.floor(net / (1 + s.minMarginPct / 100));
  return Math.max(0, allIn - s.buyShipCents);
}

/* ------------------------------------------------------------------ *
 * Suggested actions for cards the store already owns
 * ------------------------------------------------------------------ */

export interface ActionInput {
  stage: MiStage;
  score: number | null;
  entryCents: number;
  targetCents: number;
  /** Latest market price. */
  currentCents: number | null;
  /** Days since the prediction's price day. */
  ageDays: number;
  /** Cheapest verified purchase price, if any, and the most worth paying. */
  lowestBuyCents: number | null;
  maxBuyCents: number;
}

export interface ActionAdvice {
  action: MiAction;
  reason: string;
}

/**
 * A suggestion only — never applied. In order:
 *   - the price already reached the target: consider selling (or repricing);
 *   - more than 5% under the entry price a week or more in: monitor;
 *   - already mid-spike: monitor (spikes often reverse);
 *   - a strong early signal and a verified copy under the most worth paying:
 *     consider buying more;
 *   - otherwise hold.
 */
export function suggestAction(a: ActionInput): ActionAdvice {
  const current = a.currentCents ?? a.entryCents;
  if (current >= a.targetCents) {
    return { action: "sell", reason: "The market price has reached the predicted value. Consider selling or repricing while it lasts." };
  }
  if (a.ageDays >= 7 && current < a.entryCents * 0.95) {
    return { action: "monitor", reason: "The price has slipped since the prediction. Watch it before acting." };
  }
  if (a.stage === "in_spike") {
    return { action: "monitor", reason: "Already mid-spike. Spikes often reverse, so watch for the peak." };
  }
  if ((a.score ?? 0) >= 70 && a.lowestBuyCents != null && a.lowestBuyCents <= a.maxBuyCents) {
    return { action: "acquire", reason: "Strong early signal, and a verified copy costs less than the most worth paying." };
  }
  return { action: "hold", reason: "Predicted to rise. Hold rather than discount it." };
}

/* ------------------------------------------------------------------ *
 * Statistics
 * ------------------------------------------------------------------ */

/** Standard normal CDF (Abramowitz & Stegun 7.1.26). */
function normalCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

export interface RateComparison {
  /** Rate A minus rate B, in percentage points. */
  diffPts: number;
  /** One-sided p-value that A's rate is really higher than B's. */
  pValue: number;
  enoughData: boolean;
}

/** Two-proportion z-test: is A's hit rate higher than B's by more than chance? */
export function compareRates(hitsA: number, nA: number, hitsB: number, nB: number, minSample = MI_MIN_SAMPLE): RateComparison | null {
  if (nA <= 0 || nB <= 0) return null;
  const pA = hitsA / nA;
  const pB = hitsB / nB;
  const pooled = (hitsA + hitsB) / (nA + nB);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / nA + 1 / nB));
  const z = se > 0 ? (pA - pB) / se : 0;
  return {
    diffPts: Math.round((pA - pB) * 1000) / 10,
    pValue: se > 0 ? Math.round((1 - normalCdf(z)) * 1000) / 1000 : 0.5,
    enoughData: nA >= minSample && nB >= minSample,
  };
}

/* ------------------------------------------------------------------ *
 * Links and formatting
 * ------------------------------------------------------------------ */

/** Scryfall's small image for a printing (front face). */
export function scryfallImageUrl(scryfallId: string): string {
  const id = scryfallId.toLowerCase();
  return `https://cards.scryfall.io/small/front/${id[0]}/${id[1]}/${id}.jpg`;
}

/**
 * A card's TCGplayer page, opened on the version we price: foil (and foil
 * etched, which has its own product) or regular. Without it TCGplayer shows
 * the regular version's prices, which for old foils can be a tenth of the
 * foil's.
 */
export function tcgplayerProductUrl(productId: number, finish?: MiFinish): string {
  const base = `https://www.tcgplayer.com/product/${productId}`;
  if (!finish) return base;
  return `${base}?Printing=${finish === "nonfoil" ? "Normal" : "Foil"}`;
}

/** What TCGplayer calls the version a row prices. */
export const TCG_PRINTING: Record<MiFinish, string> = { nonfoil: "regular", foil: "foil", etched: "foil etched" };

/** In words, for a badge's tooltip and the prediction drawer. */
export function spikeText(s: MiSpike): string {
  const from = `$${(s.fromCents / 100).toFixed(2)}`;
  const to = `$${(s.cents / 100).toFixed(2)}`;
  const jump = `${Math.round(s.jumpPct)}%`;
  return s.reason === "extreme"
    ? `Jumped ${jump} in a single day (${from} → ${to}), and no other printing of the card moved like that. Treat ${to} as unconfirmed until more sales back it up.`
    : `Jumped ${jump} in a single day (${from} → ${to}) on a card that rarely sells (its price changed on ${s.moves14} of the last 14 days). One sale at a high asking price can do that, so ${to} isn't confirmed until the card keeps trading near it.`;
}

/** "+12.3%" / "−4.0%" (a real minus sign). */
export function formatChangePct(pct: number | null | undefined, digits = 1): string {
  if (pct == null || !Number.isFinite(pct)) return "—";
  // The sign follows the rounded figure, so −0.2 at no decimals is "0%", not "−0%".
  const v = Number(Number(pct).toFixed(digits));
  const s = Math.abs(v).toFixed(digits);
  return v > 0 ? `+${s}%` : v < 0 ? `−${s}%` : `${s}%`;
}

/** Share as a percent, "—" with nothing to divide. */
export function formatRate(hits: number, n: number, digits = 0): string {
  if (!n) return "—";
  return `${((hits / n) * 100).toFixed(digits)}%`;
}

/** YYYY-MM-DD plus n days (UTC). */
export function addDaysIso(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Whole days from a to b (YYYY-MM-DD). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

export const MI_ADMIN_BASE = "/admin_dashboard/market-intel";

export const MI_SUBSECTIONS = [
  { key: "overview", label: "Overview" },
  { key: "predictions", label: "Predicted Price Increases" },
  { key: "trends", label: "Emerging Trends" },
  { key: "results", label: "Prediction Results" },
  { key: "inventory", label: "Inventory Opportunities" },
  { key: "portfolio", label: "Simulated Portfolio" },
  { key: "accuracy", label: "Prediction Accuracy" },
  { key: "review", label: "Daily Review" },
  { key: "settings", label: "Settings" },
] as const;

export type MiSubsection = (typeof MI_SUBSECTIONS)[number]["key"];

export function isMiSubsection(value: unknown): value is MiSubsection {
  return MI_SUBSECTIONS.some((s) => s.key === value);
}

/** "/admin_dashboard/market-intel/results" → "results" (overview when missing or unknown). */
export function miSubsectionOf(path: string): MiSubsection {
  const clean = path.split("?")[0].replace(/\/+$/, "");
  const rest = clean.startsWith(MI_ADMIN_BASE) ? clean.slice(MI_ADMIN_BASE.length + 1) : "";
  const key = rest.split("/")[0];
  return isMiSubsection(key) ? key : "overview";
}

/* ------------------------------------------------------------------ *
 * API shapes (api/admin/market-intel.ts)
 * ------------------------------------------------------------------ */

export interface MiRun {
  id: number;
  priceDate: string;
  status: "running" | "completed" | "failed";
  trigger: string;
  startedAt: string;
  finishedAt: string | null;
  attempts: number;
  historyDays: number | null;
  printingsChecked: number | null;
  modelPredictions: number;
  momentumPredictions: number;
  controlPredictions: number;
  evaluationsRecorded: number;
  exitsRecorded: number;
  sourcingStatus: string;
  sourcingNote: string | null;
  predictionsDigest: string | null;
  error: string | null;
}

export interface MiCheckpoint {
  date: string;
  cents: number | null;
  changePct: number | null;
  hit: boolean;
}

export interface MiPrediction {
  id: number;
  strategy: MiStrategy;
  modelVersionId: number;
  priceDate: string;
  recordedAt: string;
  scryfallId: string;
  finish: MiFinish;
  oracleId: string | null;
  cardName: string;
  setCode: string;
  setName: string | null;
  collectorNumber: string;
  rarity: string | null;
  tcgplayerId: number | null;
  entryCents: number;
  targetPct: number;
  targetCents: number;
  windowDays: number;
  stage: MiStage;
  score: number | null;
  features: Record<string, number | null>;
  matchedTo: number | null;
  checkpoints: Partial<Record<string, MiCheckpoint>>;
  latestHorizon: number | null;
  latestChangePct: number | null;
  bestChangePct: number | null;
  firstHitHorizon: number | null;
  outcome: MiOutcome;
  final: boolean;
  buyCashCents: number | null;
  /** The simulated trade's take-profit price (see profitPriceCents). */
  profitPriceCents: number | null;
  sellDate: string | null;
  sellPriceCents: number | null;
  sellCashCents: number | null;
  sellReason: MiSellReason | null;
  netCents: number | null;
  lastCents: number | null;
  lastDate: string | null;
  /** Set by the views when today's price for this card is an unconfirmed spike. */
  spike?: MiSpike | null;
}

/** A purchase-price quote for one printing + finish (from the daily report). */
export interface MiSourcing {
  tcgplayerId: number | null;
  tcgMarketCents: number | null;
  /** TCGplayer Low via TCGCSV (only when turned on in Settings). */
  tcgLowCents: number | null;
  ck: {
    url: string;
    nmCents: number | null;
    nmQty: number;
    /** The cheapest condition Card Kingdom has in stock. */
    cheapest: { condition: string; cents: number; qty: number } | null;
  } | null;
}

export interface MiSetTrend {
  setCode: string;
  setName: string | null;
  risers: number;
  priced: number;
  medianRisePct: number;
  topCards: string[];
}

export interface MiCardTrend {
  oracleId: string;
  name: string;
  printingsRising: number;
  medianRisePct: number;
  maxCents: number;
  scryfallId: string;
}

export interface MiWatchItem {
  scryfallId: string;
  finish: MiFinish;
  name: string;
  setCode: string;
  setName: string | null;
  collectorNumber: string;
  rarity: string | null;
  cents: number;
  score: number;
  stage: MiStage;
  c1: number | null;
  c3: number | null;
  c7: number | null;
  c14: number | null;
  reason: "below_threshold" | "cooldown" | "daily_cap" | "diversity" | "already_spiking";
}

/** A price resting on a jump we can't trust yet (marketIntelModel.spikeReason). */
export interface MiSpike {
  /** thin: a big one-day jump on a card that rarely sells; extreme: a one-day jump of more than 300%. */
  reason: "thin" | "extreme";
  /** The price before the jump, and today's. */
  fromCents: number;
  cents: number;
  jumpPct: number;
  /** Days the price changed in the last 14. */
  moves14: number;
}

export interface MiReport {
  v: 1;
  priceDate: string;
  generatedAt: string;
  historyDays: number;
  /** "<scryfallId>|<finish>" → market cents today, for every card the store owns. */
  marks: Record<string, number>;
  /** "<scryfallId>|<finish>" → today's price is an unconfirmed spike, for cards under test or in stock (absent on reports before this was recorded). */
  spikes?: Record<string, MiSpike>;
  trends: { sets: MiSetTrend[]; cards: MiCardTrend[]; watchlist: MiWatchItem[] };
  /** "<scryfallId>|<finish>" → quote, for open model predictions. */
  sourcing: Record<string, MiSourcing>;
  sources: { cardkingdom: string; tcgcsv: string; checkedAt: string | null };
}

export function seriesKey(scryfallId: string, finish: string): string {
  return `${scryfallId}|${finish}`;
}

export interface MiOwnedRow {
  key: string;
  scryfallId: string;
  finish: MiFinish;
  cardName: string;
  setCode: string;
  setName: string | null;
  collectorNumber: string;
  quantity: number;
  /** Weighted average cost of the copies with a cost on file (null: none). */
  avgCostCents: number | null;
  costKnownQty: number;
  listedMinCents: number | null;
  listedMaxCents: number | null;
  currentCents: number | null;
  predictedCents: number | null;
  potentialIncreaseCents: number | null;
  prediction: MiPrediction | null;
  advice: ActionAdvice | null;
  lowestBuyCents: number | null;
  maxBuyCents: number | null;
  /** Today's market price is an unconfirmed spike. */
  spike?: MiSpike | null;
}

export interface MiOpportunity {
  prediction: MiPrediction;
  sourcing: MiSourcing | null;
  ownedQty: number;
  lowestBuyCents: number | null;
  lowestBuySource: "tcg_low" | "cardkingdom" | null;
  maxBuyCents: number;
  /** Profit on one copy at the lowest verified price (or at market when none). */
  estProfitCents: number;
  profitBasis: "verified" | "market";
}

export interface MiAccuracyHorizon {
  strategy: MiStrategy;
  horizonDays: number;
  n: number;
  priced: number;
  hits: number;
  avgChangePct: number | null;
  medianChangePct: number | null;
  rose: number;
  fell: number;
}

export interface MiAccuracy {
  byHorizon: MiAccuracyHorizon[];
  outcomes: { strategy: MiStrategy; stage: MiStage; outcome: MiOutcome; n: number }[];
  trades: {
    strategy: MiStrategy;
    positions: number;
    closed: number;
    profitable: number;
    realizedCents: number;
    closedCostCents: number;
    openCostCents: number;
    tookProfit: number;
  }[];
  calibration: { band: string; decided: number; hits: number; avgBestChangePct: number | null }[];
  predictions: number;
  firstPriceDate: string | null;
  versions: { id: number; strategy: MiStrategy; code: string; params: Record<string, unknown>; createdAt: string }[];
  /** Model vs control and vs momentum, per checkpoint. */
  comparisons: { horizonDays: number; vsControl: RateComparison | null; vsMomentum: RateComparison | null }[];
}

export interface MiPortfolioSummary {
  strategy: MiStrategy;
  positions: number;
  openPositions: number;
  closedPositions: number;
  winners: number;
  investedCents: number;
  realizedCents: number;
  openCostCents: number;
  openValueCents: number;
  unrealizedCents: number;
}

export interface MiPosition {
  id: number;
  strategy: MiStrategy;
  priceDate: string;
  cardName: string;
  setCode: string;
  setName: string | null;
  collectorNumber: string;
  finish: MiFinish;
  scryfallId: string;
  stage: MiStage;
  score: number | null;
  entryCents: number;
  targetCents: number;
  buyCashCents: number;
  sellDate: string | null;
  sellPriceCents: number | null;
  sellCashCents: number | null;
  sellReason: MiSellReason | null;
  netCents: number | null;
  lastCents: number | null;
  lastDate: string | null;
  quantity: number;
  markCents: number | null;
}
