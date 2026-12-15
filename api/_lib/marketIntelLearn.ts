import { gunzipSync, gzipSync } from "node:zlib";
import {
  DEFAULT_SCORE_THRESHOLD,
  PENALTY_PARTS,
  SCORE_PARTS,
  addDaysIso,
  normalizeTuning,
  type ModelTuning,
  type ScoreWeights,
} from "../../src/admin/utils/marketIntel.js";
import type { SignalValues } from "./marketIntelModel.js";

// The learning step of the Daily Review.
//
// Every graded card (a scored card on day D whose 7-, 14- or 30-day window
// has passed) becomes one example: the strength of each of the model's
// signals that day (0–1) and whether the card went on to reach the target.
// A logistic regression fitted to those examples says how much each signal
// actually raised the odds of a hit; its coefficients become a set of score
// weights in the model's own form (bonus points totalling 100, penalties of
// 0–50, and a pick threshold), so the "learned" setting is tested and adopted
// exactly like any other.
//
// Walk-forward: the learned setting for day D is fitted only on cards whose
// windows had finished before D, so its test results are what it would have
// done live. Examples are kept 120 days, one file per window
// (market-intel/review/examples-h<H>-v1.bin.gz).

export const SIGNALS = [...SCORE_PARTS, ...PENALTY_PARTS] as const;
export type Signal = (typeof SIGNALS)[number];
/** The signals that come from the price history (known for every example). */
const PRICE_SIGNALS: Signal[] = ["persistence", "breadth", "finish", "acceleration", "steadiness", "early", "manyDownDays", "longFall"];
const NF = SIGNALS.length;
const EXAMPLE_KEEP_DAYS = 120;
const MAGIC = 0x4d495831; // "MIX1"
const BYTES_PER_EXAMPLE = 2 + NF + 1 + 2;

export const examplesPath = (horizon: number) => `market-intel/review/examples-h${horizon}-v1.bin.gz`;

export interface ExampleSet {
  horizon: number;
  /** Price days (sorted as added). */
  dates: string[];
  day: number[];
  /** NF values per example, each 0–255 (signal strength × 255). */
  values: number[];
  hit: boolean[];
  /** True when the card's context (popularity, printings, Commander, reprints) was recorded. */
  ctx: boolean[];
  /** Highest price in the window vs the day's, %. */
  best: number[];
}

export const emptyExamples = (horizon: number): ExampleSet => ({ horizon, dates: [], day: [], values: [], hit: [], ctx: [], best: [] });

export function addExample(set: ExampleSet, date: string, v: SignalValues, hit: boolean, hasContext: boolean, best: number): void {
  let di = set.dates.lastIndexOf(date);
  if (di < 0) {
    set.dates.push(date);
    di = set.dates.length - 1;
  }
  set.day.push(di);
  for (const k of SIGNALS) set.values.push(Math.round(Math.max(0, Math.min(1, v[k] ?? 0)) * 255));
  set.hit.push(hit);
  set.ctx.push(hasContext);
  set.best.push(Number.isFinite(best) ? best : 0);
}

export const exampleCount = (set: ExampleSet) => set.day.length;

/** Removes a day's examples (it's being graded again) and days older than `keepFrom`. */
export function dropDays(set: ExampleSet, drop: (date: string) => boolean): ExampleSet {
  const out = emptyExamples(set.horizon);
  for (let i = 0; i < set.day.length; i++) {
    const date = set.dates[set.day[i]];
    if (drop(date)) continue;
    let di = out.dates.lastIndexOf(date);
    if (di < 0) {
      out.dates.push(date);
      di = out.dates.length - 1;
    }
    out.day.push(di);
    for (let j = 0; j < NF; j++) out.values.push(set.values[i * NF + j]);
    out.hit.push(set.hit[i]);
    out.ctx.push(set.ctx[i]);
    out.best.push(set.best[i]);
  }
  return out;
}

export const trimExamples = (set: ExampleSet, priceDate: string) => {
  const keepFrom = addDaysIso(priceDate, -EXAMPLE_KEEP_DAYS);
  return set.dates.some((d) => d < keepFrom) ? dropDays(set, (d) => d < keepFrom) : set;
};

export function encodeExamples(set: ExampleSet): Buffer {
  const n = set.day.length;
  const head = Buffer.alloc(4 + 1 + 1 + 2 + set.dates.length * 10 + 4);
  let o = head.writeUInt32BE(MAGIC, 0);
  o = head.writeUInt8(NF, o);
  o = head.writeUInt8(set.horizon, o);
  o = head.writeUInt16BE(set.dates.length, o);
  for (const d of set.dates) o += head.write(d.slice(0, 10).padEnd(10, " "), o, "ascii");
  head.writeUInt32BE(n, o);
  const body = Buffer.alloc(n * BYTES_PER_EXAMPLE);
  let b = 0;
  for (let i = 0; i < n; i++) {
    b = body.writeUInt16BE(set.day[i], b);
    for (let j = 0; j < NF; j++) b = body.writeUInt8(set.values[i * NF + j], b);
    b = body.writeUInt8((set.hit[i] ? 1 : 0) | (set.ctx[i] ? 2 : 0), b);
    b = body.writeInt16BE(Math.max(-32768, Math.min(32767, Math.round(set.best[i] * 10))), b);
  }
  return gzipSync(Buffer.concat([head, body]));
}

/** A saved file → the examples, or empty ones when it's missing or unreadable (they build up again). */
export function decodeExamples(buf: Buffer | null, horizon: number): ExampleSet {
  if (!buf) return emptyExamples(horizon);
  try {
    const raw = gunzipSync(buf);
    let o = 0;
    if (raw.readUInt32BE(o) !== MAGIC) return emptyExamples(horizon);
    o += 4;
    if (raw.readUInt8(o) !== NF) return emptyExamples(horizon); // signals changed: start again
    o += 1;
    if (raw.readUInt8(o) !== horizon) return emptyExamples(horizon);
    o += 1;
    const nd = raw.readUInt16BE(o);
    o += 2;
    const set = emptyExamples(horizon);
    for (let i = 0; i < nd; i++, o += 10) set.dates.push(raw.toString("ascii", o, o + 10));
    const n = raw.readUInt32BE(o);
    o += 4;
    if (raw.length < o + n * BYTES_PER_EXAMPLE) return emptyExamples(horizon);
    for (let i = 0; i < n; i++) {
      const di = raw.readUInt16BE(o);
      o += 2;
      if (di >= nd) return emptyExamples(horizon);
      set.day.push(di);
      for (let j = 0; j < NF; j++) set.values.push(raw.readUInt8(o++));
      const flags = raw.readUInt8(o++);
      set.hit.push((flags & 1) === 1);
      set.ctx.push((flags & 2) === 2);
      set.best.push(raw.readInt16BE(o) / 10);
      o += 2;
    }
    return set;
  } catch {
    return emptyExamples(horizon);
  }
}

/* ------------------------------------------------------------------ *
 * Logistic regression (Newton's method, L2 penalty)
 * ------------------------------------------------------------------ */

export interface LogisticFit {
  /** Intercept, then one coefficient per feature. */
  beta: number[];
  iterations: number;
  converged: boolean;
}

/** Solves A x = b (A symmetric positive definite, n small) by Gaussian elimination with partial pivoting. */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/**
 * Fits P(hit) = 1 / (1 + e^-(b0 + Σ b_j x_j)). `x` holds `m` features per
 * example (row-major). The intercept isn't penalized.
 */
export function fitLogistic(x: Float64Array, y: Uint8Array, m: number, lambda = 2, maxIter = 30): LogisticFit {
  const n = y.length;
  const p = m + 1;
  const beta = new Array<number>(p).fill(0);
  let pos = 0;
  for (let i = 0; i < n; i++) pos += y[i];
  const base = Math.min(Math.max(pos / Math.max(n, 1), 1e-4), 1 - 1e-4);
  beta[0] = Math.log(base / (1 - base));
  const row = new Float64Array(p);
  let iterations = 0;
  let converged = false;
  for (; iterations < maxIter; iterations++) {
    const g = new Array<number>(p).fill(0);
    const H: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
    for (let j = 1; j < p; j++) {
      g[j] -= lambda * beta[j];
      H[j][j] += lambda;
    }
    for (let i = 0; i < n; i++) {
      row[0] = 1;
      let z = beta[0];
      for (let j = 0; j < m; j++) {
        const v = x[i * m + j];
        row[j + 1] = v;
        z += beta[j + 1] * v;
      }
      const mu = 1 / (1 + Math.exp(-z));
      const w = Math.max(mu * (1 - mu), 1e-9);
      const r = y[i] - mu;
      for (let a = 0; a < p; a++) {
        const ra = row[a];
        if (ra === 0) continue;
        g[a] += r * ra;
        const wa = w * ra;
        const Ha = H[a];
        for (let c = a; c < p; c++) Ha[c] += wa * row[c];
      }
    }
    for (let a = 0; a < p; a++) for (let c = 0; c < a; c++) H[a][c] = H[c][a];
    const step = solve(H, g);
    if (!step) break;
    let biggest = 0;
    for (let j = 0; j < p; j++) {
      // Damped: no coefficient moves more than 5 in one step.
      const s = Math.max(-5, Math.min(5, step[j]));
      beta[j] += s;
      biggest = Math.max(biggest, Math.abs(s));
    }
    if (biggest < 1e-6) {
      converged = true;
      iterations++;
      break;
    }
  }
  return { beta, iterations, converged };
}

/* ------------------------------------------------------------------ *
 * From examples to a setting
 * ------------------------------------------------------------------ */

export interface LearnOptions {
  /** Use only examples from days on or before this (walk-forward). */
  through: string;
  minExamples: number;
  minHits: number;
  /** Carried over from the current model (the learner only sets weights and the threshold). */
  skipInSpike: boolean;
}

export interface Learned {
  tuning: ModelTuning;
  examples: number;
  hits: number;
  /** True when the card-context signals were part of the fit. */
  usedContext: boolean;
  /** Coefficients by signal (log-odds per unit of strength), for the record. */
  coefficients: Partial<Record<Signal, number>>;
}

/**
 * Fits the examples and turns the fit into score weights, or null when there
 * isn't enough data (or no signal raised the odds at all). With enough
 * examples that recorded card context, all 13 signals are fitted on those;
 * otherwise only the 8 price signals, on every example (context weights 0).
 */
export function learnTuning(set: ExampleSet, o: LearnOptions): Learned | null {
  const usable = (withCtx: boolean) => {
    const idx: number[] = [];
    let hits = 0;
    for (let i = 0; i < set.day.length; i++) {
      if (set.dates[set.day[i]] > o.through) continue;
      if (withCtx && !set.ctx[i]) continue;
      idx.push(i);
      if (set.hit[i]) hits++;
    }
    return { idx, hits };
  };
  let feats: Signal[] = [...SIGNALS];
  let pick = usable(true);
  if (pick.idx.length < o.minExamples || pick.hits < o.minHits) {
    feats = PRICE_SIGNALS;
    pick = usable(false);
  }
  const { idx, hits } = pick;
  if (idx.length < o.minExamples || hits < o.minHits || hits === idx.length) return null;

  const cols = feats.map((f) => SIGNALS.indexOf(f));
  const m = cols.length;
  const x = new Float64Array(idx.length * m);
  const y = new Uint8Array(idx.length);
  idx.forEach((i, r) => {
    for (let j = 0; j < m; j++) x[r * m + j] = set.values[i * NF + cols[j]] / 255;
    y[r] = set.hit[i] ? 1 : 0;
  });
  const fit = fitLogistic(x, y, m);
  const coef = (k: Signal) => {
    const j = feats.indexOf(k);
    return j < 0 ? 0 : fit.beta[j + 1];
  };

  const bonusTotal = SCORE_PARTS.reduce((s, k) => s + Math.max(0, coef(k)), 0);
  if (!(bonusTotal > 1e-6)) return null;
  const scale = 100 / bonusTotal; // score points per unit of log-odds
  const weights = {} as ScoreWeights;
  for (const k of SCORE_PARTS) weights[k] = Math.round(Math.max(0, coef(k)) * scale);
  for (const k of PENALTY_PARTS) weights[k] = Math.min(50, Math.round(Math.max(0, -coef(k)) * scale));

  // Pick threshold: the score at which the fitted odds of a hit are 1.5× the
  // average card's (score ≈ scale × (log-odds − intercept)).
  const baseRate = hits / idx.length;
  const pTarget = Math.min(0.95, baseRate * 1.5);
  const logitTarget = Math.log(pTarget / (1 - pTarget));
  const rawThreshold = scale * (logitTarget - fit.beta[0]);
  const threshold = Number.isFinite(rawThreshold) ? Math.round(Math.min(80, Math.max(20, rawThreshold))) : DEFAULT_SCORE_THRESHOLD;

  const coefficients: Partial<Record<Signal, number>> = {};
  for (const k of feats) coefficients[k] = Math.round(coef(k) * 1000) / 1000;
  return {
    tuning: normalizeTuning({ weights, skipInSpike: o.skipInSpike, threshold }),
    examples: idx.length,
    hits,
    usedContext: feats.length === SIGNALS.length,
    coefficients,
  };
}
