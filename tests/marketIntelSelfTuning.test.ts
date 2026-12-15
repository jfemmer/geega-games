import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { MiBlob, MiDb } from "../api/_lib/marketIntel";
import type { PriceHistory } from "../api/_lib/marketIntelHistory";
import {
  addRelease,
  contextFor,
  modelParamsFrom,
  parseBulkLine,
  parseMarketLine,
  scoreFeatures,
  signalValues,
  type CardContext,
  type Features,
  type OracleReleases,
  type PrintingMeta,
  type SignalValues,
} from "../api/_lib/marketIntelModel";
import {
  SIGNALS,
  addExample,
  decodeExamples,
  emptyExamples,
  encodeExamples,
  examplesPath,
  fitLogistic,
  learnTuning,
  trimExamples,
} from "../api/_lib/marketIntelLearn";
import {
  REVIEW_CHANGES_PATH,
  REVIEW_STATS_PATH,
  blockedKeysOf,
  buildReviewReport,
  contextOf,
  factsOf,
  historyReader,
  processDay,
  readChanges,
  readReview,
  runReview,
  type CandidateSnapshot,
  type ReviewDayRecord,
  type SnapRow,
} from "../api/_lib/marketIntelReview";
import {
  DEFAULT_MI_SETTINGS,
  DEFAULT_SCORE_WEIGHTS,
  DEFAULT_TUNING,
  addDaysIso,
  isDefaultTuning,
  normalizeTuning,
  parseAdoptedTuning,
  tuningKey,
  type AdoptedTuning,
  type ModelTuning,
} from "../src/admin/utils/marketIntel";
import { REVIEW_SIGNALS, describeTuning, diffTuning, variantById, type ReviewChange } from "../src/admin/utils/marketIntelReview";

// Self-tuning: what the model knows about a card besides its price, the
// learning step (examples → a fitted setting), and the daily step adopting
// proven settings and undoing worse ones by itself — with its guardrails.

const id = (n: number) => `dddddddd-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const D = "2026-12-01";
const day = (i: number) => addDaysIso(D, i);

/** Deterministic random numbers (mulberry32). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("what the model knows about a card besides its price", () => {
  const line = (o: Record<string, unknown>) =>
    JSON.stringify({
      object: "card",
      id: id(1),
      oracle_id: "oracle-a",
      name: "Grim Tutor",
      set: "m21",
      set_name: "Core Set 2021",
      collector_number: "103",
      rarity: "mythic",
      games: ["paper"],
      layout: "normal",
      released_at: "2020-07-03",
      legalities: { commander: "legal" },
      reserved: false,
      edhrec_rank: 120,
      prices: { usd: "21.50", usd_foil: null, usd_etched: null },
      ...o,
    }) + ",";

  it("reads popularity, Commander status, the Reserved List and the release date", () => {
    const p = parseBulkLine(line({}))!;
    expect(p.meta).toMatchObject({ released: "2020-07-03", commanderBanned: false, reserved: false, edhrecRank: 120 });
    expect(p.prices).toEqual([2150, null, null]);
    const banned = parseBulkLine(line({ legalities: { commander: "banned" }, reserved: true, edhrec_rank: undefined, released_at: "bad" }))!;
    expect(banned.meta).toMatchObject({ commanderBanned: true, reserved: true, edhrecRank: null, released: null });
  });

  it("keeps an unpriced printing (an announced reprint) for its release date, but never prices it", () => {
    const upcoming = line({ id: id(2), released_at: "2027-01-23", prices: { usd: null, usd_foil: null, usd_etched: null } });
    expect(parseBulkLine(upcoming)!.prices).toBeNull();
    expect(parseMarketLine(upcoming)).toBeNull();
    expect(parseBulkLine(line({ digital: true }))).toBeNull();
  });

  it("counts printings and spots a reprint coming or just out, as of a given day", () => {
    const releases: OracleReleases = new Map();
    const meta = (released: string, extra: Partial<PrintingMeta> = {}) =>
      ({ id: id(9), oracleId: "oracle-a", name: "x", setCode: "X", setName: null, collectorNumber: "1", rarity: "rare", tcgplayerId: null, tcgplayerEtchedId: null, predictable: true, released, ...extra }) as PrintingMeta;
    for (const r of ["2015-01-01", "2020-07-03", "2026-11-20", "2027-01-23"]) addRelease(releases, meta(r));
    addRelease(releases, meta("2026-12-01", { predictable: false })); // a token doesn't count
    const m = meta("2020-07-03", { edhrecRank: 120 });
    expect(contextFor(m, releases, "2026-12-15")).toEqual({ edhrecRank: 120, printings: 3, reserved: false, banned: false, reprintSoon: true, recentReprint: true });
    expect(contextFor(m, releases, "2026-11-01")).toMatchObject({ printings: 2, reprintSoon: true, recentReprint: false });
    expect(contextFor(m, releases, "2027-06-01")).toMatchObject({ printings: 4, reprintSoon: false, recentReprint: false });
    // A card's only printing, just released, isn't a "reprint".
    const solo: OracleReleases = new Map([["oracle-b", ["2026-12-10"]]]);
    expect(contextFor({ ...m, oracleId: "oracle-b" }, solo, "2026-12-15")).toMatchObject({ printings: 1, recentReprint: false });
  });

  it("turns them into signal strengths (0 when not known)", () => {
    const f: Features = { c1: 1, c3: 6, c7: 12, c14: 14, c30: 10, up7: 4, down7: 1, jump7: 3, vol14: 1, days: 20 };
    const ctx = { otherPrintingsRising: 0, otherFinishRising: false };
    const card = (o: Partial<CardContext>): CardContext => ({ edhrecRank: null, printings: 4, reserved: false, banned: false, reprintSoon: false, recentReprint: false, ...o });
    expect(signalValues(f, ctx, card({ edhrecRank: 1 })).demand).toBe(1);
    expect(signalValues(f, ctx, card({ edhrecRank: 31_623 })).demand).toBeCloseTo(0, 2);
    expect(signalValues(f, ctx, card({})).scarcity).toBe(0.25);
    expect(signalValues(f, ctx, card({ reserved: true })).scarcity).toBe(1);
    expect(signalValues(f, ctx, card({ banned: true, reprintSoon: true }))).toMatchObject({ banned: 1, reprintSoon: 1, recentReprint: 0 });
    expect(signalValues(f, ctx, null)).toMatchObject({ demand: 0, scarcity: 0, banned: 0, reprintSoon: 0, recentReprint: 0 });
  });

  it("changes nothing until a tuning weights them; then they count", () => {
    const f: Features = { c1: 1.2, c3: 9, c7: 18, c14: 20, c30: -30, up7: 5, down7: 3, jump7: 4, vol14: 2.1, days: 20 };
    const ctx = { otherPrintingsRising: 2, otherFinishRising: true };
    const hot: CardContext = { edhrecRank: 1, printings: 1, reserved: true, banned: true, reprintSoon: true, recentReprint: true };
    const plain = scoreFeatures(f, ctx, { minRisePct: 5 });
    expect(scoreFeatures(f, ctx, { minRisePct: 5 }, hot)).toEqual(plain);
    expect(plain!.parts).not.toHaveProperty("demand");
    const tuned = normalizeTuning({ weights: { ...DEFAULT_SCORE_WEIGHTS, demand: 25, reprintSoon: 20 }, skipInSpike: false });
    const s = scoreFeatures(f, ctx, { minRisePct: 5, weights: tuned.weights }, hot)!;
    expect(s.parts.demand).toBe(20); // 25 of 125 → 20 of 100
    expect(s.parts.penalty).toBeCloseTo(15 + 20, 5);
    expect(scoreFeatures(f, ctx, { minRisePct: 5, weights: tuned.weights }, null)!.parts.demand).toBe(0);
  });
});

describe("tunings with the new signals and a threshold", () => {
  it("keeps the original model's identity, and older saved weights still read", () => {
    expect(tuningKey(DEFAULT_TUNING)).toBe("25/20/10/15/15/15/10/5/0");
    const old = { tuning: { weights: { persistence: 25, breadth: 40, finish: 10, acceleration: 15, steadiness: 15, early: 15, manyDownDays: 10, longFall: 5 }, skipInSpike: false }, variant: "breadth_up", label: "x", adoptedAt: "", reviewDate: "", evidence: {} };
    const parsed = parseAdoptedTuning(old)!;
    expect(parsed.tuning.weights).toMatchObject({ demand: 0, scarcity: 0, banned: 0, reprintSoon: 0, recentReprint: 0 });
    expect(tuningKey(parsed.tuning)).toBe(tuningKey(variantById("breadth_up")!.apply(DEFAULT_TUNING)));
    expect(parsed).not.toHaveProperty("auto");
    expect(parsed).not.toHaveProperty("previous");
  });

  it("names new weights and a threshold in the key, and reads self-tuning's notes back", () => {
    const t = normalizeTuning({ weights: { ...DEFAULT_SCORE_WEIGHTS, demand: 25 }, skipInSpike: false, threshold: 40 });
    expect(tuningKey(t)).toMatch(/\/demand:20\/t:40$/);
    expect(normalizeTuning({ ...DEFAULT_TUNING, threshold: 55 })).not.toHaveProperty("threshold");
    expect(normalizeTuning({ ...DEFAULT_TUNING, threshold: 3 }).threshold).toBe(20);
    expect(describeTuning(t)).toEqual(expect.arrayContaining(["Popular in Commander: 20 points (was 0)", "Picks need a score of 40 (was 55)"]));
    const a = parseAdoptedTuning(JSON.parse(JSON.stringify({ tuning: t, variant: "learned", label: "L", adoptedAt: "", reviewDate: "", evidence: {}, auto: true, previous: null, previousLabel: "Original model (heuristic-v1)" })))!;
    expect(a).toMatchObject({ auto: true, previous: null, previousLabel: "Original model (heuristic-v1)" });
    expect(a.tuning).toEqual(t);
  });

  it("says exactly what a change does, biggest first", () => {
    expect(diffTuning(DEFAULT_TUNING, variantById("breadth_up")!.apply(DEFAULT_TUNING)).slice(0, 2)).toEqual([
      "Other printings rising: 20 → 33 points",
      "Rising day after day: 25 → 21 points",
    ]);
    const learned = normalizeTuning({ weights: { ...DEFAULT_SCORE_WEIGHTS, demand: 25, reprintSoon: 22, longFall: 0 }, skipInSpike: true, threshold: 60 });
    const lines = diffTuning(DEFAULT_TUNING, learned);
    expect(lines).toEqual(
      expect.arrayContaining(["Popular in Commander: 0 → 20 points", "Reprint announced: no penalty → −22", "Fell 25%+ over 30 days: −5 → no penalty"]),
    );
    expect(lines.slice(-2)).toEqual(["Score needed for a pick: 55 → 60", "Now skips cards already spiking"]);
    // Going back reads the other way round; no change, no lines.
    expect(diffTuning(learned, DEFAULT_TUNING)).toContain("Score needed for a pick: 60 → 55");
    expect(diffTuning(null, DEFAULT_TUNING)).toEqual([]);
  });

  it("uses an adopted threshold for picks (and the watchlist 20 below)", () => {
    const t = normalizeTuning({ weights: DEFAULT_SCORE_WEIGHTS, skipInSpike: false, threshold: 40 });
    const p = modelParamsFrom({ ...DEFAULT_MI_SETTINGS, modelTuning: { tuning: t, variant: "learned", label: "L", adoptedAt: "", reviewDate: "", evidence: { horizon: 7, days: 0, picks: 0, hits: 0, currentPicks: 0, currentHits: 0, pValue: 0 } } });
    expect(p).toMatchObject({ scoreThreshold: 40, watchThreshold: 20, weights: DEFAULT_SCORE_WEIGHTS });
    expect(modelParamsFrom(DEFAULT_MI_SETTINGS)).toMatchObject({ scoreThreshold: 55, watchThreshold: 35 });
  });
});

/* ------------------------------------------------------------------ */

const ZERO: SignalValues = { persistence: 0, breadth: 0, finish: 0, acceleration: 0, steadiness: 0, early: 0, demand: 0, scarcity: 0, banned: 0, manyDownDays: 0, longFall: 0, reprintSoon: 0, recentReprint: 0 };

/** `n` examples a day for `days` days: hits made likely by breadth and demand, unlikely by many down days. */
function synthetic(days: number, n: number, opts: { ctx?: boolean; seed?: number } = {}) {
  const set = emptyExamples(7);
  const rand = rng(opts.seed ?? 7);
  for (let d = 0; d < days; d++) {
    for (let i = 0; i < n; i++) {
      const v: SignalValues = { ...ZERO };
      for (const k of SIGNALS) v[k] = k === "manyDownDays" || k === "longFall" || k === "banned" || k === "reprintSoon" || k === "recentReprint" ? (rand() < 0.2 ? 1 : 0) : rand();
      const logit = -3.2 + 3 * v.breadth + 1 * v.persistence + (opts.ctx ? 2 * v.demand : 0) - 1.5 * v.manyDownDays;
      const hit = rand() < 1 / (1 + Math.exp(-logit));
      addExample(set, day(d), v, hit, opts.ctx === true, hit ? 30 : 2);
    }
  }
  return set;
}

describe("the learning step", () => {
  it("saves and reads examples back exactly (to the nearest 1/255)", () => {
    const set = synthetic(3, 50, { ctx: true });
    const back = decodeExamples(encodeExamples(set), 7);
    expect(back.dates).toEqual(set.dates);
    expect(back.values).toEqual(set.values);
    expect(back.hit).toEqual(set.hit);
    expect(back.ctx).toEqual(set.ctx);
    expect(back.best).toEqual(set.best);
    expect(decodeExamples(Buffer.from("junk"), 7).day).toHaveLength(0);
    expect(decodeExamples(encodeExamples(set), 14).day).toHaveLength(0); // wrong window: start again
    expect(examplesPath(14)).toBe("market-intel/review/examples-h14-v1.bin.gz");
    expect(trimExamples(set, addDaysIso(day(2), 120)).dates).toEqual([day(2)]);
  });

  it("recovers how much each signal raises the odds", () => {
    const set = synthetic(6, 1500, { ctx: true });
    const m = SIGNALS.length;
    const x = new Float64Array(set.day.length * m);
    const y = new Uint8Array(set.day.length);
    for (let i = 0; i < set.day.length; i++) {
      for (let j = 0; j < m; j++) x[i * m + j] = set.values[i * m + j] / 255;
      y[i] = set.hit[i] ? 1 : 0;
    }
    const fit = fitLogistic(x, y, m, 0.5);
    expect(fit.converged).toBe(true);
    const b = (k: string) => fit.beta[SIGNALS.indexOf(k as never) + 1];
    expect(b("breadth")).toBeGreaterThan(2.3);
    expect(b("breadth")).toBeLessThan(3.7);
    expect(b("demand")).toBeGreaterThan(1.3);
    expect(b("manyDownDays")).toBeLessThan(-0.9);
    expect(Math.abs(b("steadiness"))).toBeLessThan(0.5);
    expect(fit.beta[0]).toBeGreaterThan(-3.9);
    expect(fit.beta[0]).toBeLessThan(-2.5);
  });

  it("turns the fit into weights in the model's own form", () => {
    const learned = learnTuning(synthetic(6, 1500, { ctx: true }), { through: day(10), minExamples: 3000, minHits: 60, skipInSpike: false })!;
    expect(learned.usedContext).toBe(true);
    expect(learned.examples).toBe(9000);
    const w = learned.tuning.weights;
    expect(w.breadth).toBeGreaterThan(w.persistence);
    expect(w.demand).toBeGreaterThan(w.persistence);
    expect(w.breadth + w.persistence + w.finish + w.acceleration + w.steadiness + w.early + w.demand + w.scarcity + w.banned).toBeCloseTo(100, 0);
    expect(w.manyDownDays).toBeGreaterThan(15);
    expect(w.longFall).toBeLessThan(10);
    expect(learned.tuning.threshold ?? 55).toBeGreaterThanOrEqual(20);
    expect(learned.tuning.threshold ?? 55).toBeLessThanOrEqual(80);
    expect(isDefaultTuning(learned.tuning)).toBe(false);
  });

  it("learns only from days before the cutoff, and waits for enough examples", () => {
    const set = synthetic(6, 1500, { ctx: true });
    expect(learnTuning(set, { through: day(2), minExamples: 3000, minHits: 60, skipInSpike: false })!.examples).toBe(4500);
    expect(learnTuning(set, { through: day(0), minExamples: 3000, minHits: 60, skipInSpike: false })).toBeNull();
    expect(learnTuning(emptyExamples(7), { through: day(9), minExamples: 3000, minHits: 60, skipInSpike: false })).toBeNull();
  });

  it("fits price signals only until enough examples recorded the card's context", () => {
    const set = synthetic(4, 1500); // no context recorded
    const learned = learnTuning(set, { through: day(9), minExamples: 3000, minHits: 60, skipInSpike: true })!;
    expect(learned.usedContext).toBe(false);
    expect(learned.tuning.weights).toMatchObject({ demand: 0, scarcity: 0, banned: 0, reprintSoon: 0, recentReprint: 0 });
    expect(learned.tuning.skipInSpike).toBe(true); // carried over from the current model
  });
});

/* ------------------------------------------------------------------ */

function history(days: number, series: { id: string; prices: (number | null)[] }[]): PriceHistory {
  const dates = Array.from({ length: days }, (_, i) => addDaysIso(D, i));
  const ids = series.map((s) => s.id);
  const data = new Int32Array(ids.length * 3 * days);
  series.forEach((s, row) => s.prices.forEach((p, i) => (data[row * 3 * days + i] = p ?? 0)));
  return { dates, ids, index: new Map(ids.map((x, i) => [x, i])), data };
}

function snapRow(n: number, f: Partial<{ c7: number; c3: number; up7: number; b: number; c: number; x: SnapRow["x"] }> = {}): SnapRow {
  return {
    id: id(n),
    k: 0,
    o: `oracle-${n}`,
    n: `Card ${n}`,
    s: "TST",
    cn: String(n),
    r: "rare",
    c: f.c ?? 1000,
    f: [1, f.c3 ?? 6, f.c7 ?? 12, null, null, f.up7 ?? 4, 1, 3, 1],
    b: f.b ?? 0,
    fr: 0,
    ...(f.x ? { x: f.x } : {}),
  };
}

describe("one day's results, with learning", () => {
  const rows = [
    snapRow(1, { c7: 20, c3: 12, up7: 6, b: 3, x: [50, 1, 1, 0, 0, 0] }),
    snapRow(2, { c7: 20, c3: 12, up7: 6, b: 3 }),
    snapRow(3, { c7: 8, c3: 2, up7: 2, x: [25_000, 9, 0, 1, 1, 1] }),
  ];
  const snap: CandidateSnapshot = { v: 1, date: D, minPriceCents: 500, rows };
  const flat = (p: number) => Array.from({ length: 12 }, () => p);
  const h = history(12, [
    { id: id(1), prices: [1000, 1100, 1250, ...flat(1250).slice(3)] },
    { id: id(2), prices: flat(1000) },
    { id: id(3), prices: [1000, 1300, ...flat(1300).slice(2)] },
  ]);
  const base = { horizon: 7 as const, targetPct: 20, perDay: 2, perCard: 2, current: DEFAULT_TUNING, processedOn: day(7) };

  it("reads the card's context back from the snapshot, and groups by it", () => {
    expect(contextOf(rows[0])).toEqual({ edhrecRank: 50, printings: 1, reserved: true, banned: false, reprintSoon: false, recentReprint: false });
    expect(contextOf(rows[1])).toBeNull();
    const facts = factsOf(rows[2]);
    const bucket = (sig: string, f = facts) => REVIEW_SIGNALS.find((s) => s.id === sig)!.of(f);
    expect([bucket("popularity"), bucket("printings"), bucket("commanderBanned"), bucket("reprint")]).toEqual(["none", "4-9", "yes", "soon"]);
    expect(bucket("printings", factsOf(rows[0]))).toBe("reserved");
    expect(bucket("popularity", factsOf(rows[1]))).toBeNull(); // not recorded that day: not counted
  });

  it("keeps every graded card as an example, and tests the learned and previous settings", () => {
    const collect = emptyExamples(7);
    const learned = normalizeTuning({ weights: { ...DEFAULT_SCORE_WEIGHTS, demand: 30 }, skipInSpike: false, threshold: 30 });
    const previous = variantById("breadth_off")!.apply(DEFAULT_TUNING);
    const rec = processDay(snap, historyReader(h), { ...base, learned, previous, collect });
    expect(collect.day).toHaveLength(3);
    expect(collect.hit).toEqual([true, false, true]);
    expect(collect.ctx).toEqual([true, false, true]);
    expect(collect.values[SIGNALS.indexOf("scarcity")]).toBe(255); // card 1: Reserved List
    expect(Object.keys(rec.v)).toEqual(expect.arrayContaining(["learned", "previous"]));
    expect(rec.b["commanderBanned:yes"].slice(0, 2)).toEqual([1, 1]);
    // A setting identical to the current one isn't tested twice.
    const same = processDay(snap, historyReader(h), { ...base, learned: DEFAULT_TUNING, previous: DEFAULT_TUNING });
    expect(same.v).not.toHaveProperty("learned");
    expect(same.v).not.toHaveProperty("previous");
  });
});

/* ------------------------------------------------------------------ */

const KEY = tuningKey(DEFAULT_TUNING);
const BREADTH_UP = variantById("breadth_up")!.apply(DEFAULT_TUNING);

/** A finished 7-day result for day i under tuning `t`: the current model hits 1 in 20; others as given. */
function rec(i: number, v: Record<string, [number, number, number]>, t = KEY): ReviewDayRecord {
  return {
    d: day(i),
    h: 7,
    t,
    at: day(i + 7),
    all: [29_000, 580],
    rising: [1700, 85, 6800],
    b: {},
    sb: {},
    v: { current: [20, 1, 100], momentum: [20, 1, 80], ...v },
    m: [],
  };
}

function fakes(settings: { model_weights?: unknown } = {}) {
  const files = new Map<string, Buffer>();
  const saved: Record<string, unknown>[] = [];
  const blob: MiBlob = {
    get: async (p) => files.get(p) ?? null,
    put: async (p, d) => void files.set(p, Buffer.from(d)),
    list: async (folder) => [...files.keys()].filter((k) => k.startsWith(`${folder}/`)).map((k) => k.slice(folder.length + 1)),
    remove: async (paths) => paths.forEach((p) => files.delete(p)),
  };
  const row: Record<string, unknown> = { ...settings };
  const db: MiDb = {
    async rpc<T>(fn: string, p: Record<string, unknown>): Promise<T> {
      if (fn === "mi_list_predictions") return { rows: [] } as T;
      if (fn === "mi_save_settings") {
        saved.push(p);
        if ("model_weights" in p) row.model_weights = p.model_weights;
        return row as T;
      }
      throw new Error(`unexpected ${fn}`);
    },
  };
  return { files, blob, db, saved };
}

const PRICE_DATE = day(30);
const empty: PriceHistory = { dates: [], ids: [], index: new Map(), data: new Int32Array(0) };

async function review(f: ReturnType<typeof fakes>, days: ReviewDayRecord[], o: { adopted?: AdoptedTuning | null; autoTune?: boolean; changes?: ReviewChange[] } = {}) {
  f.files.set(REVIEW_STATS_PATH, gzipSync(Buffer.from(JSON.stringify({ v: 1, days }))));
  if (o.changes) f.files.set(REVIEW_CHANGES_PATH, gzipSync(Buffer.from(JSON.stringify({ v: 1, changes: o.changes }))));
  const params = modelParamsFrom({ ...DEFAULT_MI_SETTINGS, modelTuning: o.adopted ?? null });
  const result = await runReview({
    db: f.db,
    blob: f.blob,
    history: empty,
    meta: new Map(),
    priceDate: PRICE_DATE,
    cands: [],
    params,
    adopted: o.adopted ?? null,
    autoTune: o.autoTune ?? true,
    outOfTime: () => false,
  });
  return { result, report: (await readReview(f.blob, PRICE_DATE))! };
}

const proven = Array.from({ length: 12 }, (_, i) => rec(i, { breadth_up: [20, 4, 200] }));

function adoptedFrom(t: ModelTuning, extra: Partial<AdoptedTuning> = {}): AdoptedTuning {
  return {
    tuning: t,
    variant: "breadth_up",
    label: "More weight on other printings rising",
    adoptedAt: `${day(14)}T15:41:00.000Z`,
    reviewDate: day(14),
    evidence: { horizon: 7, days: 12, picks: 240, hits: 48, currentPicks: 240, currentHits: 12, pValue: 0.001 },
    auto: true,
    previous: null,
    previousLabel: "Original model (heuristic-v1)",
    ...extra,
  };
}

describe("self-tuning", () => {
  it("adopts a proven setting by itself, from the next run, and logs it", async () => {
    const f = fakes();
    const { result, report } = await review(f, proven);
    expect(result.autoChange).toBe("adopted:breadth_up");
    const saved = parseAdoptedTuning(f.saved[0].model_weights)!;
    expect(saved).toMatchObject({ variant: "breadth_up", auto: true, previous: null, previousLabel: "Original model (heuristic-v1)", reviewDate: PRICE_DATE });
    expect(saved.tuning).toEqual(BREADTH_UP);
    expect(saved.changes![0]).toBe("Other printings rising: 20 → 33 points");
    expect(f.saved[0]).not.toHaveProperty("settings"); // never touches the other settings
    const [change] = await readChanges(f.blob);
    expect(change).toMatchObject({ date: PRICE_DATE, kind: "adopted", auto: true, variant: "breadth_up", fromKey: KEY, toKey: tuningKey(BREADTH_UP), rate: 0.2, currentRate: 0.05 });
    expect(change.details).toEqual(saved.changes);
    expect(report.suggestion!.changes).toEqual(saved.changes);
    expect(report.autoChange).toEqual(change);
    expect(report.selfTuning).toEqual({ on: true, lastChange: PRICE_DATE, nextPossible: day(44) });
    expect(report.lessons[0]).toMatch(/^The model changed itself today/);
  });

  it("only suggests when it's off", async () => {
    const f = fakes();
    const { result, report } = await review(f, proven, { autoTune: false });
    expect(result.autoChange).toBeNull();
    expect(f.saved).toHaveLength(0);
    expect(report.suggestion?.variant).toBe("breadth_up");
    expect(report.selfTuning?.on).toBe(false);
  });

  it("waits 14 days after the last change before making another", async () => {
    const f = fakes();
    const last: ReviewChange = { date: day(24), kind: "adopted", auto: false, variant: "early_up", label: "x", fromKey: "a", toKey: KEY, horizon: 7, rate: null, currentRate: null };
    const { result, report } = await review(f, proven, { changes: [last] });
    expect(result.autoChange).toBeNull();
    expect(report.suggestion?.variant).toBe("breadth_up");
    expect(report.selfTuning).toEqual({ on: true, lastChange: day(24), nextPossible: day(38) });
  });

  it("won't redo a change that was undone in the last 60 days", async () => {
    const f = fakes();
    const undone: ReviewChange = { date: day(10), kind: "reset", auto: false, variant: "original", label: "Original", fromKey: tuningKey(BREADTH_UP), toKey: KEY, horizon: null, rate: null, currentRate: null };
    expect(blockedKeysOf([undone], PRICE_DATE).has(tuningKey(BREADTH_UP))).toBe(true);
    expect(blockedKeysOf([undone], addDaysIso(day(10), 61)).size).toBe(0);
    const { result, report } = await review(f, proven, { changes: [undone] });
    expect(result.autoChange).toBeNull();
    expect(report.suggestion).toBeNull();
    expect(report.lessons.join(" ")).toMatch(/proved better but was undone in the last 60 days/);
  });

  it("goes back by itself as soon as the weights it replaced prove better — with less proof, and no wait", async () => {
    const f = fakes();
    const adopted = adoptedFrom(BREADTH_UP);
    // Since the change, the original weights ("previous") hit 2 in 20 a day vs 1 in 20 — and the last change was only 2 days ago.
    const days = Array.from({ length: 12 }, (_, i) => rec(i, { previous: [20, 2, 150] }, tuningKey(BREADTH_UP)));
    const { result, report } = await review(f, days, { adopted, changes: [{ date: day(28), kind: "adopted", auto: true, variant: "breadth_up", label: adopted.label, fromKey: KEY, toKey: tuningKey(BREADTH_UP), horizon: 7, rate: 0.2, currentRate: 0.05 }] });
    expect(report.variants.find((v) => v.id === "previous")).toMatchObject({ status: "proven", label: "Go back to the original weights" });
    expect(result.autoChange).toBe("reverted:previous");
    const saved = parseAdoptedTuning(f.saved[0].model_weights)!;
    expect(isDefaultTuning(saved.tuning)).toBe(true);
    expect(saved).toMatchObject({ label: "Original model (heuristic-v1)", auto: true, previousLabel: adopted.label });
    expect(tuningKey(saved.previous!)).toBe(tuningKey(BREADTH_UP));
    const [change] = await readChanges(f.blob);
    expect(change).toMatchObject({ kind: "reverted", fromKey: tuningKey(BREADTH_UP), toKey: KEY });
    expect(change.details![0]).toBe("Other printings rising: 33 → 20 points");
    // …and the change it undid is now blocked.
    expect(blockedKeysOf(await readChanges(f.blob), PRICE_DATE).has(tuningKey(BREADTH_UP))).toBe(true);
  });

  it("doesn't count a change the database didn't save", async () => {
    const f = fakes();
    f.db.rpc = (async (fn: string) => (fn === "mi_list_predictions" ? { rows: [] } : { model_weights: null })) as MiDb["rpc"];
    const { result, report } = await review(f, proven);
    expect(result.autoChange).toBeNull();
    expect(await readChanges(f.blob)).toEqual([]);
    expect(report.autoChange).toBeNull();
  });

  it("reports how far the learning step is from starting", async () => {
    const f = fakes();
    const set = synthetic(1, 400, { ctx: true });
    f.files.set(examplesPath(7), encodeExamples(set));
    const { result, report } = await review(f, proven, { autoTune: false });
    expect(result.learned).toBe(0);
    expect(report.learned).toBeNull();
    expect(report.learning).toMatchObject({ horizon: 7, examples: 400, needExamples: 3000, needHits: 60 });
  });

  it("reports the learned setting once there's enough, and can suggest it", async () => {
    const f = fakes();
    f.files.set(examplesPath(7), encodeExamples(synthetic(4, 1500, { ctx: true })));
    const days = Array.from({ length: 12 }, (_, i) => rec(i, { learned: [20, 4, 200] }));
    const { result, report } = await review(f, days);
    expect(result.learned).toBe(6000);
    expect(report.learned).toMatchObject({ horizon: 7, examples: 6000, usedContext: true });
    expect(report.learned!.lines.length).toBeGreaterThan(0);
    expect(report.suggestion?.variant).toBe("learned");
    expect(result.autoChange).toBe("adopted:learned");
    const saved = parseAdoptedTuning(f.saved[0].model_weights)!;
    expect(saved.label).toBe("Learned from the data (Dec 31)");
    expect(tuningKey(saved.tuning)).toBe(tuningKey(report.learned!.tuning));
  });
});

describe("the report without self-tuning data (older reviews)", () => {
  it("builds as before when nothing is learned or blocked", () => {
    const r = buildReviewReport({ date: PRICE_DATE, stats: { v: 1, days: proven }, snapshotDates: [], targetPct: 20, perDay: 20, adopted: null, winners: [] });
    expect(r.suggestion?.variant).toBe("breadth_up");
    expect(r.current).toMatchObject({ label: "Original model (heuristic-v1)", threshold: 55 });
    expect(r.variants.map((v) => v.id)).not.toContain("learned");
  });
});
