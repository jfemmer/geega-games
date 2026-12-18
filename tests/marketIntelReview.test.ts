import { describe, expect, it } from "vitest";
import type { PriceHistory } from "../api/_lib/marketIntelHistory";
import { modelParamsFrom, scoreFeatures, versionParams, type Features } from "../api/_lib/marketIntelModel";
import {
  buildReviewReport,
  historyReader,
  outcomeOf,
  processDay,
  scoreWith,
  topPicks,
  topRisers,
  type CandidateSnapshot,
  type ReviewDayRecord,
  type SnapRow,
} from "../api/_lib/marketIntelReview";
import {
  DEFAULT_MI_SETTINGS,
  DEFAULT_SCORE_WEIGHTS,
  DEFAULT_TUNING,
  SCORE_PARTS,
  addDaysIso,
  isDefaultTuning,
  normalizeTuning,
  parseAdoptedTuning,
  tuningKey,
  type AdoptedTuning,
} from "../src/admin/utils/marketIntel";
import { REVIEW_SIGNALS, TUNING_VARIANTS, describeTuning, evidenceOf, reasonsFor, variantById, wilson } from "../src/admin/utils/marketIntelReview";

// The Daily Review's pieces: tunings and the settings it tests, what a card
// actually did (from the price history), one day's results, and the report's
// rules — above all, when a different setting counts as proven better.

const D = "2026-12-01";
const id = (n: number) => `cccccccc-0000-4000-8000-${n.toString().padStart(12, "0")}`;

function history(days: number, series: { id: string; kind?: number; prices: (number | null)[] }[]): PriceHistory {
  const dates = Array.from({ length: days }, (_, i) => addDaysIso(D, i));
  const ids = [...new Set(series.map((s) => s.id))];
  const data = new Int32Array(ids.length * 3 * days);
  for (const s of series) {
    const row = ids.indexOf(s.id);
    s.prices.forEach((p, i) => (data[(row * 3 + (s.kind ?? 0)) * days + i] = p ?? 0));
  }
  return { dates, ids, index: new Map(ids.map((x, i) => [x, i])), data };
}

function row(n: number, f: Partial<{ c1: number; c3: number; c7: number; c30: number | null; up7: number; down7: number; vol14: number; b: number; fr: 0 | 1; c: number; o: string; r: string }> = {}): SnapRow {
  return {
    id: id(n),
    k: 0,
    o: f.o ?? `oracle-${n}`,
    n: `Card ${n}`,
    s: "TST",
    cn: String(n),
    r: f.r ?? "rare",
    c: f.c ?? 1000,
    f: [f.c1 ?? 1, f.c3 ?? 6, f.c7 ?? 12, null, f.c30 ?? null, f.up7 ?? 4, f.down7 ?? 1, 3, f.vol14 ?? 1],
    b: f.b ?? 0,
    fr: f.fr ?? 0,
  };
}

describe("tunings and the settings the review tests", () => {
  it("keeps the original weights summing to 100, and identifies a tuning by its weights", () => {
    expect(normalizeTuning(DEFAULT_TUNING)).toEqual(DEFAULT_TUNING);
    expect(isDefaultTuning(null)).toBe(true);
    expect(isDefaultTuning(normalizeTuning({ ...DEFAULT_TUNING }))).toBe(true);
    expect(tuningKey(DEFAULT_TUNING)).toBe("25/20/10/15/15/15/10/5/0");
  });

  it("doubles or drops one signal and rescales the rest to 100", () => {
    const up = variantById("breadth_up")!.apply(DEFAULT_TUNING);
    const total = SCORE_PARTS.reduce((n, k) => n + up.weights[k], 0);
    expect(total).toBeCloseTo(100, 0);
    expect(up.weights.breadth).toBeCloseTo((40 * 100) / 120, 1);
    expect(up.weights.persistence).toBeLessThan(25);
    const off = variantById("breadth_off")!.apply(DEFAULT_TUNING);
    expect(off.weights.breadth).toBe(0);
    expect(off.weights.persistence).toBeCloseTo(31.3, 1);
    expect(variantById("skip_spikes")!.apply(DEFAULT_TUNING).skipInSpike).toBe(true);
    expect(variantById("penalty_up")!.apply(DEFAULT_TUNING).weights).toMatchObject({ manyDownDays: 20, longFall: 10 });
    expect(new Set(TUNING_VARIANTS.map((v) => v.id)).size).toBe(TUNING_VARIANTS.length);
    expect(describeTuning(up)[0]).toMatch(/^Rising day after day: 21 points \(was 25\)$/);
  });

  it("reads an adopted tuning back only when it's well formed", () => {
    const adopted: AdoptedTuning = {
      tuning: variantById("breadth_up")!.apply(DEFAULT_TUNING),
      variant: "breadth_up",
      label: "More weight on other printings rising",
      adoptedAt: "2026-12-20T16:00:00.000Z",
      reviewDate: "2026-12-20",
      evidence: { horizon: 14, days: 12, picks: 240, hits: 48, currentPicks: 240, currentHits: 12, pValue: 0.001 },
    };
    expect(parseAdoptedTuning(JSON.parse(JSON.stringify(adopted)))).toEqual(adopted);
    expect(parseAdoptedTuning(null)).toBeNull();
    expect(parseAdoptedTuning({ tuning: { weights: { ...DEFAULT_SCORE_WEIGHTS, breadth: -5 } } })).toBeNull();
    expect(parseAdoptedTuning({ tuning: {} })).toBeNull();
  });

  it("leaves the model version alone until weights are adopted, then records them", () => {
    const original = modelParamsFrom(DEFAULT_MI_SETTINGS);
    expect(original).not.toHaveProperty("weights");
    expect(Object.keys(versionParams(original).model).sort()).toEqual(
      [
        "cardWideRisePct",
        "cooldownDays",
        "maxJumpPct",
        "minPriceCents",
        "minRisePct",
        "perCard",
        "perDay",
        "scoreThreshold",
        "spikeJumpPct",
        "spikeThreeDayPct",
        "spikeWeekPct",
        "targetPct",
        "thinMaxMoves",
        "watchThreshold",
        "windowDays",
      ].sort(),
    );
    const tuned = modelParamsFrom({
      ...DEFAULT_MI_SETTINGS,
      modelTuning: { tuning: { ...variantById("skip_spikes")!.apply(DEFAULT_TUNING) }, variant: "skip_spikes", label: "x", adoptedAt: "", reviewDate: "", evidence: { horizon: 0, days: 0, picks: 0, hits: 0, currentPicks: 0, currentHits: 0, pValue: 0 } },
    });
    expect(tuned.weights).toEqual(DEFAULT_SCORE_WEIGHTS);
    expect(tuned.skipInSpike).toBe(true);
    // An "adopted" tuning that's really the original changes nothing.
    expect(modelParamsFrom({ ...DEFAULT_MI_SETTINGS, modelTuning: { ...tuned as never, tuning: DEFAULT_TUNING } as AdoptedTuning })).not.toHaveProperty("weights");
  });

  it("scores exactly as before with the original weights", () => {
    const f: Features = { c1: 1.2, c3: 9, c7: 18, c14: 20, c30: -30, up7: 5, down7: 3, jump7: 4, vol14: 2.1, days: 20 };
    const ctx = { otherPrintingsRising: 2, otherFinishRising: true };
    const a = scoreFeatures(f, ctx, { minRisePct: 5 });
    const b = scoreFeatures(f, ctx, { minRisePct: 5, weights: DEFAULT_SCORE_WEIGHTS });
    expect(a).toEqual(b);
    // 20.83 + 13.33 + 10 + 7.5 + 15 + 15 − 15
    expect(a!.score).toBeCloseTo(66.67, 1);
  });
});

describe("what a card actually did", () => {
  // Day 0 $10.00 → day 1 $10.50 → day 2 missing → day 3 $12.50 …
  const h = history(12, [
    { id: id(1), prices: [1000, 1050, null, 1250, 1300, 1280, 1250, 1240, 1200, 1100, 1000, 1000] },
    // Spikes to $13 on day 5 only (not a checkpoint), back to $11 by day 7.
    { id: id(2), prices: [1000, 1010, 1020, 1030, 1100, 1300, 1150, 1100, 1100, 1100, 1100, 1100] },
    { id: id(3), prices: [1000, null, null, null, null, null, null, null, null, null, null, null] },
  ]);
  const hr = historyReader(h);

  it("hits at a checkpoint, using the next priced day for a missed one", () => {
    // Day 2 is missing: its checkpoint uses day 3's $12.50 ≥ the $12.00 target.
    expect(outcomeOf(hr, 0, 0, 1000, D, 7, 20)).toEqual({ hit: true, best: 30 });
    expect(outcomeOf(hr, 0, 0, 1000, D, 1, 20)).toEqual({ hit: false, best: 5 });
  });

  it("only counts checkpoints, like the predictions do — but reports the best price in between", () => {
    expect(outcomeOf(hr, 1, 0, 1000, D, 7, 20)).toEqual({ hit: false, best: 30 });
  });

  it("is unknown when the card has no price in the window", () => {
    expect(outcomeOf(hr, 2, 0, 1000, D, 7, 20)).toBeNull();
  });
});

describe("one day's results", () => {
  // Three printings of a strong card (same oracle), a weak card, and a card already spiking.
  const rows = [
    row(1, { c7: 20, c3: 12, up7: 6, b: 3, fr: 1, o: "strong", c: 1000 }),
    row(2, { c7: 20, c3: 12, up7: 6, b: 3, fr: 1, o: "strong", c: 900 }),
    row(3, { c7: 20, c3: 12, up7: 6, b: 3, fr: 0, o: "strong", c: 800 }),
    row(4, { c7: 8, c3: 2, up7: 2, b: 0, vol14: 3, c: 1500 }),
    row(5, { c7: 60, c3: 30, up7: 5, vol14: 5, c: 2000 }),
  ];
  const snap: CandidateSnapshot = { v: 1, date: D, minPriceCents: 500, rows };
  const flat = (p: number) => Array.from({ length: 12 }, () => p);
  const h = history(12, [
    { id: id(1), prices: [1000, 1100, 1250, ...flat(1250).slice(3)] }, // hits
    { id: id(2), prices: flat(900) },
    { id: id(3), prices: [800, 900, 1000, ...flat(1100).slice(3)] }, // hits, +37.5%
    { id: id(4), prices: [1500, 1600, 1900, ...flat(2000).slice(3)] }, // hits big, ranked low
    { id: id(5), prices: [2000, 2100, 2200, ...flat(2300).slice(3)] },
  ]);
  const opts = { horizon: 7 as const, targetPct: 20, perDay: 2, perCard: 2, current: DEFAULT_TUNING, processedOn: addDaysIso(D, 7) };

  it("picks like the live model: by score, threshold, at most 2 printings of a card", () => {
    expect(scoreWith(rows[3], DEFAULT_TUNING)!).toBeLessThan(55);
    const picks = topPicks(rows, DEFAULT_TUNING, { perDay: 4, perCard: 2 });
    expect(picks.map((i) => rows[i].id)).toEqual([id(1), id(2), id(5)]); // card 3 is a third printing
    expect(topPicks(rows, normalizeTuning({ ...DEFAULT_TUNING, skipInSpike: true }), { perDay: 4, perCard: 2 })).not.toContain(4);
    expect(topRisers(rows, { perDay: 2, perCard: 2 }).map((i) => rows[i].id)).toEqual([id(5), id(1)]);
  });

  it("counts every scored card, each signal, the picks under each setting, and the misses", () => {
    const rec = processDay(snap, historyReader(h), opts);
    expect(rec).toMatchObject({ d: D, h: 7, t: tuningKey(DEFAULT_TUNING) });
    expect(rec.rising.slice(0, 2)).toEqual([5, 3]);
    expect(rec.b["breadth:3"].slice(0, 2)).toEqual([3, 2]);
    expect(rec.b["breadth:0"].slice(0, 2)).toEqual([2, 1]);
    expect(rec.b["stage:in_spike"].slice(0, 2)).toEqual([1, 0]);
    expect(rec.v.current.slice(0, 2)).toEqual([2, 1]); // cards 1 and 2
    expect(rec.v.momentum.slice(0, 2)).toEqual([2, 1]); // cards 5 and 1
    expect(Object.keys(rec.v)).toEqual(expect.arrayContaining(["breadth_up", "breadth_off", "skip_spikes", "penalty_up"]));
    // Card 4 (+33%) and card 3 (+37.5%) hit but weren't picked.
    expect(rec.m.map((m) => m.id)).toEqual([id(3), id(4)]);
    expect(rec.m[1]).toMatchObject({ n: "Card 4", cn: "4", best: 33.33 });
    expect(rec.m[1].rank).toBe(5);
    expect(rec.all).toEqual([0, 0]); // no week of history before day 0 here
  });

  it("explains a card in a few words", () => {
    expect(reasonsFor({ breadth: 3, finishRising: true, up7: 6, c7: 20, c3: 12, vol14: 1, down7: 0 })).toEqual([
      "3 other printings rising",
      "other finish rising too",
      "up 6 of the last 7 days",
      "smooth climb",
    ]);
  });

  it("groups by signal for every bucket it defines", () => {
    for (const sig of REVIEW_SIGNALS) {
      const bucket = sig.of({ c1: 1, c3: 6, c7: 12, c30: 5, up7: 4, down7: 1, vol14: 1, breadth: 1, finishRising: false, cents: 1200, rarity: "rare", finish: "foil", stage: "pre_spike" });
      if (bucket != null) expect(sig.buckets.map((b) => b.id)).toContain(bucket);
    }
  });
});

describe("the report", () => {
  const key = tuningKey(DEFAULT_TUNING);
  const day = (i: number) => addDaysIso("2026-12-01", i);

  /** A finished day at 7 days: the current model 1 hit in 20, "breadth_up" `bu` in 20. */
  function rec(i: number, bu: number, extra: Partial<ReviewDayRecord> = {}): ReviewDayRecord {
    return {
      d: day(i),
      h: 7,
      t: key,
      at: day(i + 7),
      all: [29_000, 580],
      rising: [1700, 85, 1700 * 4],
      b: { "breadth:3": [30, 5, 300], "breadth:0": [90, 2, 90], "rarity:mythic": [25, 1, 50] },
      sb: { "85+": [40, 6], "lt45": [600, 18] },
      v: { current: [20, 1, 100], momentum: [20, 1, 80], breadth_up: [20, bu, 200], persistence_off: [20, 0, 20], early_up: [20, 1, 100] },
      m: i === 11 ? [{ id: id(9), k: 0, n: "Missed One", s: "TST", cn: "9", c: 700, best: 64, score: 41, rank: 210, why: ["2 other printings rising"] }] : [],
      ...extra,
    };
  }
  const input = (days: ReviewDayRecord[], adopted: AdoptedTuning | null = null) => ({
    date: day(20),
    stats: { v: 1 as const, days },
    snapshotDates: Array.from({ length: 21 }, (_, i) => day(i)),
    targetPct: 20,
    perDay: 20,
    adopted,
    winners: [],
  });

  it("before any finished day: says when results start", () => {
    const r = buildReviewReport({ ...input([]), snapshotDates: [day(0)] });
    expect(r.horizon).toBeNull();
    expect(r.lessons[0]).toMatch(/first results arrive Dec 8/);
    expect(r.upcoming).toEqual(["7-day results start Dec 8.", "14-day results start Dec 15.", "30-day results start Dec 31."]);
  });

  it("compares the groups, ranks the signals, and suggests a setting once it's proven", () => {
    const r = buildReviewReport(input(Array.from({ length: 12 }, (_, i) => rec(i, 4))));
    expect(r.horizon).toBe(7);
    expect(r.days).toBe(12);
    expect(r.groups.map((g) => [g.id, g.n, g.hits])).toEqual([
      ["all", 348_000, 6960],
      ["rising", 20_400, 1020],
      ["momentum", 240, 12],
      ["model", 240, 12],
    ]);
    const breadth3 = r.signals.find((s) => s.signal === "breadth" && s.bucket === "3")!;
    expect(breadth3).toMatchObject({ n: 360, hits: 60, evidence: "strong" });
    expect(breadth3.lift).toBeCloseTo(3.33, 1);
    expect(breadth3.sentence).toMatch(/^Cards with 3 or more other printings rising reached \+20% 3\.3× as often/);
    expect(r.signals.find((s) => s.signal === "breadth" && s.bucket === "0")!.evidence).toBe("strong");
    expect(r.calibration.find((c) => c.band === "85+")).toMatchObject({ n: 480, hits: 72 });
    const status = Object.fromEntries(r.variants.map((v) => [v.id, v.status]));
    expect(status).toEqual({ breadth_up: "proven", early_up: "same", persistence_off: "worse" });
    expect(r.suggestion).toMatchObject({ variant: "breadth_up", horizon: 7, days: 12, picks: 240, hits: 48, currentPicks: 240, currentHits: 12 });
    expect(r.suggestion!.tuning).toEqual(variantById("breadth_up")!.apply(DEFAULT_TUNING));
    expect(r.misses[0]).toMatchObject({ cardName: "Missed One", bestPct: 64, rank: 210, collectorNumber: "9" });
    expect(r.trend.reduce((n, w) => n + w.picks, 0)).toBe(240);
    expect(r.lessons.at(-1)).toMatch(/^Suggested change: more weight on other printings rising/);
  });

  it("won't suggest on too few picks, or when it only won in one half of the days", () => {
    const few = buildReviewReport(input(Array.from({ length: 6 }, (_, i) => rec(i, 4))));
    expect(few.variants.find((v) => v.id === "breadth_up")!.status).toBe("testing");
    expect(few.suggestion).toBeNull();
    // Way ahead early on, behind lately.
    const fading = buildReviewReport(input(Array.from({ length: 12 }, (_, i) => rec(i, i < 6 ? 9 : 0))));
    const v = fading.variants.find((x) => x.id === "breadth_up")!;
    expect(v.olderBetter).toBe(true);
    expect(v.newerBetter).toBe(false);
    expect(v.status).not.toBe("proven");
    expect(fading.suggestion).toBeNull();
  });

  it("starts the comparison over after a change, while signals keep every day", () => {
    const adopted: AdoptedTuning = {
      tuning: variantById("breadth_up")!.apply(DEFAULT_TUNING),
      variant: "breadth_up",
      label: "More weight on other printings rising",
      adoptedAt: `${day(18)}T16:00:00.000Z`,
      reviewDate: day(18),
      evidence: { horizon: 7, days: 12, picks: 240, hits: 48, currentPicks: 240, currentHits: 12, pValue: 0.001 },
    };
    const r = buildReviewReport(input(Array.from({ length: 12 }, (_, i) => rec(i, 4)), adopted));
    expect(r.horizon).toBeNull();
    expect(r.current).toMatchObject({ label: "More weight on other printings rising", variant: "breadth_up" });
    expect(r.upcoming[0]).toBe("7-day results start Dec 26.");
  });

  it("knows strong evidence from noise", () => {
    expect(evidenceOf(60, 360, 0.05)).toBe("strong");
    expect(evidenceOf(3, 30, 0.05)).toBe("early");
    expect(evidenceOf(4, 50, 0.05)).toBe("some");
    const w = wilson(10, 100);
    expect(w.low).toBeGreaterThan(0.05);
    expect(w.high).toBeLessThan(0.18);
  });
});
