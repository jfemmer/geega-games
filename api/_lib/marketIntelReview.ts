import { gunzipSync, gzipSync } from "node:zlib";
import type { MiBlob, MiDb } from "./marketIntel.js";
import { KINDS, type PriceHistory } from "./marketIntelHistory.js";
import { FINISH_OF_KIND, analyzeMarket, scoreFeatures, stageOf, type Candidate, type Features, type ModelParams, type PrintingMeta } from "./marketIntelModel.js";
import {
  DEFAULT_TUNING,
  addDaysIso,
  compareRates,
  normalizeTuning,
  tuningKey,
  type AdoptedTuning,
  type MiFinish,
  type MiOutcome,
  type ModelTuning,
} from "../../src/admin/utils/marketIntel.js";
import {
  REVIEW_HORIZONS,
  REVIEW_MAX_P,
  REVIEW_MIN_GAIN_PTS,
  REVIEW_MIN_GAIN_RATIO,
  REVIEW_MIN_PICKS,
  REVIEW_SIGNALS,
  SCORE_BANDS,
  TUNING_VARIANTS,
  evidenceOf,
  pctText,
  reasonsFor,
  scoreBandOf,
  type Evidence,
  type ReviewFacts,
  type ReviewHorizon,
  type ReviewMiss,
  type ReviewReport,
  type ReviewSignalRow,
  type ReviewVariantRow,
  type ReviewWinner,
} from "../../src/admin/utils/marketIntelReview.js";

// The Daily Review (runs inside the daily job, after the day's predictions).
//
//   1. Save a snapshot of every card the model scored today (~1,700: the
//      cards it chooses its picks from), with the facts it scored them on.
//      Days in the price history before the review existed are scored again
//      from the history, so it has something to learn from sooner.
//   2. For every snapshot day D whose 7-, 14- or 30-day window has now
//      passed, look up what each card actually did in the price history: did
//      it reach the +target% at a checkpoint (1, 2, 3, 7, 14, 30 days) inside
//      the window, and how high did it get? Fold that day's results into the
//      running statistics (once per day and window): hit rates for each
//      signal, for each score band, and for the day's top picks under the
//      current weights, under each alternative setting, and for the biggest
//      risers — plus the biggest winners the current model didn't rank.
//   3. Write the day's review from those statistics, with the model's own
//      recent winners from the database.
//
// Files (private price-snapshots bucket): market-intel/review/candidates/
// <date>.json.gz (kept 40 days), stats-v1.json.gz, reports/<date>.json.gz
// (kept 60 days). Nothing here changes the model: a better setting is only
// suggested; the owner adopts it (api/admin/market-intel.ts).

export const REVIEW_FOLDER = "market-intel/review";
export const CANDIDATE_FOLDER = `${REVIEW_FOLDER}/candidates`;
export const REVIEW_REPORT_FOLDER = `${REVIEW_FOLDER}/reports`;
export const REVIEW_STATS_PATH = `${REVIEW_FOLDER}/stats-v1.json.gz`;
const CANDIDATE_KEEP_DAYS = 40;
const REVIEW_REPORT_KEEP_DAYS = 60;
/** Day records kept per window (each is one day's results, a few KB). */
const RECORDS_KEEP = 240;
const CHECKPOINTS = [1, 2, 3, 7, 14, 30] as const;
/** A "miss": reached the target, rose at least this much, and the current model didn't rank it in the day's picks. */
const MISS_MIN_BEST_PCT = 30;
/** Days of a window's results needed before the review leans on that window. */
const MIN_DAYS_FOR_HORIZON = 5;

export const candidatePath = (date: string) => `${CANDIDATE_FOLDER}/${date}.json.gz`;
export const reviewReportPath = (date: string) => `${REVIEW_REPORT_FOLDER}/${date}.json.gz`;

/* ------------------------------------------------------------------ *
 * Snapshots
 * ------------------------------------------------------------------ */

/** One scored card on its day: compact keys, ~200 bytes. */
export interface SnapRow {
  /** Scryfall id. */
  id: string;
  /** Price kind: 0 nonfoil, 1 foil, 2 etched. */
  k: number;
  /** Oracle id (for "at most 2 printings of a card"). */
  o: string | null;
  n: string;
  s: string;
  /** Collector number. */
  cn: string;
  r: string | null;
  /** Price that day, cents. */
  c: number;
  /** c1, c3, c7, c14, c30, up7, down7, jump7, vol14. */
  f: [number | null, number | null, number | null, number | null, number | null, number, number, number, number | null];
  /** Other printings rising. */
  b: number;
  /** Other finish rising. */
  fr: 0 | 1;
}

export interface CandidateSnapshot {
  v: 1;
  date: string;
  /** The model's minimum price and minimum weekly rise that day (what "scored" meant). */
  minPriceCents: number;
  rows: SnapRow[];
}

const round2 = (v: number | null) => (v == null ? null : Math.round(v * 100) / 100);

export function snapshotOf(date: string, cands: Candidate[], p: ModelParams): CandidateSnapshot {
  const rows: SnapRow[] = [];
  for (const c of cands) {
    if (!c.eligible || c.score == null) continue;
    rows.push({
      id: c.meta.id,
      k: c.kind,
      o: c.meta.oracleId,
      n: c.meta.name,
      s: c.meta.setCode,
      cn: c.meta.collectorNumber,
      r: c.meta.rarity,
      c: c.cents,
      f: [round2(c.f.c1), round2(c.f.c3), round2(c.f.c7), round2(c.f.c14), round2(c.f.c30), c.f.up7, c.f.down7, round2(c.f.jump7) ?? 0, round2(c.f.vol14)],
      b: c.otherPrintingsRising,
      fr: c.otherFinishRising ? 1 : 0,
    });
  }
  return { v: 1, date, minPriceCents: p.minPriceCents, rows };
}

export const encodeSnapshot = (s: CandidateSnapshot) => gzipSync(Buffer.from(JSON.stringify(s)));

export function decodeCandidateSnapshot(buf: Buffer): CandidateSnapshot | null {
  try {
    const s = JSON.parse(gunzipSync(buf).toString("utf8")) as CandidateSnapshot;
    return s && s.v === 1 && Array.isArray(s.rows) ? s : null;
  } catch {
    return null;
  }
}

function featuresOf(r: SnapRow): Features {
  const [c1, c3, c7, c14, c30, up7, down7, jump7, vol14] = r.f;
  return { c1, c3, c7, c14, c30, up7, down7, jump7, vol14, days: 0 };
}

const SPIKE = { spikeWeekPct: 40, spikeThreeDayPct: 25 };

export function factsOf(r: SnapRow): ReviewFacts {
  const f = featuresOf(r);
  return {
    c1: f.c1,
    c3: f.c3,
    c7: f.c7,
    c30: f.c30,
    up7: f.up7,
    down7: f.down7,
    vol14: f.vol14,
    breadth: r.b,
    finishRising: r.fr === 1,
    cents: r.c,
    rarity: r.r,
    finish: FINISH_OF_KIND[r.k] ?? "nonfoil",
    stage: stageOf(f, SPIKE),
  };
}

/** The card's score under a tuning (null: not rising enough to score). */
export function scoreWith(r: SnapRow, t: ModelTuning, minRisePct = 5): number | null {
  return scoreFeatures(featuresOf(r), { otherPrintingsRising: r.b, otherFinishRising: r.fr === 1 }, { minRisePct, weights: t.weights })?.score ?? null;
}

/** The day's top picks under a tuning, as the live model picks (threshold, at most `perCard` printings of a card), without cooldowns. */
export function topPicks(rows: SnapRow[], t: ModelTuning, opts: { perDay: number; perCard: number; threshold: number }): number[] {
  const scored: { i: number; score: number }[] = [];
  rows.forEach((r, i) => {
    const s = scoreWith(r, t);
    if (s == null || s < opts.threshold) return;
    if (t.skipInSpike && factsOf(r).stage === "in_spike") return;
    scored.push({ i, score: s });
  });
  scored.sort((a, b) => b.score - a.score || rows[b.i].c - rows[a.i].c || `${rows[a.i].id}|${rows[a.i].k}`.localeCompare(`${rows[b.i].id}|${rows[b.i].k}`));
  return pickPerCard(scored.map((s) => s.i), rows, opts);
}

/** The day's biggest 7-day risers among the same cards (the momentum baseline). */
export function topRisers(rows: SnapRow[], opts: { perDay: number; perCard: number }): number[] {
  const order = rows.map((_, i) => i).sort((a, b) => (rows[b].f[2] ?? 0) - (rows[a].f[2] ?? 0) || rows[b].c - rows[a].c || a - b);
  return pickPerCard(order, rows, opts);
}

function pickPerCard(order: number[], rows: SnapRow[], opts: { perDay: number; perCard: number }): number[] {
  const out: number[] = [];
  const perCard = new Map<string, number>();
  for (const i of order) {
    if (out.length >= opts.perDay) break;
    const card = rows[i].o ?? rows[i].id;
    if ((perCard.get(card) ?? 0) >= opts.perCard) continue;
    out.push(i);
    perCard.set(card, (perCard.get(card) ?? 0) + 1);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * What actually happened (from the price history)
 * ------------------------------------------------------------------ */

export interface Outcome {
  hit: boolean;
  /** Highest price inside the window vs the day's price, %. */
  best: number;
}

export interface HistoryReader {
  h: PriceHistory;
  at: Map<string, number>;
}

export function historyReader(h: PriceHistory): HistoryReader {
  return { h, at: new Map(h.dates.map((d, i) => [d, i])) };
}

/** History day indices for a window: each checkpoint's day and the 2 after it (a missed day uses the next), and every day inside. */
export interface WindowIdx {
  checkpoints: number[][];
  days: number[];
}

export function windowOf(hr: HistoryReader, date: string, horizon: number): WindowIdx {
  const at = (n: number) => hr.at.get(addDaysIso(date, n));
  const checkpoints = CHECKPOINTS.filter((x) => x <= horizon).map((x) => [0, 1, 2].map((s) => at(x + s)).filter((i): i is number => i != null));
  const days: number[] = [];
  for (let d = 1; d <= horizon; d++) {
    const i = at(d);
    if (i != null) days.push(i);
  }
  return { checkpoints, days };
}

/**
 * Did a card priced `entry` reach +targetPct% at a checkpoint in the window,
 * and how high did it get? Null when the history has no price for it there.
 */
export function outcomeAt(hr: HistoryReader, w: WindowIdx, row: number, kind: number, entry: number, targetPct: number): Outcome | null {
  const base = (row * KINDS + kind) * hr.h.dates.length;
  const data = hr.h.data;
  let best = 0;
  for (const i of w.days) if (data[base + i] > best) best = data[base + i];
  if (best <= 0) return null;
  const target = Math.ceil((entry * (100 + targetPct)) / 100);
  let hit = false;
  for (const tries of w.checkpoints) {
    for (const i of tries) {
      const p = data[base + i];
      if (!(p > 0)) continue;
      if (p >= target) hit = true;
      break;
    }
    if (hit) break;
  }
  return { hit, best: Math.round(((best - entry) / entry) * 10000) / 100 };
}

/** outcomeAt for one card (tests and one-offs). */
export function outcomeOf(hr: HistoryReader, row: number, kind: number, entry: number, date: string, horizon: number, targetPct: number): Outcome | null {
  return outcomeAt(hr, windowOf(hr, date, horizon), row, kind, entry, targetPct);
}

/* ------------------------------------------------------------------ *
 * Running statistics (one record per snapshot day and window)
 * ------------------------------------------------------------------ */

type Cell = [n: number, hits: number, sumBest: number];

export interface MissRecord {
  id: string;
  k: number;
  n: string;
  s: string;
  cn: string;
  c: number;
  best: number;
  score: number | null;
  rank: number;
  why: string[];
}

export interface ReviewDayRecord {
  /** Snapshot day. */
  d: string;
  h: ReviewHorizon;
  /** The current model's tuning key when this was worked out. */
  t: string;
  /** Price day it was worked out on. */
  at: string;
  /** Every card $min+ with a week of prices (from the history). */
  all: [n: number, hits: number];
  /** Every scored (rising) card. */
  rising: Cell;
  /** Per signal bucket, key "signal:bucket". */
  b: Record<string, Cell>;
  /** Per score band under the current weights. */
  sb: Record<string, [n: number, hits: number]>;
  /** The day's top picks: "current", "momentum", and each alternative setting's id. */
  v: Record<string, Cell>;
  m: MissRecord[];
}

export interface ReviewStats {
  v: 1;
  days: ReviewDayRecord[];
}

const emptyStats = (): ReviewStats => ({ v: 1, days: [] });

export function decodeStats(buf: Buffer | null): ReviewStats {
  if (!buf) return emptyStats();
  try {
    const s = JSON.parse(gunzipSync(buf).toString("utf8")) as ReviewStats;
    return s && s.v === 1 && Array.isArray(s.days) ? s : emptyStats();
  } catch {
    return emptyStats();
  }
}

const add = (cell: Cell, o: Outcome) => {
  cell[0]++;
  if (o.hit) cell[1]++;
  cell[2] += o.best;
};

export interface DayOptions {
  horizon: ReviewHorizon;
  targetPct: number;
  perDay: number;
  perCard: number;
  threshold: number;
  current: ModelTuning;
  processedOn: string;
}

/** One snapshot day's results at one window. */
export function processDay(snap: CandidateSnapshot, hr: HistoryReader, o: DayOptions): ReviewDayRecord {
  const { horizon, targetPct } = o;
  const w = windowOf(hr, snap.date, horizon);
  const outcomes: (Outcome | null)[] = snap.rows.map((r) => {
    const row = hr.h.index.get(r.id);
    return row == null ? null : outcomeAt(hr, w, row, r.k, r.c, targetPct);
  });

  const rising: Cell = [0, 0, 0];
  const b: Record<string, Cell> = {};
  const sb: Record<string, [number, number]> = {};
  snap.rows.forEach((r, i) => {
    const out = outcomes[i];
    if (!out) return;
    add(rising, out);
    const facts = factsOf(r);
    for (const sig of REVIEW_SIGNALS) {
      const bucket = sig.of(facts);
      if (bucket == null) continue;
      const key = `${sig.id}:${bucket}`;
      add((b[key] ??= [0, 0, 0]), out);
    }
    const score = scoreWith(r, o.current);
    if (score != null) {
      const band = (sb[scoreBandOf(score)] ??= [0, 0]);
      band[0]++;
      if (out.hit) band[1]++;
    }
  });

  const pickOpts = { perDay: o.perDay, perCard: o.perCard, threshold: o.threshold };
  const tally = (idx: number[]): Cell => {
    const cell: Cell = [0, 0, 0];
    for (const i of idx) if (outcomes[i]) add(cell, outcomes[i]!);
    return cell;
  };
  const currentPicks = topPicks(snap.rows, o.current, pickOpts);
  const v: Record<string, Cell> = {
    current: tally(currentPicks),
    momentum: tally(topRisers(snap.rows, pickOpts)),
  };
  const currentKey = tuningKey(o.current);
  for (const variant of TUNING_VARIANTS) {
    const t = variant.apply(o.current);
    if (tuningKey(t) === currentKey) continue;
    v[variant.id] = tally(topPicks(snap.rows, t, pickOpts));
  }

  // The biggest winners the current model didn't rank in its picks.
  const ranked = snap.rows
    .map((r, i) => ({ i, score: scoreWith(r, o.current) ?? -1 }))
    .sort((a, c) => c.score - a.score || snap.rows[c.i].c - snap.rows[a.i].c);
  const rankOf = new Map(ranked.map((x, pos) => [x.i, pos + 1]));
  const picked = new Set(currentPicks);
  const m: MissRecord[] = snap.rows
    .map((r, i) => ({ r, i, out: outcomes[i] }))
    .filter((x) => x.out?.hit && x.out.best >= MISS_MIN_BEST_PCT && !picked.has(x.i))
    .sort((a, c) => c.out!.best - a.out!.best)
    .slice(0, 6)
    .map(({ r, i, out }) => ({
      id: r.id,
      k: r.k,
      n: r.n,
      s: r.s,
      cn: r.cn ?? "",
      c: r.c,
      best: out!.best,
      score: scoreWith(r, o.current),
      rank: rankOf.get(i) ?? snap.rows.length,
      why: reasonsFor(factsOf(r)),
    }));

  return { d: snap.date, h: horizon, t: currentKey, at: o.processedOn, all: allCards(hr, w, snap.date, targetPct, snap.minPriceCents), rising, b, sb, v, m };
}

/** Every card priced at least `minCents` on the day, with a price about a week before: did it reach the target? */
function allCards(hr: HistoryReader, w: WindowIdx, date: string, targetPct: number, minCents: number): [number, number] {
  const iD = hr.at.get(date);
  if (iD == null) return [0, 0];
  const weekAgo = [7, 8, 9].map((n) => hr.at.get(addDaysIso(date, -n))).filter((i): i is number => i != null);
  const d = hr.h.dates.length;
  const data = hr.h.data;
  let n = 0;
  let hits = 0;
  for (let row = 0; row < hr.h.ids.length; row++) {
    for (let k = 0; k < KINDS; k++) {
      const base = (row * KINDS + k) * d;
      const entry = data[base + iD];
      if (!(entry >= minCents)) continue;
      if (!weekAgo.some((i) => data[base + i] > 0)) continue;
      const out = outcomeAt(hr, w, row, k, entry, targetPct);
      if (!out) continue;
      n++;
      if (out.hit) hits++;
    }
  }
  return [n, hits];
}

/* ------------------------------------------------------------------ *
 * The report
 * ------------------------------------------------------------------ */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function shortDate(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}

const rateOf = (hits: number, n: number) => (n > 0 ? hits / n : null);
const avgOf = (sum: number, n: number) => (n > 0 ? Math.round((sum / n) * 10) / 10 : null);
const sumCells = (cells: (Cell | undefined)[]): Cell => {
  const out: Cell = [0, 0, 0];
  for (const c of cells) {
    if (!c) continue;
    out[0] += c[0];
    out[1] += c[1];
    out[2] += c[2];
  }
  return out;
};

/** Monday of the week (UTC) a date is in. */
function weekOf(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return addDaysIso(iso, -back);
}

export interface ReportInput {
  date: string;
  stats: ReviewStats;
  /** Snapshot days on hand (for "when do results start"). */
  snapshotDates: string[];
  targetPct: number;
  perDay: number;
  adopted: AdoptedTuning | null;
  winners: ReviewWinner[];
}

export function buildReviewReport(input: ReportInput): ReviewReport {
  const currentKey = tuningKey(input.adopted?.tuning ?? DEFAULT_TUNING);
  const sinceCurrent = (r: ReviewDayRecord) => r.t === currentKey;

  const coverage = REVIEW_HORIZONS.map((h) => {
    const recs = input.stats.days.filter((r) => r.h === h && sinceCurrent(r));
    const dates = recs.map((r) => r.d).sort();
    return { horizon: h, days: recs.length, cards: recs.reduce((n, r) => n + r.rising[0], 0), first: dates[0] ?? null, last: dates.at(-1) ?? null };
  });
  const usable = [...coverage].reverse().find((c) => c.days >= MIN_DAYS_FOR_HORIZON) ?? [...coverage].reverse().find((c) => c.days > 0) ?? null;
  const horizon = usable?.horizon ?? null;

  const firstSnap = input.adopted ? input.snapshotDates.find((d) => d >= input.adopted!.adoptedAt.slice(0, 10)) : input.snapshotDates[0];
  const upcoming = coverage
    .filter((c) => c.days === 0)
    .map((c) => (firstSnap ? `${c.horizon}-day results start ${shortDate(addDaysIso(firstSnap, c.horizon))}.` : `${c.horizon}-day results start ${c.horizon} days after the first review.`));

  const currentLabel = input.adopted ? input.adopted.label : "Original model (heuristic-v1)";
  const comparingSince = coverage.map((c) => c.first).filter((d): d is string => d != null).sort()[0] ?? null;
  const base: Omit<ReviewReport, "groups" | "signals" | "calibration" | "variants" | "suggestion" | "misses" | "trend" | "lessons"> = {
    v: 1,
    date: input.date,
    generatedAt: new Date().toISOString(),
    targetPct: input.targetPct,
    perDay: input.perDay,
    horizon,
    days: usable?.days ?? 0,
    cards: usable?.cards ?? 0,
    coverage,
    upcoming,
    current: { label: currentLabel, variant: input.adopted?.variant ?? null, adoptedAt: input.adopted?.adoptedAt ?? null, comparingSince },
    winners: input.winners,
  };
  if (horizon == null) {
    return {
      ...base,
      groups: [],
      signals: [],
      calibration: [],
      variants: [],
      suggestion: null,
      misses: [],
      trend: [],
      lessons: [
        firstSnap
          ? `The first results arrive ${shortDate(addDaysIso(firstSnap, 7))}, once the cards scored on ${shortDate(firstSnap)} have had 7 days to move. Until then there's nothing to learn from yet.`
          : "The review starts with the next daily run.",
      ],
    };
  }

  const atH = input.stats.days.filter((r) => r.h === horizon);
  const currentDays = atH.filter(sinceCurrent);
  const target = `+${input.targetPct}%`;

  // How the groups did.
  const all = currentDays.reduce((acc, r) => [acc[0] + r.all[0], acc[1] + r.all[1]] as [number, number], [0, 0] as [number, number]);
  const rising = sumCells(currentDays.map((r) => r.rising));
  const model = sumCells(currentDays.map((r) => r.v.current));
  const momentum = sumCells(currentDays.map((r) => r.v.momentum));
  const groups: ReviewReport["groups"] = [
    { id: "all", label: "Every card at the minimum price or more", n: all[0], hits: all[1], avgBestPct: null },
    { id: "rising", label: "Every rising card (what the model chooses from)", n: rising[0], hits: rising[1], avgBestPct: avgOf(rising[2], rising[0]) },
    { id: "momentum", label: `The day's ${input.perDay} biggest 7-day risers`, n: momentum[0], hits: momentum[1], avgBestPct: avgOf(momentum[2], momentum[0]) },
    { id: "model", label: `The model's top ${input.perDay} picks a day`, n: model[0], hits: model[1], avgBestPct: avgOf(model[2], model[0]) },
  ];

  // Signals (every finished day at this window: they don't depend on the weights).
  const risingAll = sumCells(atH.map((r) => r.rising));
  const baseRate = rateOf(risingAll[1], risingAll[0]) ?? 0;
  const signals: ReviewSignalRow[] = [];
  for (const sig of REVIEW_SIGNALS) {
    for (const bucket of sig.buckets) {
      const cell = sumCells(atH.map((r) => r.b[`${sig.id}:${bucket.id}`]));
      if (cell[0] < 20) continue;
      const rate = cell[1] / cell[0];
      const lift = baseRate > 0 ? rate / baseRate : 0;
      const evidence = evidenceOf(cell[1], cell[0], baseRate);
      signals.push({
        signal: sig.id,
        signalLabel: sig.label,
        bucket: bucket.id,
        bucketLabel: bucket.label,
        n: cell[0],
        hits: cell[1],
        rate,
        lift: Math.round(lift * 100) / 100,
        evidence,
        sentence:
          lift >= 1
            ? `${bucket.phrase} reached ${target} ${lift.toFixed(1)}× as often as the average rising card (${pctText(rate)} vs ${pctText(baseRate)}, ${cell[0].toLocaleString("en-US")} cards).`
            : `${bucket.phrase} reached ${target} less often than the average rising card (${pctText(rate)} vs ${pctText(baseRate)}, ${cell[0].toLocaleString("en-US")} cards).`,
      });
    }
  }
  const evidenceRank: Record<Evidence, number> = { strong: 0, some: 1, early: 2 };
  signals.sort((a, c) => evidenceRank[a.evidence] - evidenceRank[c.evidence] || Math.abs(Math.log(c.lift || 0.01)) - Math.abs(Math.log(a.lift || 0.01)));

  // Calibration under the current weights.
  const calibration = SCORE_BANDS.map((band) => {
    let n = 0;
    let hits = 0;
    for (const r of currentDays) {
      const c = r.sb[band.id];
      if (c) {
        n += c[0];
        hits += c[1];
      }
    }
    return { band: band.id, label: band.label, n, hits, rate: rateOf(hits, n) };
  });

  // Alternative settings vs the current model, on the same days.
  const sorted = [...currentDays].sort((a, c) => a.d.localeCompare(c.d));
  const half = Math.floor(sorted.length / 2);
  const older = sorted.slice(0, half);
  const newer = sorted.slice(half);
  const variants: ReviewVariantRow[] = [];
  for (const variant of TUNING_VARIANTS) {
    const days = sorted.filter((r) => r.v[variant.id]);
    if (days.length === 0) continue;
    const mine = sumCells(days.map((r) => r.v[variant.id]));
    const theirs = sumCells(days.map((r) => r.v.current));
    const rate = rateOf(mine[1], mine[0]);
    const curRate = rateOf(theirs[1], theirs[0]);
    const cmp = compareRates(mine[1], mine[0], theirs[1], theirs[0], REVIEW_MIN_PICKS);
    const halfBetter = (part: ReviewDayRecord[]) => {
      const a = sumCells(part.map((r) => r.v[variant.id]));
      const c = sumCells(part.map((r) => r.v.current));
      return a[0] > 0 && c[0] > 0 ? a[1] / a[0] > c[1] / c[0] : null;
    };
    const olderBetter = older.length ? halfBetter(older) : null;
    const newerBetter = newer.length ? halfBetter(newer) : null;
    const diff = rate != null && curRate != null ? rate - curRate : null;
    let status: ReviewVariantRow["status"] = "testing";
    if (mine[0] >= REVIEW_MIN_PICKS && theirs[0] >= REVIEW_MIN_PICKS && diff != null && rate != null && curRate != null) {
      if (diff * 100 >= REVIEW_MIN_GAIN_PTS && rate >= curRate * REVIEW_MIN_GAIN_RATIO && (cmp?.pValue ?? 1) < REVIEW_MAX_P && olderBetter && newerBetter) status = "proven";
      else if (diff * 100 <= -REVIEW_MIN_GAIN_PTS) status = "worse";
      else if (diff * 100 >= 0.5) status = "better_unproven";
      else status = "same";
    }
    variants.push({
      id: variant.id,
      label: variant.label,
      description: variant.description,
      picks: mine[0],
      hits: mine[1],
      rate,
      diffPts: diff == null ? null : Math.round(diff * 1000) / 10,
      pValue: cmp?.pValue ?? null,
      olderBetter,
      newerBetter,
      status,
    });
  }
  const statusRank = { proven: 0, better_unproven: 1, same: 2, testing: 3, worse: 4 };
  variants.sort((a, c) => statusRank[a.status] - statusRank[c.status] || (c.diffPts ?? -999) - (a.diffPts ?? -999));
  const best = variants.find((v) => v.status === "proven");
  const suggestion: ReviewReport["suggestion"] = best
    ? {
        variant: best.id,
        label: best.label,
        description: best.description,
        horizon,
        days: sorted.length,
        picks: best.picks,
        hits: best.hits,
        currentPicks: model[0],
        currentHits: model[1],
        pValue: best.pValue ?? 0,
        tuning: normalizeTuning(TUNING_VARIANTS.find((v) => v.id === best.id)!.apply(input.adopted?.tuning ?? DEFAULT_TUNING)),
      }
    : null;

  // The biggest winners the current model passed over (most recent days first).
  const misses: ReviewMiss[] = [...currentDays]
    .sort((a, c) => c.d.localeCompare(a.d))
    .slice(0, 3)
    .flatMap((r) =>
      r.m.map((m) => ({
        scryfallId: m.id,
        finish: (FINISH_OF_KIND[m.k] ?? "nonfoil") as MiFinish,
        cardName: m.n,
        setCode: m.s,
        collectorNumber: m.cn ?? "",
        date: r.d,
        horizon,
        entryCents: m.c,
        bestPct: m.best,
        score: m.score,
        rank: m.rank,
        reasons: m.why,
      })),
    )
    .sort((a, c) => c.bestPct - a.bestPct)
    // One entry per card (the same card is often passed over several days running).
    .filter((m, i, list) => list.findIndex((x) => x.scryfallId === m.scryfallId && x.finish === m.finish) === i)
    .slice(0, 8);

  // Is it improving? The model's picks' hit rate by week (whatever weights were in use then).
  const weeks = new Map<string, Cell>();
  for (const r of atH) {
    const w = weekOf(r.d);
    const cell = weeks.get(w) ?? [0, 0, 0];
    weeks.set(w, cell);
    cell[0] += r.v.current[0];
    cell[1] += r.v.current[1];
  }
  const trend = [...weeks.entries()]
    .sort(([a], [c]) => a.localeCompare(c))
    .slice(-12)
    .map(([weekOf, c]) => ({ weekOf, picks: c[0], hits: c[1] }));

  // Headlines.
  const lessons: string[] = [];
  const modelRate = rateOf(model[1], model[0]);
  const risingRate = rateOf(rising[1], rising[0]);
  const momentumRate = rateOf(momentum[1], momentum[0]);
  lessons.push(
    `Over ${sorted.length} day${sorted.length === 1 ? "" : "s"} of ${horizon}-day results, the model's top ${input.perDay} a day reached ${target} ${pctText(modelRate)} of the time, vs ${pctText(risingRate)} for every rising card and ${pctText(momentumRate)} for the biggest 7-day risers.`,
  );
  const vsChance = compareRates(model[1], model[0], rising[1], rising[0], REVIEW_MIN_PICKS);
  if (vsChance && vsChance.enoughData) {
    lessons.push(
      vsChance.pValue < 0.05 && vsChance.diffPts > 0
        ? "That's clearly better than picking rising cards at random."
        : "That isn't clearly better than picking rising cards at random yet.",
    );
  } else {
    lessons.push(`Too few picks to judge the model yet (${model[0]} of the ${REVIEW_MIN_PICKS} needed).`);
  }
  const helps = signals.filter((s) => s.evidence !== "early" && s.lift >= 1.25).slice(0, 2);
  const hurts = signals.filter((s) => s.evidence !== "early" && s.lift <= 0.8).slice(0, 1);
  for (const s of [...helps, ...hurts]) lessons.push(s.sentence);
  const ranked = calibration.filter((c) => c.n >= 30 && c.rate != null);
  if (ranked.length >= 2) {
    const top = ranked[0];
    const bottom = ranked[ranked.length - 1];
    lessons.push(
      (top.rate ?? 0) > (bottom.rate ?? 0) * 1.2
        ? `Higher scores do mean better odds: cards scoring ${top.label.toLowerCase()} hit ${pctText(top.rate)}, cards scoring ${bottom.label.toLowerCase()} ${pctText(bottom.rate)}.`
        : `Higher scores don't mean better odds yet: cards scoring ${top.label.toLowerCase()} hit ${pctText(top.rate)}, cards scoring ${bottom.label.toLowerCase()} ${pctText(bottom.rate)}.`,
    );
  }
  lessons.push(
    suggestion
      ? `Suggested change: ${suggestion.label.toLowerCase()}. Its picks reached ${target} ${pctText(suggestion.hits / suggestion.picks)} of the time vs ${pctText(modelRate)} for the current model.`
      : `No setting has proven better than the current model yet (${variants.length} being tested).`,
  );

  return { ...base, groups, signals, calibration, variants, suggestion, misses, trend, lessons };
}

/* ------------------------------------------------------------------ *
 * The model's own recent winners (from the database)
 * ------------------------------------------------------------------ */

interface ListRow {
  id: number;
  scryfall_id: string;
  finish: MiFinish;
  card_name: string;
  set_code: string;
  collector_number: string;
  price_date: string;
  entry_cents: number;
  best_change_pct: number | null;
  outcome: MiOutcome;
  score: number | null;
  features: Record<string, number | null> | null;
}

/** Model predictions from the last 45 days that rose 10%+ at a checkpoint, best first. */
export async function recentWinners(db: MiDb, priceDate: string, limit = 8): Promise<ReviewWinner[]> {
  const res = await db.rpc<{ rows: ListRow[] }>("mi_list_predictions", { strategy: "model", from: addDaysIso(priceDate, -45), limit: 1000 });
  return (res.rows ?? [])
    .filter((r) => r.best_change_pct != null && Number(r.best_change_pct) >= 10)
    .sort((a, c) => Number(c.best_change_pct) - Number(a.best_change_pct))
    .slice(0, limit)
    .map((r) => {
      const f = r.features ?? {};
      const num = (k: string) => (f[k] == null ? null : Number(f[k]));
      return {
        id: Number(r.id),
        scryfallId: r.scryfall_id,
        finish: r.finish,
        cardName: r.card_name,
        setCode: r.set_code,
        collectorNumber: r.collector_number,
        priceDate: r.price_date,
        entryCents: Number(r.entry_cents),
        bestPct: r.best_change_pct == null ? null : Number(r.best_change_pct),
        outcome: r.outcome,
        score: r.score == null ? null : Number(r.score),
        reasons: reasonsFor({
          c1: num("c1"),
          c3: num("c3"),
          c7: num("c7"),
          c30: num("c30"),
          up7: num("up7") ?? 0,
          down7: num("down7") ?? 0,
          vol14: num("vol14"),
          breadth: num("breadth") ?? 0,
          finishRising: num("finishRising") === 1,
        }),
      };
    });
}

/* ------------------------------------------------------------------ *
 * The daily step
 * ------------------------------------------------------------------ */

export interface ReviewRunInput {
  db: MiDb;
  blob: MiBlob;
  history: PriceHistory;
  meta: Map<string, PrintingMeta>;
  priceDate: string;
  /** Today's scored market (analyzeMarket). */
  cands: Candidate[];
  params: ModelParams;
  adopted: AdoptedTuning | null;
  /** True once the run should stop starting new work (it carries on next run). */
  outOfTime: () => boolean;
}

export interface ReviewRunResult {
  status: "completed" | "partial";
  /** Days scored again from the history this run. */
  backfilled: number;
  /** Day + window results worked out this run. */
  processed: number;
  horizon: ReviewHorizon | null;
  suggestion: string | null;
}

const ISO_FILE = /^(\d{4}-\d{2}-\d{2})\.json\.gz$/;

async function listDates(blob: MiBlob, folder: string): Promise<string[]> {
  return (await blob.list(folder))
    .map((name) => ISO_FILE.exec(name)?.[1])
    .filter((d): d is string => d != null)
    .sort();
}

export async function runReview(input: ReviewRunInput): Promise<ReviewRunResult> {
  const { blob, history, priceDate, params } = input;
  const current = input.adopted?.tuning ?? DEFAULT_TUNING;
  let partial = false;

  // 1. Today's snapshot, and earlier history days the review hasn't seen.
  const snapshots = new Map<string, CandidateSnapshot>();
  const today = snapshotOf(priceDate, input.cands, params);
  snapshots.set(priceDate, today);
  await blob.put(candidatePath(priceDate), encodeSnapshot(today));
  const have = new Set(await listDates(blob, CANDIDATE_FOLDER));
  have.add(priceDate);
  let backfilled = 0;
  const firstScorable = history.dates[0] ? addDaysIso(history.dates[0], 7) : priceDate;
  const oldestKept = addDaysIso(priceDate, -CANDIDATE_KEEP_DAYS);
  for (const d of history.dates) {
    if (d >= priceDate || d < firstScorable || d < oldestKept || have.has(d)) continue;
    if (input.outOfTime()) {
      partial = true;
      break;
    }
    const snap = snapshotOf(d, analyzeMarket(history, input.meta, d, params), params);
    snapshots.set(d, snap);
    await blob.put(candidatePath(d), encodeSnapshot(snap));
    have.add(d);
    backfilled++;
  }

  // 2. Every snapshot day + window that has now finished and isn't counted yet.
  const stats = decodeStats(await blob.get(REVIEW_STATS_PATH));
  const done = new Set(stats.days.map((r) => `${r.d}|${r.h}`));
  const hr = historyReader(history);
  const firstHistory = history.dates[0] ?? priceDate;
  let processed = 0;
  for (const d of [...have].sort()) {
    for (const h of REVIEW_HORIZONS) {
      if (done.has(`${d}|${h}`) || addDaysIso(d, h) > priceDate || addDaysIso(d, 1) < firstHistory) continue;
      if (input.outOfTime()) {
        partial = true;
        break;
      }
      let snap = snapshots.get(d);
      if (!snap) {
        const buf = await blob.get(candidatePath(d));
        snap = buf ? (decodeCandidateSnapshot(buf) ?? undefined) : undefined;
        if (!snap) continue;
        snapshots.set(d, snap);
      }
      stats.days.push(
        processDay(snap, hr, {
          horizon: h,
          targetPct: params.targetPct,
          perDay: params.perDay,
          perCard: params.perCard,
          threshold: params.scoreThreshold,
          current,
          processedOn: priceDate,
        }),
      );
      done.add(`${d}|${h}`);
      processed++;
    }
    snapshots.delete(d); // keep memory flat
  }
  if (processed > 0) {
    for (const h of REVIEW_HORIZONS) {
      const recs = stats.days.filter((r) => r.h === h).sort((a, c) => a.d.localeCompare(c.d));
      const drop = new Set(recs.slice(0, Math.max(0, recs.length - RECORDS_KEEP)));
      if (drop.size) stats.days = stats.days.filter((r) => !drop.has(r));
    }
    await blob.put(REVIEW_STATS_PATH, gzipSync(Buffer.from(JSON.stringify(stats))));
  }

  // 3. The day's review.
  const winners = await recentWinners(input.db, priceDate);
  const report = buildReviewReport({
    date: priceDate,
    stats,
    snapshotDates: [...have].sort(),
    targetPct: params.targetPct,
    perDay: params.perDay,
    adopted: input.adopted,
    winners,
  });
  await blob.put(reviewReportPath(priceDate), gzipSync(Buffer.from(JSON.stringify(report))));
  await prune(blob, priceDate);
  return { status: partial ? "partial" : "completed", backfilled, processed, horizon: report.horizon, suggestion: report.suggestion?.variant ?? null };
}

async function prune(blob: MiBlob, priceDate: string): Promise<void> {
  try {
    const oldSnaps = (await listDates(blob, CANDIDATE_FOLDER)).filter((d) => d < addDaysIso(priceDate, -CANDIDATE_KEEP_DAYS));
    const oldReports = (await listDates(blob, REVIEW_REPORT_FOLDER)).filter((d) => d < addDaysIso(priceDate, -REVIEW_REPORT_KEEP_DAYS));
    await blob.remove([...oldSnaps.map(candidatePath), ...oldReports.map(reviewReportPath)]);
  } catch (err) {
    console.warn("[marketIntel] couldn't prune review files", err instanceof Error ? err.message : err);
  }
}

/* ------------------------------------------------------------------ *
 * Reading reviews (admin API)
 * ------------------------------------------------------------------ */

export async function reviewDates(blob: MiBlob): Promise<string[]> {
  return listDates(blob, REVIEW_REPORT_FOLDER);
}

export async function readReview(blob: MiBlob, date: string): Promise<ReviewReport | null> {
  const buf = await blob.get(reviewReportPath(date));
  if (!buf) return null;
  try {
    const r = JSON.parse(gunzipSync(buf).toString("utf8")) as ReviewReport;
    return r && r.v === 1 ? r : null;
  } catch {
    return null;
  }
}
