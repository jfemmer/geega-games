import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { PGlite } from "@electric-sql/pglite";
import { HISTORY_PATH, readReport, runMarketIntel, type MiBlob, type MiDb } from "../api/_lib/marketIntel";
import { decodeHistory } from "../api/_lib/marketIntelHistory";
import { decodeExamples, examplesPath } from "../api/_lib/marketIntelLearn";
import { SnapshotBuilder, type Prices } from "../api/_lib/priceWatchCompare";
import { accuracyView, inventoryView, overviewView, portfolioView, predictionsView, resultsView, reviewView, settingsView, trendsView } from "../api/_lib/marketIntelViews";
import { addDaysIso } from "../src/admin/utils/marketIntel";

// The daily Market Intelligence job end to end, day after day, against the
// real migration in PGlite, an in-memory Storage, and stubbed Scryfall and
// Card Kingdom: the first run builds the history from the price alerts'
// daily files, predictions are recorded once per day, checkpoints and
// simulated exits follow on later days, failures are recorded and retried,
// a failed purchase-price lookup is retried alone, and the admin views read
// it all back.

const MIGRATION = ["20261209210000_market_intelligence.sql", "20261210180000_market_intel_results_sort.sql", "20261210200000_market_intel_review.sql", "20261215120000_market_intel_self_tuning.sql"]
  .map((f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), "utf8"))
  .join("\n");
const STANDINS = `
create role anon; create role authenticated; create role service_role;
create schema auth; create table auth.users (id uuid primary key);
create type public.card_condition as enum ('NM','LP','MP','HP','DMG');
create type public.card_finish as enum ('nonfoil','foil','etched','surge');
create type public.inventory_status as enum ('active','reserved','archived');
create table public.inventory_items (
  id uuid primary key default gen_random_uuid(), scryfall_id uuid, card_name text not null, set_code text, set_name text,
  collector_number text, image_url text, condition public.card_condition not null default 'NM',
  finish public.card_finish not null default 'nonfoil', quantity integer not null default 0, price_cents integer,
  cost_cents integer, status public.inventory_status not null default 'active'
);`;

const D0 = "2026-12-10";
const day = (i: number) => addDaysIso(D0, i);
const id = (n: number) => `dddddddd-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const ORACLE_A = "eeeeeeee-0000-4000-8000-000000000001";

// oxlint-disable-next-line typescript/no-explicit-any
type Row = Record<string, any>;
let pg: PGlite;
let now = D0;

const db: MiDb = {
  async rpc<T>(fn: string, p: Record<string, unknown>): Promise<T> {
    await pg.exec(`set mi.today = '${now}'`);
    const res = await pg.query<{ r: T }>(`select public.${fn}($1::jsonb) as r`, [JSON.stringify(p)]);
    return res.rows[0].r;
  },
};

const files = new Map<string, Buffer>();
const blob: MiBlob = {
  async get(path) {
    return files.get(path) ?? null;
  },
  async put(path, data) {
    files.set(path, Buffer.from(data));
  },
  async list(folder) {
    const prefix = `${folder}/`;
    return [...files.keys()].filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/")).map((k) => k.slice(prefix.length));
  },
  async remove(paths) {
    for (const p of paths) files.delete(p);
  },
};

/* ---------------------------- The market ---------------------------- */

interface Card {
  n: number;
  name: string;
  oracle: string;
  rarity: string;
  layout?: string;
  price: (i: number) => [number | null, number | null];
}

const wiggle = (n: number, i: number) => 1 + (((n * 7 + i * 13) % 5) - 2) / 400; // ±0.5%
const cards: Card[] = [
  // Three printings of one card climbing ~3% a day from day -8 (A1 also in foil).
  { n: 1, name: "Rising Star", oracle: ORACLE_A, rarity: "rare", price: (i) => [Math.round(600 * 1.03 ** (i + 8)), Math.round(1500 * 1.03 ** (i + 8))] },
  { n: 2, name: "Rising Star", oracle: ORACLE_A, rarity: "rare", price: (i) => [Math.round(700 * 1.03 ** (i + 8)), null] },
  { n: 3, name: "Rising Star", oracle: ORACLE_A, rarity: "rare", price: (i) => [Math.round(450 * 1.03 ** (i + 8)), null] },
  // A card that trades every day (its price ticks up and down) spiking two days
  // before day 0, fading after: a real spike, which momentum chases.
  {
    n: 4,
    name: "Spiky",
    oracle: "eeeeeeee-0000-4000-8000-000000000004",
    rarity: "mythic",
    price: (i) => [(i < -2 ? 1000 : i <= 0 ? 1700 : Math.max(1100, 1700 - i * 80)) + (Math.abs(i) % 2) * 15, null],
  },
  // An $80 card climbing 4.5% a day (no other printings): pricey enough that a
  // simulated buy can take a real profit after fees.
  { n: 6, name: "Big Riser", oracle: "eeeeeeee-0000-4000-8000-000000000006", rarity: "mythic", price: (i) => [Math.round(8000 * 1.045 ** (i + 8)), null] },
  // A one-day glitch on day 0.
  { n: 5, name: "Glitchy", oracle: "eeeeeeee-0000-4000-8000-000000000005", rarity: "common", price: (i) => [i === 0 ? 4000 : 300, null] },
];
for (let n = 10; n < 70; n++) {
  const base = 220 + ((n * 97) % 3600);
  cards.push({
    n,
    name: `Filler ${n}`,
    oracle: `eeeeeeee-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
    rarity: ["common", "uncommon", "rare", "mythic"][n % 4],
    price: (i) => [Math.round(base * wiggle(n, i)), n % 3 === 0 ? Math.round(base * 2 * wiggle(n + 1, i)) : null],
  });
}
const pricesOn = (i: number) => new Map(cards.map((c) => [id(c.n), [...c.price(i), null] as Prices]));

/** Card context: Rising Star is popular in Commander, printed three times, and has a reprint announced (an unpriced printing, below). */
const CONTEXT: Record<number, Record<string, unknown>> = {
  1: { released_at: "2019-01-25", edhrec_rank: 300 },
  2: { released_at: "2021-04-23", edhrec_rank: 300 },
  3: { released_at: "2024-02-09", edhrec_rank: 300 },
  6: { released_at: "1994-04-01", reserved: true, legalities: { commander: "banned" } },
};
const ANNOUNCED_REPRINT = JSON.stringify({
  object: "card",
  id: "aaaaaaaa-0000-4000-8000-000000000007",
  oracle_id: ORACLE_A,
  name: "Rising Star",
  set: "new",
  set_name: "Next Set",
  collector_number: "7",
  rarity: "rare",
  games: ["paper"],
  released_at: "2027-02-05",
  prices: { usd: null, usd_foil: null },
});

function bulkLines(i: number, only?: number): string {
  const lines = cards
    .slice(0, only ?? cards.length)
    .map((c) => {
      const [usd, foil] = c.price(i);
      return JSON.stringify({
        object: "card",
        id: id(c.n),
        oracle_id: c.oracle,
        name: c.name,
        set: c.n < 10 ? "tst" : "fil",
        set_name: c.n < 10 ? "Test Set" : "Filler Set",
        collector_number: String(c.n),
        rarity: c.rarity,
        games: ["paper"],
        tcgplayer_id: 50_000 + c.n,
        prices: { usd: usd == null ? null : (usd / 100).toFixed(2), usd_foil: foil == null ? null : (foil / 100).toFixed(2) },
        ...CONTEXT[c.n],
      });
    });
  return [...lines, ...(only == null ? [ANNOUNCED_REPRINT] : [])].join("\n");
}

let ckStatus = 200;
let tinyFile = false;
const ckCalls: string[] = [];
function fetchFor(i: number): typeof fetch {
  const date = day(i);
  return (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === "https://api.scryfall.com/bulk-data") {
      return Response.json({ data: [{ type: "default_cards", jsonl_download_uri: `https://data.scryfall.io/default-${date}.jsonl.gz`, updated_at: `${date}T09:05:00.000+00:00` }] });
    }
    if (url === `https://data.scryfall.io/default-${date}.jsonl.gz`) {
      return new Response(new Uint8Array(gzipSync(Buffer.from(`${bulkLines(i, tinyFile ? 3 : undefined)}\n`))), { status: 200 });
    }
    if (url === "https://api.cardkingdom.com/api/v2/pricelist") {
      ckCalls.push(date);
      if (ckStatus !== 200) return new Response("blocked", { status: ckStatus });
      const [usd] = cards[0].price(i);
      const body = JSON.stringify({
        meta: { base_url: "https://www.cardkingdom.com/" },
        data: [
          { id: 1, scryfall_id: id(1), url: "mtg/test-set/rising-star", name: "Rising Star", variation: "", is_foil: "false", price_retail: ((usd! + 50) / 100).toFixed(2), qty_retail: 4, condition_values: { nm_price: ((usd! + 50) / 100).toFixed(2), nm_qty: 4 } },
        ],
      });
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(body)); c.close(); } }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
}

const run = (i: number) => {
  now = day(i);
  // The test's own calendar (the job refuses predictions for a Scryfall file more than a day older than "today").
  return runMarketIntel({ trigger: "schedule", db, blob, fetchImpl: fetchFor(i), minExpectedPrintings: 10, utcToday: () => now });
};
const q = async (sql: string, params?: unknown[]) => (await pg.query<Row>(sql, params)).rows;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(STANDINS);
  await pg.exec(MIGRATION);
  await pg.query("select public.mi_save_settings($1::jsonb)", [JSON.stringify({ settings: { predictions_per_day: 3 } })]);
  await pg.query(
    "insert into public.inventory_items (scryfall_id, card_name, set_code, set_name, collector_number, finish, quantity, price_cents, cost_cents) values ($1, 'Rising Star', 'tst', 'Test Set', '1', 'nonfoil', 2, 900, 500)",
    [id(1)],
  );
  // The price alerts' daily files for the 8 days before day 0.
  for (let i = -8; i < 0; i++) {
    const b = new SnapshotBuilder();
    for (const [k, p] of pricesOn(i)) b.add(k, p);
    files.set(`daily/${day(i)}.json.gz`, b.encode(day(i), `${day(i)}T09:05:00.000Z`));
  }
});
afterAll(() => pg?.close());

describe("day 0: the first run", () => {
  let outcome: Awaited<ReturnType<typeof run>>;
  beforeAll(async () => {
    outcome = await run(0);
  });

  it("builds the history from the daily files plus today and saves it", () => {
    expect(outcome.status).toBe("completed");
    const h = decodeHistory(files.get(HISTORY_PATH)!);
    expect(h.dates).toHaveLength(9);
    expect(h.dates[0]).toBe(day(-8));
    expect(h.dates.at(-1)).toBe(day(0));
  });

  it("records the model's picks, the momentum baseline and matched controls, with a buy each", async () => {
    if (outcome.status !== "completed") throw new Error("run failed");
    expect(outcome.predictions.model).toBeGreaterThanOrEqual(1);
    expect(outcome.predictions.momentum).toBe(3);
    expect(outcome.predictions.control).toBe(outcome.predictions.model);
    const preds = await q("select strategy, scryfall_id, finish, stage, score, entry_cents, target_cents, matched_to from public.mi_predictions order by id");
    const model = preds.filter((p) => p.strategy === "model");
    expect(model.some((p) => [id(1), id(2), id(3)].includes(p.scryfall_id))).toBe(true);
    // Never the glitch, never more than 2 printings of Rising Star.
    expect(preds.some((p) => p.scryfall_id === id(5))).toBe(false);
    expect(model.filter((p) => [id(1), id(2), id(3)].includes(p.scryfall_id)).length).toBeLessThanOrEqual(2);
    const momentum = preds.filter((p) => p.strategy === "momentum");
    expect(momentum[0].scryfall_id).toBe(id(4)); // the spike: biggest 7-day rise
    expect(momentum[0].stage).toBe("in_spike");
    for (const c of preds.filter((p) => p.strategy === "control")) {
      expect(model.map((m) => m.scryfall_id)).not.toContain(c.scryfall_id);
      expect(c.matched_to).not.toBeNull();
    }
    expect((await q("select count(*)::int n from public.mi_simulated_trades where side = 'buy'"))[0].n).toBe(preds.length);
    const runRow = (await q("select status, history_days, predictions_digest, sourcing_status, printings_checked from public.mi_runs"))[0];
    expect(runRow).toMatchObject({ status: "completed", history_days: 9, sourcing_status: "completed", printings_checked: cards.length });
    expect(runRow.predictions_digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("saves the day's report: the store's card valued, trends, and Card Kingdom's price for open predictions", async () => {
    const report = (await readReport(blob, day(0)))!;
    expect(report.marks[`${id(1)}|nonfoil`]).toBe(cards[0].price(0)[0]);
    expect(report.trends.cards[0]).toMatchObject({ name: "Rising Star", printingsRising: 3 });
    expect(report.sources.cardkingdom).toMatch(/^ok/);
    expect(report.sources.tcgcsv).toBe("off");
    const pickedA1 = (await q("select 1 from public.mi_predictions where strategy='model' and scryfall_id=$1 and finish='nonfoil'", [id(1)])).length > 0;
    if (pickedA1) expect(report.sourcing[`${id(1)}|nonfoil`].ck).toMatchObject({ nmQty: 4, url: "https://www.cardkingdom.com/mtg/test-set/rising-star" });
  });

  it("does nothing more on a second run the same day", async () => {
    const again = await run(0);
    expect(again).toMatchObject({ status: "skipped", reason: "already_done" });
    expect((await q("select count(*)::int n from public.mi_runs"))[0].n).toBe(1);
  });
});

describe("the days after", () => {
  it("checks every prediction at 1, 2, 3 and 7 days, and takes profit when the target is reached", async () => {
    for (let i = 1; i <= 8; i++) {
      const o = await run(i);
      expect(o.status, `day ${i}`).toBe("completed");
    }
    const day0 = await q("select id, strategy, scryfall_id from public.mi_predictions where price_date = $1", [day(0)]);
    const evals = await q(
      "select prediction_id, array_agg(horizon_days order by horizon_days) hs from public.mi_evaluations where prediction_id = any($1) group by prediction_id",
      [day0.map((p) => p.id)],
    );
    expect(evals).toHaveLength(day0.length);
    for (const e of evals) expect(e.hs).toEqual([1, 2, 3, 7]);

    // Rising Star climbs 3% a day: +20% by day 7 → the model's pick hit its
    // target. A card this cheap needs far more than +20% to pay after fees, so it's still held.
    const a = (await q(
      "select outcome, sell_reason, net_cents, first_hit_horizon, profit_price_cents, entry_cents from public.mi_prediction_results where price_date = $1 and strategy = 'model' and scryfall_id in ($2, $3, $4)",
      [day(0), id(1), id(2), id(3)],
    ))[0];
    expect(a).toMatchObject({ outcome: "hit", sell_reason: null, first_hit_horizon: 7 });
    expect(a.profit_price_cents / a.entry_cents).toBeGreaterThan(1.3); // far beyond the +20% target
    // Big Riser (+4.5% a day, ~$114) cleared its ~35% profit price on day 7 and sold.
    const big = (await q(
      "select outcome, sell_reason, sell_date::text, net_cents from public.mi_prediction_results where price_date = $1 and strategy = 'model' and scryfall_id = $2",
      [day(0), id(6)],
    ))[0];
    expect(big).toMatchObject({ outcome: "hit", sell_reason: "take_profit", sell_date: day(7) });
    expect(big.net_cents).toBeGreaterThan(0);
    // The spike faded: momentum's spike pick hasn't hit.
    const spike = (await q("select outcome, latest_change_pct from public.mi_prediction_results where price_date = $1 and strategy = 'momentum' and scryfall_id = $2", [day(0), id(4)]))[0];
    expect(spike.outcome).toBe("pending");
    expect(Number(spike.latest_change_pct)).toBeLessThan(0);

    // A card isn't picked again by the same strategy inside the 14-day cooldown.
    const repeats = await q(
      "select strategy, scryfall_id, finish, count(*)::int n from public.mi_predictions group by 1, 2, 3 having count(*) > 1",
    );
    expect(repeats).toEqual([]);
    // Every run day recorded its digest; the history keeps growing.
    expect(decodeHistory(files.get(HISTORY_PATH)!).dates).toHaveLength(17);
    const runs = await q("select price_date::text d, status, evaluations_recorded from public.mi_runs order by price_date");
    expect(runs.every((r) => r.status === "completed")).toBe(true);
  });

  it("records a failed run and retries it on the next run", async () => {
    tinyFile = true;
    await expect(run(9)).rejects.toThrow(/only 3 priced/);
    const failed = (await q("select status, error, attempts from public.mi_runs where price_date = $1", [day(9)]))[0];
    expect(failed).toMatchObject({ status: "failed", attempts: 1 });
    expect(failed.error).toMatch(/only 3 priced/);
    tinyFile = false;
    expect((await run(9)).status).toBe("completed");
    expect((await q("select status, attempts, error from public.mi_runs where price_date = $1", [day(9)]))[0]).toEqual({ status: "completed", attempts: 2, error: null });
  });

  it("retries only the purchase-price lookup when that's all that failed", async () => {
    ckStatus = 503;
    const first = await run(10);
    expect(first).toMatchObject({ status: "completed", sourcing: "failed" });
    const before = (await q("select count(*)::int n from public.mi_predictions where price_date = $1", [day(10)]))[0].n;
    ckStatus = 200;
    const retried = await run(10);
    expect(retried).toMatchObject({ status: "sourcing_retried", sourcing: "completed" });
    expect((await q("select count(*)::int n from public.mi_predictions where price_date = $1", [day(10)]))[0].n).toBe(before);
    expect((await q("select sourcing_status, sourcing_note from public.mi_runs where price_date = $1", [day(10)]))[0]).toEqual({ sourcing_status: "completed", sourcing_note: null });
    expect((await readReport(blob, day(10)))!.sources.cardkingdom).toMatch(/^ok/);
  });
});

describe("the daily review", () => {
  it("saved each day's scored cards, scoring the history's earlier days too", () => {
    const snaps = [...files.keys()].filter((k) => k.startsWith("market-intel/review/candidates/")).sort();
    // day -1 is the first day with a week of history before it: scored again from the history on day 0.
    expect(snaps[0]).toBe(`market-intel/review/candidates/${day(-1)}.json.gz`);
    expect(snaps.at(-1)).toBe(`market-intel/review/candidates/${day(10)}.json.gz`);
    expect(snaps).toHaveLength(12);
  });

  it("graded each day once its 7 days had passed, once", async () => {
    const stats = JSON.parse(gunzipSync(files.get("market-intel/review/stats-v1.json.gz")!).toString());
    const seven = stats.days.filter((r: Row) => r.h === 7).map((r: Row) => r.d).sort();
    expect(seven).toEqual([day(-1), day(0), day(1), day(2), day(3)]);
    expect(stats.days.filter((r: Row) => r.h !== 7)).toEqual([]);
    for (const r of stats.days) {
      expect(r.rising[0]).toBeGreaterThan(0);
      expect(r.v.current[0]).toBeGreaterThan(0);
      expect(r.v.momentum[0]).toBeGreaterThan(0);
    }
    // Rising Star climbs 3% a day: the day-0 grade counts its printings as hits.
    const d0 = stats.days.find((r: Row) => r.d === day(0) && r.h === 7);
    expect(d0.rising[1]).toBeGreaterThan(0);
    const runs = await q("select price_date::text d, stats -> 'review' as review from public.mi_runs order by price_date");
    expect(runs[0].review).toMatchObject({ status: "completed", backfilled: 1, processed: 0 });
    expect(runs.find((r) => r.d === day(6))!.review).toMatchObject({ status: "completed", processed: 1 }); // day -1's 7 days
    expect(runs.find((r) => r.d === day(7))!.review).toMatchObject({ status: "completed", processed: 1 }); // day 0's
    expect(runs.every((r) => r.review.status === "completed")).toBe(true);
    // Far too few cards to learn from yet; nothing changed by itself.
    expect(runs.at(-1)!.review).toMatchObject({ learned: 0 });
    expect(runs.every((r) => r.review.autoChange == null)).toBe(true);
  });

  it("records what it knew about each card, and keeps every graded card to learn from", async () => {
    const snap = JSON.parse(gunzipSync(files.get(`market-intel/review/candidates/${day(10)}.json.gz`)!).toString());
    const star = snap.rows.find((r: Row) => r.id === id(1));
    // EDHREC 300, 3 printings so far, not reserved, legal, a reprint announced, none in the last 60 days.
    expect(star.x).toEqual([300, 3, 0, 0, 1, 0]);
    const examples = decodeExamples(files.get(examplesPath(7)) ?? null, 7);
    expect(examples.dates.sort()).toEqual([day(-1), day(0), day(1), day(2), day(3)]);
    const stats = JSON.parse(gunzipSync(files.get("market-intel/review/stats-v1.json.gz")!).toString());
    const graded = stats.days.filter((r: Row) => r.h === 7).reduce((n: number, r: Row) => n + r.rising[0], 0);
    expect(examples.day).toHaveLength(graded);
    // The predictions keep it too (the model's version is unchanged: the new signals weigh nothing yet).
    const [p] = await q("select features from public.mi_predictions where strategy = 'model' and scryfall_id = $1 order by id desc limit 1", [id(1)]);
    expect(p.features).toMatchObject({ edhrecRank: 300, printings: 3, reprintSoon: 1, recentReprint: 0 });
    expect(p.features).not.toHaveProperty("sDemand");
    expect((await q("select count(*)::int n from public.mi_model_versions where strategy = 'model'"))[0].n).toBe(1);
  });

  it("writes the day's review and serves it", async () => {
    const v = await reviewView({ db, blob }, {});
    expect(v.date).toBe(day(10));
    expect(v.dates[0]).toBe(day(10));
    const r = v.report!;
    expect(r).toMatchObject({ date: day(10), horizon: 7, days: 5, perDay: 3, targetPct: 20 });
    expect(r.groups.map((g) => g.id)).toEqual(["all", "rising", "momentum", "model"]);
    expect(r.groups.find((g) => g.id === "model")!.n).toBeGreaterThan(0);
    expect(r.variants.length).toBeGreaterThan(5);
    expect(r.variants.every((x) => x.status === "testing")).toBe(true); // far fewer than 200 picks
    expect(r.suggestion).toBeNull();
    expect(r.upcoming).toEqual(["14-day results start Dec 23.", "30-day results start Jan 8."]);
    expect(r.winners.some((w) => w.cardName === "Rising Star" || w.cardName === "Big Riser")).toBe(true);
    expect(r.lessons[0]).toMatch(/^Over 5 days of 7-day results, the model's top 3 a day reached \+20%/);
    expect(r.selfTuning).toMatchObject({ on: true, lastChange: null, nextPossible: null });
    expect(r.learned).toBeNull();
    expect(r.learning).toMatchObject({ horizon: 7, needExamples: 3000 });
    expect(r.current.threshold).toBe(55);
    // An older review stays readable.
    expect((await reviewView({ db, blob }, { date: day(5) })).report!.date).toBe(day(5));
  });
});

describe("the admin views", () => {
  const ctx = { db, blob };

  it("overview", async () => {
    const o = await overviewView(ctx);
    expect(o.priceDate).toBe(day(10));
    expect(o.runs[0].priceDate).toBe(day(10));
    expect(o.openModelPredictions).toBeGreaterThan(0);
    expect(o.portfolio.map((s) => s.strategy).sort()).toEqual(["control", "model", "momentum"]);
    expect(o.accuracy.byHorizon.some((b) => b.strategy === "model" && b.horizonDays === 1)).toBe(true);
  });

  it("predictions, with stock and buying math", async () => {
    const p = await predictionsView(ctx);
    expect(p.rows.length).toBeGreaterThan(0);
    expect(p.rows.every((r) => r.strategy === "model")).toBe(true);
    expect(p.rows.every((r) => typeof r.maxBuyCents === "number")).toBe(true);
  });

  it("trends", async () => {
    const t = await trendsView(ctx);
    expect(t.priceDate).toBe(day(10));
    expect(t.historyDays).toBeGreaterThan(9);
  });

  it("results, filtered", async () => {
    const r = await resultsView(ctx, { strategy: "model", outcome: "hit" });
    expect(r.rows.every((x) => x.outcome === "hit")).toBe(true);
    expect(r.total).toBeGreaterThanOrEqual(1);
    expect((await resultsView(ctx, { strategy: "bogus", limit: "9999" })).filters).toMatchObject({ strategy: "model", limit: 500 });
  });

  it("inventory opportunities", async () => {
    const v = await inventoryView(ctx);
    expect(v.opportunities.length).toBeGreaterThan(0);
    for (const o of v.owned) {
      expect(o.quantity).toBeGreaterThan(0);
      expect(o.advice).not.toBeNull();
    }
  });

  it("portfolio and accuracy", async () => {
    const pf = await portfolioView(ctx, { strategy: "model", status: "closed" });
    expect(pf.positions.every((p) => p.strategy === "model" && p.sellDate != null)).toBe(true);
    expect(pf.positions.some((p) => (p.netCents ?? 0) > 0)).toBe(true);
    const a = await accuracyView(ctx);
    expect(a.comparisons.find((c) => c.horizonDays === 1)?.vsControl?.enoughData).toBe(false);
  });

  it("settings", async () => {
    const s = await settingsView(ctx);
    expect(s.settings.predictionsPerDay).toBe(3);
    expect(s.versions.map((v) => v.strategy).sort()).toEqual(["control", "model", "momentum"]);
  });

  it("keeps the report files to the last two weeks", async () => {
    expect([...files.keys()].filter((k) => k.startsWith("market-intel/reports/"))).toHaveLength(11);
    const report = JSON.parse(gunzipSync(files.get(`market-intel/reports/${day(10)}.json.gz`)!).toString());
    expect(report.v).toBe(1);
  });
});
