// Market Intelligence → Daily Review: what the review measures and how it
// talks about it. Shared by the daily job (api/_lib/marketIntelReview.ts),
// the admin API and the Daily Review page. Pure module — no browser or Node APIs.
//
// The review learns from every card the model scores each day (~1,700), not
// just its 20 picks: each day's scored cards are saved, and once 7, 14 and 30
// days have passed their real prices say which ones reached the +20% target.
// From that it measures which signals actually led to hits, whether a higher
// score means a better chance, and whether a different weighting of the score
// would have picked better — which the owner can then choose to adopt.

import {
  DEFAULT_SCORE_THRESHOLD,
  DEFAULT_TUNING,
  PENALTY_PARTS,
  SCORE_PARTS,
  normalizeTuning,
  type MiFinish,
  type MiOutcome,
  type MiStage,
  type ModelTuning,
  type PenaltyPart,
  type ScorePart,
} from "./marketIntel.js";

export const REVIEW_HORIZONS = [7, 14, 30] as const;
export type ReviewHorizon = (typeof REVIEW_HORIZONS)[number];

/** A setting must have this many simulated picks (and so must the current model) before it can be judged. */
export const REVIEW_MIN_PICKS = 200;
/** …and beat the current model by at least this many points and this ratio, at this significance, in both halves of the days. */
export const REVIEW_MIN_GAIN_PTS = 3;
export const REVIEW_MIN_GAIN_RATIO = 1.15;
export const REVIEW_MAX_P = 0.01;
/** Self-tuning changes the model at most this often (going back to the previous weights can happen any time it's proven). */
export const SELF_TUNE_MIN_DAYS = 14;
/** The learned setting needs this many graded cards (and hits) to fit. */
export const LEARN_MIN_EXAMPLES = 3000;
export const LEARN_MIN_HITS = 60;

/* ------------------------------------------------------------------ *
 * Settings the review tests against the current model
 * ------------------------------------------------------------------ */

export interface TuningVariant {
  id: string;
  label: string;
  description: string;
  apply: (t: ModelTuning) => ModelTuning;
}

const PART_NAMES: Record<ScorePart, { more: string; less: string; what: string }> = {
  demand: { more: "More weight on popular Commander cards", less: "Ignore popularity", what: "how popular it is in Commander decks (EDHREC)" },
  scarcity: { more: "More weight on scarce cards", less: "Ignore scarcity", what: "being on the Reserved List or having few printings" },
  banned: { more: "More weight on cards banned in Commander", less: "Ignore Commander bans", what: "being banned in Commander (an unban would send it up)" },
  persistence: { more: "More weight on rising day after day", less: "Ignore how many days it rose", what: "how many of the last 7 days it rose" },
  breadth: { more: "More weight on other printings rising", less: "Ignore other printings", what: "other printings of the card rising too" },
  finish: { more: "More weight on the other finish rising", less: "Ignore the other finish", what: "the card's other finish (foil or nonfoil) rising too" },
  acceleration: { more: "More weight on a recent speed-up", less: "Ignore a recent speed-up", what: "most of the week's rise coming in the last 3 days" },
  steadiness: { more: "More weight on a smooth climb", less: "Ignore how smooth the climb is", what: "a rise that's large next to its day-to-day noise" },
  early: { more: "More weight on catching it early", less: "Ignore how early it is", what: "being up only 5–40% on the week (still early)" },
};

/** ×by; a signal not weighted yet starts at 10 points when "doubled". */
function scalePart(t: ModelTuning, part: ScorePart, by: number): ModelTuning {
  const now = t.weights[part] ?? 0;
  return normalizeTuning({ ...t, weights: { ...t.weights, [part]: by > 1 && now === 0 ? 10 : now * by } });
}

export const TUNING_VARIANTS: readonly TuningVariant[] = [
  ...SCORE_PARTS.flatMap((part) => [
    {
      id: `${part}_up`,
      label: PART_NAMES[part].more,
      description: `Doubles the points for ${PART_NAMES[part].what}, then rescales the score to 100.`,
      apply: (t: ModelTuning) => scalePart(t, part, 2),
    },
    {
      id: `${part}_off`,
      label: PART_NAMES[part].less,
      description: `Drops the points for ${PART_NAMES[part].what} and spreads them over the other signals.`,
      apply: (t: ModelTuning) => scalePart(t, part, 0),
    },
  ]),
  {
    id: "penalty_up",
    label: "Penalize choppy or falling cards more",
    description: "Doubles the points taken off for 3+ down days in the week or a 30-day fall over 25%.",
    apply: (t) => normalizeTuning({ ...t, weights: { ...t.weights, manyDownDays: t.weights.manyDownDays * 2, longFall: t.weights.longFall * 2 } }),
  },
  {
    id: "reprint_penalty",
    label: "Penalize reprints",
    description: "Takes points off cards with a new printing announced or released in the last 60 days (or doubles those penalties).",
    apply: (t) =>
      normalizeTuning({
        ...t,
        weights: { ...t.weights, reprintSoon: Math.max((t.weights.reprintSoon ?? 0) * 2, 15), recentReprint: Math.max((t.weights.recentReprint ?? 0) * 2, 10) },
      }),
  },
  {
    id: "skip_spikes",
    label: "Skip cards already spiking",
    description: "Never picks a card already up 40%+ on the week or 25%+ in 3 days; the next-best cards take their place.",
    apply: (t) => normalizeTuning({ ...t, skipInSpike: true }),
  },
];

export function variantById(id: string): TuningVariant | undefined {
  return TUNING_VARIANTS.find((v) => v.id === id);
}

/** The settings the review builds itself rather than from the fixed list. */
export const LEARNED_VARIANT = {
  id: "learned",
  label: "Learned from the data",
  description: "Weights fitted to every graded card so far (how much each signal actually raised the odds of a hit), using only what was known on the day it picks for.",
};
export const PREVIOUS_VARIANT = {
  id: "previous",
  label: "Go back to the previous weights",
  description: "The weights in use before the last change, still tested every day so a change that does worse can be undone.",
};

/** What a tuning changes from the original model, in words (for Settings and the review). */
export function describeTuning(t: ModelTuning | null | undefined): string[] {
  if (!t) return [];
  const n = normalizeTuning(t);
  const d = DEFAULT_TUNING.weights;
  const out: string[] = [];
  for (const k of SCORE_PARTS) {
    const was = d[k];
    const now = n.weights[k];
    if (Math.abs(now - was) >= 0.5) out.push(`${PART_LABELS[k]}: ${now.toFixed(0)} point${now.toFixed(0) === "1" ? "" : "s"} (was ${was})`);
  }
  for (const k of PENALTY_PARTS) {
    const was = d[k];
    const now = n.weights[k];
    const pts = (v: number) => (Math.round(v) === 0 ? "none" : `−${v.toFixed(0)}`);
    if (Math.abs(now - was) >= 0.5) out.push(`${PENALTY_LABELS[k]}: ${pts(now)} (was ${pts(was)})`);
  }
  if (n.threshold != null) out.push(`Picks need a score of ${n.threshold} (was ${DEFAULT_SCORE_THRESHOLD})`);
  if (n.skipInSpike) out.push("Skips cards already spiking");
  return out;
}

/**
 * What changes going from one set of weights to another, in words, biggest
 * changes first: "Other printings rising: 33 → 47 points", "Reprint
 * announced: no penalty → −22", "Score needed for a pick: 55 → 60".
 */
export function diffTuning(from: ModelTuning | null | undefined, to: ModelTuning): string[] {
  const a = normalizeTuning(from ?? DEFAULT_TUNING);
  const b = normalizeTuning(to);
  const lines: { size: number; text: string }[] = [];
  const pts = (v: number) => `${v.toFixed(0)} point${v.toFixed(0) === "1" ? "" : "s"}`;
  for (const k of SCORE_PARTS) {
    const was = a.weights[k];
    const now = b.weights[k];
    if (Math.abs(now - was) >= 0.5) lines.push({ size: Math.abs(now - was), text: `${PART_LABELS[k]}: ${was.toFixed(0)} → ${pts(now)}` });
  }
  const pen = (v: number) => (Math.round(v) === 0 ? "no penalty" : `−${v.toFixed(0)}`);
  for (const k of PENALTY_PARTS) {
    const was = a.weights[k];
    const now = b.weights[k];
    if (Math.abs(now - was) >= 0.5) lines.push({ size: Math.abs(now - was), text: `${PENALTY_LABELS[k]}: ${pen(was)} → ${pen(now)}` });
  }
  lines.sort((x, y) => y.size - x.size);
  const out = lines.map((l) => l.text);
  const ta = a.threshold ?? DEFAULT_SCORE_THRESHOLD;
  const tb = b.threshold ?? DEFAULT_SCORE_THRESHOLD;
  if (ta !== tb) out.push(`Score needed for a pick: ${ta} → ${tb}`);
  if (a.skipInSpike !== b.skipInSpike) out.push(b.skipInSpike ? "Now skips cards already spiking" : "No longer skips cards already spiking");
  return out;
}

export const PART_LABELS: Record<ScorePart, string> = {
  persistence: "Rising day after day",
  breadth: "Other printings rising",
  finish: "Other finish rising",
  acceleration: "Recent speed-up",
  steadiness: "Smooth climb",
  early: "Still early",
  demand: "Popular in Commander",
  scarcity: "Reserved List or few printings",
  banned: "Banned in Commander",
};

export const PENALTY_LABELS: Record<PenaltyPart, string> = {
  manyDownDays: "3+ down days in the week",
  longFall: "Fell 25%+ over 30 days",
  reprintSoon: "Reprint announced",
  recentReprint: "Reprinted in the last 60 days",
};

/* ------------------------------------------------------------------ *
 * Signals: the facts about a card on the day it was scored
 * ------------------------------------------------------------------ */

/** A scored card's facts on its day (what the review groups cards by). */
export interface ReviewFacts {
  c1: number | null;
  c3: number | null;
  c7: number | null;
  c30: number | null;
  up7: number;
  down7: number;
  vol14: number | null;
  breadth: number;
  finishRising: boolean;
  cents: number;
  rarity: string | null;
  finish: MiFinish;
  stage: MiStage;
  /** Card context (absent on days saved before the review recorded it). */
  edhrecRank?: number | null;
  printings?: number;
  reserved?: boolean;
  banned?: boolean;
  reprintSoon?: boolean;
  recentReprint?: boolean;
}

export interface ReviewBucket {
  id: string;
  label: string;
  /** Starts a sentence: "<phrase> reached the target 2.1× as often…" */
  phrase: string;
}

export interface ReviewSignal {
  id: string;
  label: string;
  buckets: readonly ReviewBucket[];
  of: (f: ReviewFacts) => string | null;
}

const b = (id: string, label: string, phrase: string): ReviewBucket => ({ id, label, phrase });

export function smoothness(f: Pick<ReviewFacts, "c7" | "vol14">): number | null {
  if (f.c7 == null) return null;
  return f.c7 / Math.max((f.vol14 ?? 0) * Math.sqrt(7), 1);
}

export const REVIEW_SIGNALS: readonly ReviewSignal[] = [
  {
    id: "breadth",
    label: "Other printings rising",
    buckets: [
      b("0", "None", "Cards with no other printings rising"),
      b("1", "1", "Cards with 1 other printing rising"),
      b("2", "2", "Cards with 2 other printings rising"),
      b("3", "3 or more", "Cards with 3 or more other printings rising"),
    ],
    of: (f) => String(Math.min(3, Math.max(0, f.breadth))),
  },
  {
    id: "finishRising",
    label: "Its other finish rising",
    buckets: [b("no", "No", "Cards whose other finish wasn't rising"), b("yes", "Yes", "Cards whose other finish was rising too")],
    of: (f) => (f.finishRising ? "yes" : "no"),
  },
  {
    id: "upDays",
    label: "Days up in the last week",
    buckets: [b("0-2", "0–2 of 7", "Cards up on 2 or fewer of the last 7 days"), b("3-4", "3–4 of 7", "Cards up on 3–4 of the last 7 days"), b("5+", "5–7 of 7", "Cards up on 5 or more of the last 7 days")],
    of: (f) => (f.up7 >= 5 ? "5+" : f.up7 >= 3 ? "3-4" : "0-2"),
  },
  {
    id: "downDays",
    label: "Days down in the last week",
    buckets: [b("0", "None", "Cards with no down days in the week"), b("1-2", "1–2", "Cards with 1–2 down days in the week"), b("3+", "3 or more", "Cards with 3 or more down days in the week")],
    of: (f) => (f.down7 >= 3 ? "3+" : f.down7 >= 1 ? "1-2" : "0"),
  },
  {
    id: "timing",
    label: "When the week's rise came",
    buckets: [
      b("early", "Mostly early in the week", "Cards whose rise came mostly early in the week"),
      b("even", "Spread through the week", "Cards whose rise was spread through the week"),
      b("late", "Mostly the last 3 days", "Cards whose rise came mostly in the last 3 days"),
    ],
    of: (f) => {
      if (f.c7 == null || f.c7 <= 0) return null;
      const r = f.c3 != null && f.c3 > 0 ? f.c3 / f.c7 : 0;
      return r > 0.7 ? "late" : r >= 0.3 ? "even" : "early";
    },
  },
  {
    id: "smoothness",
    label: "How smooth the climb was",
    buckets: [b("choppy", "Choppy", "Cards with a choppy climb"), b("some", "Some noise", "Cards with a somewhat noisy climb"), b("smooth", "Smooth", "Cards with a smooth climb")],
    of: (f) => {
      const s = smoothness(f);
      if (s == null) return null;
      return s > 3 ? "smooth" : s >= 1 ? "some" : "choppy";
    },
  },
  {
    id: "weekRise",
    label: "Rise over the week",
    buckets: [
      b("5-10", "5–10%", "Cards up 5–10% on the week"),
      b("10-20", "10–20%", "Cards up 10–20% on the week"),
      b("20-40", "20–40%", "Cards up 20–40% on the week"),
      b("40-80", "40–80%", "Cards up 40–80% on the week"),
      b("80+", "80% or more", "Cards up 80% or more on the week"),
    ],
    of: (f) => {
      const c = f.c7;
      if (c == null) return null;
      return c >= 80 ? "80+" : c >= 40 ? "40-80" : c >= 20 ? "20-40" : c >= 10 ? "10-20" : "5-10";
    },
  },
  {
    id: "today",
    label: "Move on the day",
    buckets: [b("down", "Down", "Cards down slightly on the day"), b("flat", "Flat (0–2%)", "Cards flat on the day"), b("up", "Up 2–5%", "Cards up 2–5% on the day"), b("jump", "Up 5% or more", "Cards up 5% or more on the day")],
    of: (f) => {
      if (f.c1 == null) return null;
      return f.c1 >= 5 ? "jump" : f.c1 >= 2 ? "up" : f.c1 >= 0 ? "flat" : "down";
    },
  },
  {
    id: "month",
    label: "Last 30 days",
    buckets: [
      b("fell", "Down 25% or more", "Cards that had fallen 25%+ over 30 days"),
      b("down", "Down up to 25%", "Cards down a little over 30 days"),
      b("up", "Up to 25%", "Cards up to 25% over 30 days"),
      b("big", "Up 25% or more", "Cards up 25%+ over 30 days"),
    ],
    of: (f) => {
      if (f.c30 == null) return null;
      return f.c30 <= -25 ? "fell" : f.c30 < 0 ? "down" : f.c30 < 25 ? "up" : "big";
    },
  },
  {
    id: "price",
    label: "Price",
    buckets: [
      b("lt5", "Under $5", "Cards under $5"),
      b("5-10", "$5–10", "Cards priced $5–10"),
      b("10-20", "$10–20", "Cards priced $10–20"),
      b("20-50", "$20–50", "Cards priced $20–50"),
      b("50-100", "$50–100", "Cards priced $50–100"),
      b("100+", "$100 or more", "Cards priced $100 or more"),
    ],
    of: (f) => {
      const c = f.cents;
      return c >= 10_000 ? "100+" : c >= 5_000 ? "50-100" : c >= 2_000 ? "20-50" : c >= 1_000 ? "10-20" : c >= 500 ? "5-10" : "lt5";
    },
  },
  {
    id: "rarity",
    label: "Rarity",
    buckets: [b("common", "Common", "Commons"), b("uncommon", "Uncommon", "Uncommons"), b("rare", "Rare", "Rares"), b("mythic", "Mythic", "Mythic rares"), b("other", "Other", "Special-rarity cards")],
    of: (f) => (f.rarity && ["common", "uncommon", "rare", "mythic"].includes(f.rarity) ? f.rarity : "other"),
  },
  {
    id: "finish",
    label: "Finish",
    buckets: [b("nonfoil", "Nonfoil", "Nonfoils"), b("foil", "Foil", "Foils"), b("etched", "Etched", "Etched foils")],
    of: (f) => f.finish,
  },
  {
    id: "popularity",
    label: "Popularity in Commander (EDHREC)",
    buckets: [
      b("top", "Top 1,000", "Cards in the top 1,000 on EDHREC"),
      b("mid", "1,000–5,000", "Cards ranked 1,000–5,000 on EDHREC"),
      b("low", "5,000–20,000", "Cards ranked 5,000–20,000 on EDHREC"),
      b("none", "Rarely played", "Cards rarely played in Commander"),
    ],
    of: (f) => {
      if (f.edhrecRank === undefined) return null;
      const r = f.edhrecRank;
      return r == null || r > 20_000 ? "none" : r > 5_000 ? "low" : r > 1_000 ? "mid" : "top";
    },
  },
  {
    id: "printings",
    label: "Printings",
    buckets: [
      b("reserved", "Reserved List", "Reserved List cards"),
      b("1", "Only one", "Cards with a single printing"),
      b("2-3", "2–3", "Cards with 2–3 printings"),
      b("4-9", "4–9", "Cards with 4–9 printings"),
      b("10+", "10 or more", "Cards with 10+ printings"),
    ],
    of: (f) => {
      if (f.printings === undefined) return null;
      if (f.reserved) return "reserved";
      const n = f.printings;
      return n >= 10 ? "10+" : n >= 4 ? "4-9" : n >= 2 ? "2-3" : "1";
    },
  },
  {
    id: "commanderBanned",
    label: "Banned in Commander",
    buckets: [b("yes", "Yes", "Cards banned in Commander"), b("no", "No", "Cards legal in Commander")],
    of: (f) => (f.banned === undefined ? null : f.banned ? "yes" : "no"),
  },
  {
    id: "reprint",
    label: "Reprints",
    buckets: [
      b("soon", "New printing announced", "Cards with a new printing announced"),
      b("recent", "Reprinted in the last 60 days", "Cards reprinted in the last 60 days"),
      b("none", "Neither", "Cards with no recent or announced reprint"),
    ],
    of: (f) => (f.reprintSoon === undefined ? null : f.reprintSoon ? "soon" : f.recentReprint ? "recent" : "none"),
  },
  {
    id: "stage",
    label: "Stage",
    buckets: [b("pre_spike", "Before a spike", "Cards still early (before a spike)"), b("in_spike", "During a spike", "Cards already spiking")],
    of: (f) => f.stage,
  },
];

export function signalById(id: string): ReviewSignal | undefined {
  return REVIEW_SIGNALS.find((s) => s.id === id);
}

/** Score bands for "does a higher score mean a better chance?" */
export const SCORE_BANDS = [
  { id: "85+", label: "85 and up", min: 85 },
  { id: "75-85", label: "75–84", min: 75 },
  { id: "65-75", label: "65–74", min: 65 },
  { id: "55-65", label: "55–64", min: 55 },
  { id: "45-55", label: "45–54", min: 45 },
  { id: "lt45", label: "Under 45", min: -Infinity },
] as const;

export function scoreBandOf(score: number): string {
  return (SCORE_BANDS.find((band) => score >= band.min) ?? SCORE_BANDS[SCORE_BANDS.length - 1]).id;
}

/** Why a card looked good on its day, in a few words each (for winners and misses). */
export function reasonsFor(f: Partial<ReviewFacts>): string[] {
  const out: string[] = [];
  if ((f.breadth ?? 0) >= 1) out.push(`${f.breadth} other printing${f.breadth === 1 ? "" : "s"} rising`);
  if (f.finishRising) out.push("other finish rising too");
  if ((f.up7 ?? 0) >= 5) out.push(`up ${f.up7} of the last 7 days`);
  const s = f.c7 != null ? smoothness({ c7: f.c7, vol14: f.vol14 ?? null }) : null;
  if (s != null && s > 3) out.push("smooth climb");
  if (f.c7 != null && f.c3 != null && f.c7 > 0 && f.c3 / f.c7 > 0.7) out.push("speeding up");
  if (f.c7 != null) out.push(`${f.c7 >= 0 ? "+" : "−"}${Math.abs(f.c7).toFixed(0)}% on the week`);
  if ((f.down7 ?? 0) >= 3) out.push(`${f.down7} down days`);
  if (f.c30 != null && f.c30 <= -25) out.push("had fallen 25%+ over the month");
  return out.slice(0, 4);
}

/* ------------------------------------------------------------------ *
 * Statistics
 * ------------------------------------------------------------------ */

/** 95% Wilson interval for hits out of n. */
export function wilson(hits: number, n: number): { low: number; high: number } {
  if (n <= 0) return { low: 0, high: 1 };
  const z = 1.96;
  const p = hits / n;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { low: Math.max(0, (centre - margin) / denom), high: Math.min(1, (centre + margin) / denom) };
}

export type Evidence = "strong" | "some" | "early";

/** How sure the review is that a group of cards differs from the average. */
export function evidenceOf(hits: number, n: number, baseRate: number): Evidence {
  if (n <= 0 || baseRate <= 0) return "early";
  const { low, high } = wilson(hits, n);
  const lift = hits / n / baseRate;
  if (n >= 100 && (low > baseRate || high < baseRate) && (hits >= 5 || high < baseRate)) return "strong";
  if (n >= 40 && (lift >= 1.25 || lift <= 0.8)) return "some";
  return "early";
}

export const EVIDENCE_LABELS: Record<Evidence, string> = {
  strong: "Strong evidence",
  some: "Some evidence",
  early: "Too early to tell",
};

/* ------------------------------------------------------------------ *
 * The daily review report (market-intel/review/reports/<date>.json.gz)
 * ------------------------------------------------------------------ */

export interface ReviewGroupRow {
  id: "all" | "rising" | "momentum" | "model";
  label: string;
  n: number;
  hits: number;
  avgBestPct: number | null;
}

export interface ReviewSignalRow {
  signal: string;
  signalLabel: string;
  bucket: string;
  bucketLabel: string;
  n: number;
  hits: number;
  /** Hit rate, 0–1. */
  rate: number;
  /** rate ÷ the average rising card's rate. */
  lift: number;
  evidence: Evidence;
  sentence: string;
}

export type VariantStatus = "testing" | "worse" | "same" | "better_unproven" | "proven";

export interface ReviewVariantRow {
  id: string;
  label: string;
  description: string;
  picks: number;
  hits: number;
  rate: number | null;
  /** Percentage points ahead of (+) or behind (−) the current model. */
  diffPts: number | null;
  pValue: number | null;
  olderBetter: boolean | null;
  newerBetter: boolean | null;
  status: VariantStatus;
}

export interface ReviewSuggestion {
  variant: string;
  label: string;
  description: string;
  horizon: ReviewHorizon;
  days: number;
  picks: number;
  hits: number;
  currentPicks: number;
  currentHits: number;
  pValue: number;
  tuning: ModelTuning;
  /** What starting it would change, in words (absent on reviews written before this was recorded). */
  changes?: string[];
}

export interface ReviewWinner {
  id: number;
  scryfallId: string;
  finish: MiFinish;
  cardName: string;
  setCode: string;
  collectorNumber: string;
  priceDate: string;
  entryCents: number;
  bestPct: number | null;
  outcome: MiOutcome;
  score: number | null;
  reasons: string[];
}

export interface ReviewMiss {
  scryfallId: string;
  finish: MiFinish;
  cardName: string;
  setCode: string;
  collectorNumber: string;
  date: string;
  horizon: ReviewHorizon;
  entryCents: number;
  bestPct: number;
  score: number | null;
  /** Where it ranked that day among the scored cards (1 = top). */
  rank: number;
  reasons: string[];
}

/** A change to the model's weights (the review's change history). */
export interface ReviewChange {
  /** Price day it was made on (it takes effect from the next run). */
  date: string;
  /** adopted: a proven setting; reverted: back to the weights before the last change; reset: back to the original (owner). */
  kind: "adopted" | "reverted" | "reset";
  /** True when the model changed itself (self-tuning). */
  auto: boolean;
  variant: string;
  /** What the model uses after the change. */
  label: string;
  fromKey: string;
  toKey: string;
  /** The evidence: window, and hit rates of the new setting and the one it replaced (0–1). */
  horizon: number | null;
  rate: number | null;
  currentRate: number | null;
  /** Exactly what changed, in words ("Other printings rising: 33 → 47 points"). */
  details?: string[];
}

/** Self-tuning won't make a change it (or the owner) undid within this many days. */
export const UNDO_BLOCK_DAYS = 60;
/** Going back to the previous weights needs less proof than a new setting: it was the model before. */
export const REVERT_MIN_GAIN_PTS = 2;
export const REVERT_MAX_P = 0.05;

export interface ReviewLearned {
  tuning: ModelTuning;
  horizon: ReviewHorizon;
  /** Graded cards it was fitted to. */
  examples: number;
  hits: number;
  /** True when popularity, printings, Commander status and reprints were part of the fit. */
  usedContext: boolean;
  /** What it does differently from the original model, in words. */
  lines: string[];
}

export interface ReviewReport {
  v: 1;
  /** The price day this review was made on. */
  date: string;
  generatedAt: string;
  targetPct: number;
  perDay: number;
  /** The horizon the comparisons below use (the longest with enough finished days), or null: not enough yet. */
  horizon: ReviewHorizon | null;
  /** Finished days counted at that horizon (since the model was last changed). */
  days: number;
  /** Cards counted at that horizon. */
  cards: number;
  coverage: { horizon: ReviewHorizon; days: number; cards: number; first: string | null; last: string | null }[];
  /** When results for each horizon start (plain sentences, only while some are still to come). */
  upcoming: string[];
  groups: ReviewGroupRow[];
  signals: ReviewSignalRow[];
  calibration: { band: string; label: string; n: number; hits: number; rate: number | null }[];
  variants: ReviewVariantRow[];
  suggestion: ReviewSuggestion | null;
  current: {
    label: string;
    variant: string | null;
    adoptedAt: string | null;
    comparingSince: string | null;
    /** The score picks need (absent on reviews written before thresholds could change: 55). */
    threshold?: number;
    /** True when the model chose these weights itself. */
    auto?: boolean;
  };
  winners: ReviewWinner[];
  misses: ReviewMiss[];
  /** The current model's top picks' hit rate by week of the day they were scored. */
  trend: { weekOf: string; picks: number; hits: number }[];
  /** The few headline sentences. */
  lessons: string[];
  /** Self-tuning: on/off, the last change and the earliest the next can happen. */
  selfTuning?: { on: boolean; lastChange: string | null; nextPossible: string | null };
  /** The learned setting's current weights (null until it has enough graded cards). */
  learned?: ReviewLearned | null;
  /** How far the learning step is from having enough graded cards. */
  learning?: { horizon: number; examples: number; hits: number; needExamples: number; needHits: number };
  /** Model changes, newest first. */
  changes?: ReviewChange[];
  /** Set when the model changed itself on this review's run. */
  autoChange?: ReviewChange | null;
}

export const VARIANT_STATUS_LABELS: Record<VariantStatus, string> = {
  testing: "Testing",
  worse: "Worse",
  same: "No clear difference",
  better_unproven: "Better so far, not proven",
  proven: "Proven better",
};

export function pctText(rate: number | null | undefined, digits = 1): string {
  return rate == null || !Number.isFinite(rate) ? "—" : `${(rate * 100).toFixed(digits)}%`;
}
