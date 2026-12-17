import { createHash } from "node:crypto";
import { priceStringToCents } from "../../src/admin/services/scryfall.js";
import type { Prices } from "./priceWatchCompare.js";
import { KINDS, type PriceHistory } from "./marketIntelHistory.js";
import {
  DEFAULT_SCORE_THRESHOLD,
  DEFAULT_SCORE_WEIGHTS,
  MI_FINISHES,
  MI_WINDOW_DAYS,
  addDaysIso,
  isDefaultTuning,
  normalizeTuning,
  type AdoptedTuning,
  type MiCardTrend,
  type MiFinish,
  type MiSetTrend,
  type MiSettings,
  type MiSpike,
  type MiStage,
  type MiWatchItem,
  type ScoreWeights,
} from "../../src/admin/utils/marketIntel.js";

// The prediction rules (pure: no network or database).
//
// MODEL (heuristic-v1). A transparent score, 0–100, for each printing + finish
// worth at least the minimum price, from its last 35 days of prices (the
// weights below are the originals; the owner can adopt different ones from a
// Daily Review suggestion, which makes a new model version):
//   persistence   25  how many of the last 7 days it rose
//   breadth       20  other printings of the same card rising too (demand, not
//                     one seller's listing)
//   finish        10  the printing's other finish rising too
//   acceleration  15  most of the week's rise came in the last 3 days
//   steadiness    15  the week's rise is large next to its day-to-day noise
//   early         15  up 5–40% on the week (still early); fades above 40%
//   minus 10 for 3+ down days in the week, minus 5 for a 30-day fall over 25%.
// A card must be up at least 5% on the week and not falling today to be
// scored. It's a prediction at 55+, and on the watchlist at 35+. The day's
// top scores become predictions (at most 2 printings of one card, none
// repeated within 14 days). Stage: "in_spike" when already up 40%+ on the
// week or 25%+ in 3 days, else "pre_spike".
//
// MOMENTUM (momentum-v1). The same day's biggest 7-day risers among the same
// eligible cards, up to the same daily number as the model (none repeated
// within 14 days, at most 2 printings of a card): the simple rule the model
// has to beat.
//
// CONTROL (control-v1). For each model pick, one random eligible card with the
// same finish, rarity and price band (doubling bands: $2–4, $4–8, …), not
// picked by anything today. Seeded by the day and the pick, so it's
// reproducible. This is what chance alone does.
//
// Eligible for all three: priced today at least the minimum, a price ~7 days
// back, not a token or oversized card, and no single-day jump over 300%
// without another printing confirming it (a bad listing, not a spike).

export const MODEL_CODE = "heuristic-v1";
export const MOMENTUM_CODE = "momentum-v1";
export const CONTROL_CODE = "control-v1";

export const FINISH_OF_KIND: readonly MiFinish[] = MI_FINISHES;
export const KIND_OF_FINISH: Record<MiFinish, number> = { nonfoil: 0, foil: 1, etched: 2 };

/* ------------------------------------------------------------------ *
 * Reading Scryfall's bulk file
 * ------------------------------------------------------------------ */

export interface PrintingMeta {
  id: string;
  oracleId: string | null;
  name: string;
  setCode: string;
  setName: string | null;
  collectorNumber: string;
  rarity: string | null;
  tcgplayerId: number | null;
  tcgplayerEtchedId: number | null;
  /** False for tokens, emblems and oversized cards: tracked, never predicted. */
  predictable: boolean;
  /** Release date (YYYY-MM-DD). */
  released?: string | null;
  /** Banned in Commander. */
  commanderBanned?: boolean;
  /** On the Reserved List (never reprinted). */
  reserved?: boolean;
  /** EDHREC popularity rank (1 = in the most Commander decks). */
  edhrecRank?: number | null;
}

interface BulkCard {
  object?: string;
  id?: string;
  oracle_id?: string;
  name?: string;
  set?: string;
  set_name?: string;
  collector_number?: string;
  rarity?: string;
  layout?: string;
  digital?: boolean;
  oversized?: boolean;
  games?: string[];
  tcgplayer_id?: number;
  tcgplayer_etched_id?: number;
  card_faces?: { oracle_id?: string }[];
  prices?: { usd?: string | null; usd_foil?: string | null; usd_etched?: string | null };
  released_at?: string;
  legalities?: { commander?: string };
  reserved?: boolean;
  edhrec_rank?: number;
}

const UNPREDICTABLE_LAYOUTS = new Set(["token", "double_faced_token", "emblem", "art_series"]);

const clip = (v: string | undefined | null, max: number): string | null => (v ? v.slice(0, max) : null);
const posInt = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * One line of the bulk file → a paper printing's details and USD prices
 * (null prices: not priced yet, e.g. a card from an upcoming set), or null
 * when it isn't a paper card.
 */
export function parseBulkLine(line: string): { meta: PrintingMeta; prices: Prices | null } | null {
  let text = line.trim();
  if (text === "" || text === "[" || text === "]") return null;
  if (text.endsWith(",")) text = text.slice(0, -1);
  let card: BulkCard;
  try {
    card = JSON.parse(text) as BulkCard;
  } catch {
    return null;
  }
  if (!card || typeof card !== "object" || (card.object && card.object !== "card")) return null;
  if (!card.id || !card.name || !card.set || !card.collector_number) return null;
  if (card.digital) return null;
  if (Array.isArray(card.games) && !card.games.includes("paper")) return null;
  if (card.layout === "art_series") return null;
  const prices: Prices = [
    priceStringToCents(card.prices?.usd),
    priceStringToCents(card.prices?.usd_foil),
    priceStringToCents(card.prices?.usd_etched),
  ];
  const priced = !prices.every((p) => p == null || p <= 0);
  return {
    meta: {
      id: card.id.toLowerCase(),
      oracleId: card.oracle_id ?? card.card_faces?.[0]?.oracle_id ?? null,
      name: card.name.slice(0, 300),
      setCode: card.set.toUpperCase().slice(0, 20),
      setName: clip(card.set_name, 200),
      collectorNumber: card.collector_number.slice(0, 20),
      rarity: clip(card.rarity, 20),
      tcgplayerId: posInt(card.tcgplayer_id),
      tcgplayerEtchedId: posInt(card.tcgplayer_etched_id),
      predictable: !UNPREDICTABLE_LAYOUTS.has(card.layout ?? "") && !card.oversized,
      released: typeof card.released_at === "string" && ISO_DATE.test(card.released_at) ? card.released_at : null,
      commanderBanned: card.legalities?.commander === "banned",
      reserved: card.reserved === true,
      edhrecRank: posInt(card.edhrec_rank),
    },
    prices: priced ? (prices.map((p) => (p != null && p > 0 ? p : null)) as Prices) : null,
  };
}

/** One line of the bulk file → the printing's details and USD prices, or null (same rules as the price alerts). */
export function parseMarketLine(line: string): { meta: PrintingMeta; prices: Prices } | null {
  const parsed = parseBulkLine(line);
  return parsed && parsed.prices ? { meta: parsed.meta, prices: parsed.prices } : null;
}

/* ------------------------------------------------------------------ *
 * Card context: printings and reprints, per card (oracle)
 * ------------------------------------------------------------------ */

/** Every paper printing's release date, per card (priced or not, so announced reprints count). */
export type OracleReleases = Map<string, string[]>;

export function addRelease(map: OracleReleases, meta: PrintingMeta): void {
  if (!meta.oracleId || !meta.released || !meta.predictable) return;
  const list = map.get(meta.oracleId);
  if (list) list.push(meta.released);
  else map.set(meta.oracleId, [meta.released]);
}

/** What the model knows about a card besides its price, on a day. */
export interface CardContext {
  edhrecRank: number | null;
  /** Paper printings released by that day. */
  printings: number;
  reserved: boolean;
  banned: boolean;
  /** A new printing comes out within 90 days after the day (announced). */
  reprintSoon: boolean;
  /** A new printing came out within the 60 days before the day. */
  recentReprint: boolean;
}

export function contextFor(m: PrintingMeta, releases: OracleReleases | undefined, day: string): CardContext {
  const dates = m.oracleId ? releases?.get(m.oracleId) : undefined;
  let printings = 0;
  let soon = false;
  let recent = false;
  if (dates) {
    const soonBy = addDaysIso(day, 90);
    const recentFrom = addDaysIso(day, -60);
    for (const r of dates) {
      if (r <= day) {
        printings++;
        if (r > recentFrom) recent = true;
      } else if (r <= soonBy) {
        soon = true;
      }
    }
  }
  return {
    edhrecRank: m.edhrecRank ?? null,
    printings: Math.max(1, printings),
    reserved: m.reserved === true,
    banned: m.commanderBanned === true,
    reprintSoon: soon,
    recentReprint: recent && printings > 1,
  };
}

/* ------------------------------------------------------------------ *
 * Parameters (one model version per distinct set)
 * ------------------------------------------------------------------ */

export interface ModelParams {
  minPriceCents: number;
  targetPct: number;
  perDay: number;
  windowDays: number;
  minRisePct: number;
  spikeWeekPct: number;
  spikeThreeDayPct: number;
  scoreThreshold: number;
  watchThreshold: number;
  cooldownDays: number;
  /** A one-day rise above this is never trusted on its own (unless the whole card is surging). */
  maxJumpPct: number;
  /** A one-day rise of this much on a card that rarely sells is unconfirmed… */
  spikeJumpPct: number;
  /** …"rarely sells": its price changed on at most this many days in the last 14 (each change is a sale or more). */
  thinMaxMoves: number;
  /** Not when another printing of the card rose this much in the week too: a card-wide move (e.g. an unban) is real. */
  cardWideRisePct: number;
  perCard: number;
  /** Only when the owner adopted different weights (absent: the originals, so the version is unchanged). */
  weights?: ScoreWeights;
  /** Only when adopted and on: never pick a card already spiking. */
  skipInSpike?: boolean;
}

export function modelParamsFrom(
  s: Pick<MiSettings, "minPriceCents" | "targetRisePct" | "predictionsPerDay"> & { modelTuning?: AdoptedTuning | null },
): ModelParams {
  const adopted = s.modelTuning && !isDefaultTuning(s.modelTuning.tuning) ? normalizeTuning(s.modelTuning.tuning) : null;
  return {
    minPriceCents: s.minPriceCents,
    targetPct: s.targetRisePct,
    perDay: s.predictionsPerDay,
    windowDays: MI_WINDOW_DAYS,
    minRisePct: 5,
    spikeWeekPct: 40,
    spikeThreeDayPct: 25,
    scoreThreshold: adopted?.threshold ?? DEFAULT_SCORE_THRESHOLD,
    watchThreshold: Math.max(0, (adopted?.threshold ?? DEFAULT_SCORE_THRESHOLD) - 20),
    cooldownDays: 14,
    maxJumpPct: 300,
    spikeJumpPct: 50,
    thinMaxMoves: 4,
    cardWideRisePct: 50,
    perCard: 2,
    ...(adopted ? { weights: adopted.weights } : {}),
    ...(adopted?.skipInSpike ? { skipInSpike: true } : {}),
  };
}

/** The parameters each strategy's version is recorded with. */
export function versionParams(p: ModelParams) {
  const common = {
    minPriceCents: p.minPriceCents,
    targetPct: p.targetPct,
    windowDays: p.windowDays,
    maxJumpPct: p.maxJumpPct,
    spikeJumpPct: p.spikeJumpPct,
    thinMaxMoves: p.thinMaxMoves,
    cardWideRisePct: p.cardWideRisePct,
    minHistoryDays: 7,
  };
  return {
    model: { ...p },
    momentum: { ...common, perDay: p.perDay, cooldownDays: p.cooldownDays, perCard: p.perCard },
    control: { ...common, perPick: 1, match: ["finish", "rarity", "price band (x2)"], seed: "price day + pick" },
  };
}

/* ------------------------------------------------------------------ *
 * Features
 * ------------------------------------------------------------------ */

export interface Features {
  c1: number | null;
  c3: number | null;
  c7: number | null;
  c14: number | null;
  c30: number | null;
  /** Rises and falls (over 0.5%) between priced days in the last 7. */
  up7: number;
  down7: number;
  /** Biggest single-step rise in the last 7 days, %. */
  jump7: number;
  /** The price just before that rise (null: no rise). */
  jumpFromCents: number | null;
  /** Days the price changed (over 0.5%) in the last 14: few means the card rarely sells. */
  moves14: number;
  /** Standard deviation of daily % moves over the last 14 days. */
  vol14: number | null;
  /** Days with a price in the history. */
  days: number;
}

export interface DayLookup {
  today: number;
  back: Record<1 | 3 | 7 | 14 | 30, number>;
  /** First day index within 7 and 14 days of today. */
  from7: number;
  from14: number;
}

/** Index of "n days ago" in the history (the nearest earlier day within 2 more days when that one's missing). */
export function dayLookup(dates: string[], today: string): DayLookup | null {
  const t = dates.indexOf(today);
  if (t < 0) return null;
  const at = new Map(dates.map((d, i) => [d, i]));
  const find = (n: number) => {
    for (let extra = 0; extra <= 2; extra++) {
      const i = at.get(addDaysIso(today, -(n + extra)));
      if (i != null && i < t) return i;
    }
    return -1;
  };
  const firstFrom = (n: number) => {
    const floor = addDaysIso(today, -n);
    const i = dates.findIndex((d) => d >= floor);
    return i < 0 ? t : i;
  };
  return { today: t, back: { 1: find(1), 3: find(3), 7: find(7), 14: find(14), 30: find(30) }, from7: firstFrom(7), from14: firstFrom(14) };
}

const pct = (now: number, then: number | null) => (then != null && then > 0 ? Math.round(((now - then) / then) * 10000) / 100 : null);

export function seriesFeatures(h: PriceHistory, row: number, kind: number, look: DayLookup): Features | null {
  const d = h.dates.length;
  const base = (row * KINDS + kind) * d;
  const now = h.data[base + look.today];
  if (!(now > 0)) return null;
  const at = (i: number) => (i >= 0 && h.data[base + i] > 0 ? h.data[base + i] : null);
  let up7 = 0;
  let down7 = 0;
  let jump7 = 0;
  let jumpFromCents: number | null = null;
  let prev: number | null = null;
  for (let i = look.from7; i <= look.today; i++) {
    const v = h.data[base + i];
    if (!(v > 0)) continue;
    if (prev != null) {
      const step = (v - prev) / prev;
      if (step > 0.005) up7++;
      else if (step < -0.005) down7++;
      if (step * 100 > jump7) {
        jump7 = step * 100;
        jumpFromCents = prev;
      }
    }
    prev = v;
  }
  const logs: number[] = [];
  let moves14 = 0;
  prev = null;
  for (let i = look.from14; i <= look.today; i++) {
    const v = h.data[base + i];
    if (!(v > 0)) continue;
    if (prev != null) {
      logs.push(Math.log(v / prev) * 100);
      if (Math.abs(v - prev) > prev * 0.005) moves14++;
    }
    prev = v;
  }
  let vol14: number | null = null;
  if (logs.length >= 3) {
    const mean = logs.reduce((a, b) => a + b, 0) / logs.length;
    vol14 = Math.round(Math.sqrt(logs.reduce((a, b) => a + (b - mean) ** 2, 0) / (logs.length - 1)) * 100) / 100;
  }
  let days = 0;
  for (let i = 0; i < d; i++) if (h.data[base + i] > 0) days++;
  return {
    c1: pct(now, at(look.back[1])),
    c3: pct(now, at(look.back[3])),
    c7: pct(now, at(look.back[7])),
    c14: pct(now, at(look.back[14])),
    c30: pct(now, at(look.back[30])),
    up7,
    down7,
    jump7: Math.round(jump7 * 100) / 100,
    jumpFromCents,
    moves14,
    vol14,
    days,
  };
}

/**
 * Whether today's price rests on a jump we can't trust yet — an "unconfirmed
 * spike" — and why:
 *
 *   thin:    a one-day rise of 50%+ on a card whose price changed on 4 or
 *            fewer of the last 14 days. On a card that rarely sells, one sale
 *            at a high asking price resets TCGplayer's market price, and with
 *            no more sales it just sits there, so a price "holding" proves
 *            nothing. It's confirmed once the card keeps trading (more price
 *            changes) — or the jump drops out of the week.
 *   extreme: a one-day rise of more than 300%, on any card.
 *
 * Neither applies when another printing of the same card rose 50%+ this week
 * too: a card-wide move (an unban, a new combo) is real news, not one sale.
 */
export function spikeReason(f: Features, otherPrintingsSurging: number, p: Pick<ModelParams, "maxJumpPct" | "spikeJumpPct" | "thinMaxMoves">): MiSpike["reason"] | null {
  if (otherPrintingsSurging > 0) return null;
  if (f.jump7 > p.maxJumpPct) return "extreme";
  if (f.jump7 >= p.spikeJumpPct && f.moves14 <= p.thinMaxMoves) return "thin";
  return null;
}

/* ------------------------------------------------------------------ *
 * Scoring
 * ------------------------------------------------------------------ */

export interface ScoreParts {
  persistence: number;
  breadth: number;
  finish: number;
  acceleration: number;
  steadiness: number;
  early: number;
  /** The context signals (only when a tuning weights them). */
  demand?: number;
  scarcity?: number;
  banned?: number;
  penalty: number;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const r1 = (v: number) => Math.round(v * 10) / 10;

export function stageOf(f: Pick<Features, "c3" | "c7">, p: Pick<ModelParams, "spikeWeekPct" | "spikeThreeDayPct">): MiStage {
  return (f.c7 ?? 0) >= p.spikeWeekPct || (f.c3 ?? 0) >= p.spikeThreeDayPct ? "in_spike" : "pre_spike";
}

/** Each signal's strength, 0–1, before weighting (what a tuning's weights multiply, and what the review learns from). */
export interface SignalValues {
  persistence: number;
  breadth: number;
  finish: number;
  acceleration: number;
  steadiness: number;
  early: number;
  demand: number;
  scarcity: number;
  banned: number;
  manyDownDays: number;
  longFall: number;
  reprintSoon: number;
  recentReprint: number;
}

/** `card` null: not known (days saved before the model recorded it): the context signals count 0. */
export function signalValues(f: Features, ctx: { otherPrintingsRising: number; otherFinishRising: boolean }, card: CardContext | null = null): SignalValues {
  const c7 = f.c7 ?? 0;
  const ratio = f.c3 != null && f.c3 > 0 && c7 > 0 ? f.c3 / c7 : 0;
  const noise = Math.max((f.vol14 ?? 0) * Math.sqrt(7), 1);
  return {
    persistence: clamp01(f.up7 / 6),
    breadth: clamp01(ctx.otherPrintingsRising / 3),
    finish: ctx.otherFinishRising ? 1 : 0,
    acceleration: clamp01((ratio - 0.3) / 0.4),
    steadiness: clamp01(c7 / noise / 3),
    early: c7 <= 40 ? 1 : clamp01(1 - (c7 - 40) / 110),
    // Rank 1 → 1, rank ~30,000 → 0.
    demand: card?.edhrecRank ? clamp01(1 - Math.log10(card.edhrecRank) / 4.5) : 0,
    scarcity: !card ? 0 : card.reserved ? 1 : 1 / Math.max(1, card.printings),
    banned: card?.banned ? 1 : 0,
    manyDownDays: f.down7 >= 3 ? 1 : 0,
    longFall: f.c30 != null && f.c30 < -25 ? 1 : 0,
    reprintSoon: card?.reprintSoon ? 1 : 0,
    recentReprint: card?.recentReprint ? 1 : 0,
  };
}

/**
 * The model's score, or null when the card isn't rising (under minRisePct on
 * the week, or falling today). `otherPrintingsRising`: other printings of
 * the same card up 5%+ on the week; `otherFinishRising`: this printing's other
 * finish is. With heuristic-v1's weights the context signals weigh nothing.
 */
export function scoreFeatures(
  f: Features,
  ctx: { otherPrintingsRising: number; otherFinishRising: boolean },
  p: Pick<ModelParams, "minRisePct" | "weights">,
  card: CardContext | null = null,
): { score: number; parts: ScoreParts } | null {
  if (f.c7 == null || f.c7 < p.minRisePct) return null;
  if (f.c1 != null && f.c1 < -2) return null;
  const w = { ...DEFAULT_SCORE_WEIGHTS, ...p.weights };
  const v = signalValues(f, ctx, card);
  const persistence = w.persistence * v.persistence;
  const breadth = w.breadth * v.breadth;
  const finish = w.finish * v.finish;
  const acceleration = w.acceleration * v.acceleration;
  const steadiness = w.steadiness * v.steadiness;
  const early = w.early * v.early;
  const demand = w.demand * v.demand;
  const scarcity = w.scarcity * v.scarcity;
  const banned = w.banned * v.banned;
  const penalty = w.manyDownDays * v.manyDownDays + w.longFall * v.longFall + w.reprintSoon * v.reprintSoon + w.recentReprint * v.recentReprint;
  const parts: ScoreParts = {
    persistence: r1(persistence),
    breadth: r1(breadth),
    finish: r1(finish),
    acceleration: r1(acceleration),
    steadiness: r1(steadiness),
    early: r1(early),
    ...(w.demand > 0 ? { demand: r1(demand) } : {}),
    ...(w.scarcity > 0 ? { scarcity: r1(scarcity) } : {}),
    ...(w.banned > 0 ? { banned: r1(banned) } : {}),
    penalty: r1(penalty),
  };
  const score = Math.max(0, Math.min(100, persistence + breadth + finish + acceleration + steadiness + early + demand + scarcity + banned - penalty));
  return { score: Math.round(score * 100) / 100, parts };
}

/* ------------------------------------------------------------------ *
 * The day's market
 * ------------------------------------------------------------------ */

export interface Candidate {
  key: string;
  row: number;
  kind: number;
  finish: MiFinish;
  meta: PrintingMeta;
  cents: number;
  f: Features;
  /** Meets every rule for the strategies (min price, history, not suspect, predictable). */
  eligible: boolean;
  /** Today's price rests on an unconfirmed spike (see spikeReason): never picked or shown as a trend. */
  suspect: boolean;
  spike: MiSpike | null;
  score: number | null;
  parts: ScoreParts | null;
  stage: MiStage;
  otherPrintingsRising: number;
  otherFinishRising: boolean;
  /** Printings, reprints, Commander status, popularity. */
  card: CardContext;
}

/** Cards priced at least this much get full features (for trends as well as picks). */
export const TREND_MIN_CENTS = 100;
/** Breadth counts printings of the card worth at least this much. */
const BREADTH_MIN_CENTS = 50;
const BREADTH_RISE_PCT = 5;
export const TREND_RISE_PCT = 10;

export function cardKey(id: string, finish: MiFinish): string {
  return `${id}|${finish}`;
}

/** Scores every printing + finish priced today. */
export function analyzeMarket(h: PriceHistory, meta: Map<string, PrintingMeta>, today: string, p: ModelParams, releases?: OracleReleases): Candidate[] {
  const look = dayLookup(h.dates, today);
  if (!look) return [];
  const d = h.dates.length;
  const week = look.back[7];

  // Pass 1: which printings are rising (any finish), per card, for breadth;
  // and which are surging (a card-wide move, for the spike rule).
  const risingRows = new Map<string, Set<number>>();
  const surgingRows = new Map<string, Set<number>>();
  const risingKinds = new Uint8Array(h.ids.length);
  if (week >= 0) {
    for (let row = 0; row < h.ids.length; row++) {
      for (let k = 0; k < KINDS; k++) {
        const base = (row * KINDS + k) * d;
        const now = h.data[base + look.today];
        const then = h.data[base + week];
        if (now >= BREADTH_MIN_CENTS && then > 0 && (now - then) * 100 >= then * BREADTH_RISE_PCT) {
          risingKinds[row] |= 1 << k;
          const oracle = meta.get(h.ids[row])?.oracleId;
          if (oracle) {
            const set = risingRows.get(oracle) ?? new Set<number>();
            set.add(row);
            risingRows.set(oracle, set);
            if ((now - then) * 100 >= then * p.cardWideRisePct) {
              const surging = surgingRows.get(oracle) ?? new Set<number>();
              surging.add(row);
              surgingRows.set(oracle, surging);
            }
          }
        }
      }
    }
  }

  // Pass 2: features and scores.
  const out: Candidate[] = [];
  const minCents = Math.min(p.minPriceCents, TREND_MIN_CENTS);
  for (let row = 0; row < h.ids.length; row++) {
    const m = meta.get(h.ids[row]);
    if (!m) continue;
    for (let k = 0; k < KINDS; k++) {
      const cents = h.data[(row * KINDS + k) * d + look.today];
      if (!(cents >= minCents)) continue;
      const f = seriesFeatures(h, row, k, look);
      if (!f) continue;
      const rising = m.oracleId ? risingRows.get(m.oracleId) : undefined;
      const otherPrintingsRising = rising ? rising.size - (rising.has(row) ? 1 : 0) : 0;
      const otherFinishRising = (risingKinds[row] & ~(1 << k)) !== 0;
      const surging = m.oracleId ? surgingRows.get(m.oracleId) : undefined;
      const otherPrintingsSurging = surging ? surging.size - (surging.has(row) ? 1 : 0) : 0;
      const reason = spikeReason(f, otherPrintingsSurging, p);
      const suspect = reason != null;
      const spike: MiSpike | null =
        reason && f.jumpFromCents != null ? { reason, fromCents: f.jumpFromCents, cents, jumpPct: f.jump7, moves14: f.moves14 } : null;
      const eligible = m.predictable && !suspect && cents >= p.minPriceCents && f.c7 != null;
      const card = contextFor(m, releases, today);
      const scored = eligible ? scoreFeatures(f, { otherPrintingsRising, otherFinishRising }, p, card) : null;
      out.push({
        key: cardKey(m.id, FINISH_OF_KIND[k]),
        row,
        kind: k,
        finish: FINISH_OF_KIND[k],
        meta: m,
        cents,
        f,
        eligible,
        suspect,
        spike,
        score: scored?.score ?? null,
        parts: scored?.parts ?? null,
        stage: stageOf(f, p),
        otherPrintingsRising,
        otherFinishRising,
        card,
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Picking
 * ------------------------------------------------------------------ */

/** `${strategy}|${scryfallId}|${finish}` for anything predicted within the cooldown. */
export type Cooldown = Set<string>;

export function cooldownKey(strategy: string, id: string, finish: string): string {
  return `${strategy}|${id.toLowerCase()}|${finish}`;
}

const byScore = (a: Candidate, b: Candidate) =>
  (b.score ?? 0) - (a.score ?? 0) || b.cents - a.cents || a.key.localeCompare(b.key);

export function selectModel(
  cands: Candidate[],
  p: ModelParams,
  cooldown: Cooldown,
): { picks: Candidate[]; watch: (Candidate & { reason: MiWatchItem["reason"] })[] } {
  const scored = cands.filter((c) => c.eligible && c.score != null && c.score >= p.watchThreshold).sort(byScore);
  const picks: Candidate[] = [];
  const perCard = new Map<string, number>();
  const watch: (Candidate & { reason: MiWatchItem["reason"] })[] = [];
  for (const c of scored) {
    const card = c.meta.oracleId ?? c.meta.id;
    let reason: MiWatchItem["reason"] | null = null;
    if ((c.score ?? 0) < p.scoreThreshold) reason = "below_threshold";
    else if (p.skipInSpike && c.stage === "in_spike") reason = "already_spiking";
    else if (cooldown.has(cooldownKey("model", c.meta.id, c.finish))) reason = "cooldown";
    else if ((perCard.get(card) ?? 0) >= p.perCard) reason = "diversity";
    else if (picks.length >= p.perDay) reason = "daily_cap";
    if (reason) {
      watch.push({ ...c, reason });
      continue;
    }
    picks.push(c);
    perCard.set(card, (perCard.get(card) ?? 0) + 1);
  }
  return { picks, watch };
}

export function selectMomentum(cands: Candidate[], p: ModelParams, cooldown: Cooldown, count: number): Candidate[] {
  const pool = cands
    .filter((c) => c.eligible && (c.f.c7 ?? 0) > 0 && !cooldown.has(cooldownKey("momentum", c.meta.id, c.finish)))
    .sort((a, b) => (b.f.c7 ?? 0) - (a.f.c7 ?? 0) || b.cents - a.cents || a.key.localeCompare(b.key));
  const picks: Candidate[] = [];
  const perCard = new Map<string, number>();
  for (const c of pool) {
    if (picks.length >= count) break;
    const card = c.meta.oracleId ?? c.meta.id;
    if ((perCard.get(card) ?? 0) >= p.perCard) continue;
    picks.push(c);
    perCard.set(card, (perCard.get(card) ?? 0) + 1);
  }
  return picks;
}

/** Doubling price bands: $2–4 → 1, $4–8 → 2, … ($1–2 → 0). */
export function priceBand(cents: number): number {
  return Math.max(0, Math.floor(Math.log2(Math.max(cents, 100) / 100)));
}

function seededRandom(seed: string): () => number {
  let a = createHash("sha256").update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One random matched card per model pick: same finish, rarity and price band;
 * then the same finish and band; then the same finish and a neighbouring
 * band. Never a card picked by anything else today, or a control within the
 * cooldown.
 */
export function selectControls(
  modelPicks: Candidate[],
  cands: Candidate[],
  cooldown: Cooldown,
  takenToday: Set<string>,
  priceDate: string,
): { control: Candidate; match: Candidate }[] {
  const pools = new Map<string, Candidate[]>();
  const add = (key: string, c: Candidate) => {
    const list = pools.get(key) ?? [];
    list.push(c);
    pools.set(key, list);
  };
  for (const c of cands) {
    if (!c.eligible || takenToday.has(c.key) || cooldown.has(cooldownKey("control", c.meta.id, c.finish))) continue;
    const band = priceBand(c.cents);
    add(`${c.kind}|${c.meta.rarity ?? "?"}|${band}`, c);
    add(`${c.kind}|*|${band}`, c);
  }
  for (const list of pools.values()) list.sort((a, b) => a.key.localeCompare(b.key));

  const used = new Set<string>();
  const out: { control: Candidate; match: Candidate }[] = [];
  for (const pick of modelPicks) {
    const band = priceBand(pick.cents);
    const rand = seededRandom(`${priceDate}|${pick.key}`);
    const tries = [
      `${pick.kind}|${pick.meta.rarity ?? "?"}|${band}`,
      `${pick.kind}|*|${band}`,
      `${pick.kind}|*|${band - 1}`,
      `${pick.kind}|*|${band + 1}`,
    ];
    for (const key of tries) {
      const list = pools.get(key);
      if (!list || list.length === 0) continue;
      const start = Math.floor(rand() * list.length);
      let chosen: Candidate | null = null;
      for (let i = 0; i < list.length; i++) {
        const c = list[(start + i) % list.length];
        if (!used.has(c.key)) {
          chosen = c;
          break;
        }
      }
      if (chosen) {
        used.add(chosen.key);
        out.push({ control: chosen, match: pick });
        break;
      }
    }
  }
  return out;
}

/** The features stored with a prediction (compact keys). */
export function storedFeatures(c: Candidate): Record<string, number | null> {
  return {
    c1: c.f.c1,
    c3: c.f.c3,
    c7: c.f.c7,
    c14: c.f.c14,
    c30: c.f.c30,
    up7: c.f.up7,
    down7: c.f.down7,
    jump7: c.f.jump7,
    moves14: c.f.moves14,
    vol14: c.f.vol14,
    days: c.f.days,
    breadth: c.otherPrintingsRising,
    finishRising: c.otherFinishRising ? 1 : 0,
    edhrecRank: c.card.edhrecRank,
    printings: c.card.printings,
    reserved: c.card.reserved ? 1 : 0,
    commanderBanned: c.card.banned ? 1 : 0,
    reprintSoon: c.card.reprintSoon ? 1 : 0,
    recentReprint: c.card.recentReprint ? 1 : 0,
    ...(c.parts
      ? {
          sPersistence: c.parts.persistence,
          sBreadth: c.parts.breadth,
          sFinish: c.parts.finish,
          sAcceleration: c.parts.acceleration,
          sSteadiness: c.parts.steadiness,
          sEarly: c.parts.early,
          ...(c.parts.demand != null ? { sDemand: c.parts.demand } : {}),
          ...(c.parts.scarcity != null ? { sScarcity: c.parts.scarcity } : {}),
          ...(c.parts.banned != null ? { sBanned: c.parts.banned } : {}),
          sPenalty: c.parts.penalty,
        }
      : {}),
  };
}

/* ------------------------------------------------------------------ *
 * Emerging trends
 * ------------------------------------------------------------------ */

const median = (values: number[]) => {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return Math.round((s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2) * 10) / 10;
};

/** Sets with several cards rising, and cards rising across several printings. */
export function emergingTrends(cands: Candidate[]): { sets: MiSetTrend[]; cards: MiCardTrend[] } {
  const sets = new Map<string, { name: string | null; priced: Set<number>; risers: Map<number, Candidate> }>();
  const cards = new Map<string, Map<number, Candidate>>();
  for (const c of cands) {
    if (c.suspect || c.cents < TREND_MIN_CENTS || c.f.c7 == null) continue;
    const s = sets.get(c.meta.setCode) ?? { name: c.meta.setName, priced: new Set(), risers: new Map() };
    s.priced.add(c.row);
    if (c.f.c7 >= TREND_RISE_PCT) {
      const prev = s.risers.get(c.row);
      if (!prev || (prev.f.c7 ?? 0) < c.f.c7) s.risers.set(c.row, c);
      if (c.meta.oracleId) {
        const byRow = cards.get(c.meta.oracleId) ?? new Map<number, Candidate>();
        const was = byRow.get(c.row);
        if (!was || (was.f.c7 ?? 0) < c.f.c7) byRow.set(c.row, c);
        cards.set(c.meta.oracleId, byRow);
      }
    }
    sets.set(c.meta.setCode, s);
  }
  const setTrends: MiSetTrend[] = [...sets.entries()]
    .filter(([, s]) => s.risers.size >= 3)
    .map(([code, s]) => {
      const risers = [...s.risers.values()].sort((a, b) => (b.f.c7 ?? 0) - (a.f.c7 ?? 0));
      return {
        setCode: code,
        setName: s.name,
        risers: risers.length,
        priced: s.priced.size,
        medianRisePct: median(risers.map((r) => r.f.c7 ?? 0)),
        topCards: [...new Set(risers.map((r) => r.meta.name))].slice(0, 3),
      };
    })
    .sort((a, b) => b.risers - a.risers || b.medianRisePct - a.medianRisePct)
    .slice(0, 25);
  const cardTrends: MiCardTrend[] = [...cards.entries()]
    .filter(([, rows]) => rows.size >= 2)
    .map(([oracleId, rows]) => {
      const list = [...rows.values()].sort((a, b) => b.cents - a.cents);
      return {
        oracleId,
        name: list[0].meta.name,
        printingsRising: list.length,
        medianRisePct: median(list.map((r) => r.f.c7 ?? 0)),
        maxCents: list[0].cents,
        scryfallId: list[0].meta.id,
      };
    })
    .sort((a, b) => b.printingsRising - a.printingsRising || b.medianRisePct - a.medianRisePct)
    .slice(0, 25);
  return { sets: setTrends, cards: cardTrends };
}

export function watchItems(watch: (Candidate & { reason: MiWatchItem["reason"] })[], limit = 40): MiWatchItem[] {
  return watch.slice(0, limit).map((c) => ({
    scryfallId: c.meta.id,
    finish: c.finish,
    name: c.meta.name,
    setCode: c.meta.setCode,
    setName: c.meta.setName,
    collectorNumber: c.meta.collectorNumber,
    rarity: c.meta.rarity,
    cents: c.cents,
    score: c.score ?? 0,
    stage: c.stage,
    c1: c.f.c1,
    c3: c.f.c3,
    c7: c.f.c7,
    c14: c.f.c14,
    reason: c.reason,
  }));
}
