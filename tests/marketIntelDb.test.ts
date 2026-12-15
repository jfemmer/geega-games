import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

// supabase/migrations/20261209210000_market_intelligence.sql in PGlite: the
// settings row, model versions, one run per price day, predictions recorded
// once per day with a database-made target and commitment, the permanent
// record (no updates, deletes or truncates), daily price paths, checkpoint
// results decided by the database, simulated trades and their money, the
// outcome view, accuracy and portfolio reads, and service-role-only access.

const MIGRATION = ["20261209210000_market_intelligence.sql", "20261210180000_market_intel_results_sort.sql", "20261210200000_market_intel_review.sql", "20261215120000_market_intel_self_tuning.sql"]
  .map((f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), "utf8"))
  .join("\n");

// What production has that the migration touches.
const STANDINS = `
create role anon; create role authenticated; create role service_role;
create schema auth;
create table auth.users (id uuid primary key);
create type public.card_condition as enum ('NM','LP','MP','HP','DMG');
create type public.card_finish as enum ('nonfoil','foil','etched','glossy','ripple','surge');
create type public.inventory_status as enum ('active','reserved','archived');
create table public.inventory_items (
  id uuid primary key default gen_random_uuid(),
  scryfall_id uuid, card_name text not null, set_code text, set_name text, collector_number text,
  image_url text, condition public.card_condition not null default 'NM', finish public.card_finish not null default 'nonfoil',
  quantity integer not null default 0, price_cents integer, cost_cents integer,
  status public.inventory_status not null default 'active'
);
`;

// oxlint-disable-next-line typescript/no-explicit-any
type Row = Record<string, any>;
let db: PGlite;
const one = async (q: string, params?: unknown[]): Promise<Row> => (await db.query<Row>(q, params)).rows[0];
async function rpc(fn: string, p: unknown = {}): Promise<Row> {
  return (await one(`select public.${fn}($1::jsonb) as r`, [JSON.stringify(p)])).r;
}
async function errorOf(statement: string, params?: unknown[]): Promise<string | null> {
  try {
    await db.query(statement, params);
    return null;
  } catch (e) {
    return (e as { message?: string }).message ?? "error";
  }
}
const setToday = (d: string) => db.exec(`set mi.today = '${d}'`);

const CARD = (n: number) => `aaaaaaaa-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const ASSUMPTIONS = { sell_fee_pct: 13.25, sell_fee_fixed_cents: 30, ship_out_cents: 100, buy_ship_cents: 100, min_margin_pct: 15 };

let modelV = 0;
let momentumV = 0;
let controlV = 0;

function pred(strategy: string, n: number, entry: number, extra: Row = {}) {
  return {
    strategy,
    model_version_id: strategy === "model" ? modelV : strategy === "momentum" ? momentumV : controlV,
    scryfall_id: CARD(n),
    finish: "nonfoil",
    card_name: `Card ${n}`,
    set_code: "MH2",
    set_name: "Modern Horizons 2",
    collector_number: String(n),
    rarity: "rare",
    entry_cents: entry,
    target_pct: 20,
    window_days: 30,
    stage: "pre_spike",
    score: strategy === "model" ? 70 : null,
    features: { c7: 12.5 },
    ...extra,
  };
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(STANDINS);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // safe to run twice
  await setToday("2026-12-01");
  modelV = (await rpc("mi_model_version", { strategy: "model", code: "heuristic-v1", params: { a: 1 } })).id;
  momentumV = (await rpc("mi_model_version", { strategy: "momentum", code: "momentum-v1", params: { a: 1 } })).id;
  controlV = (await rpc("mi_model_version", { strategy: "control", code: "control-v1", params: { a: 1 } })).id;
});
afterAll(() => db?.close());

describe("settings", () => {
  it("has one row with the defaults", async () => {
    const s = await rpc("mi_get_settings");
    expect(s).toMatchObject({
      enabled: true,
      min_price_cents: 500,
      target_rise_pct: 20,
      predictions_per_day: 20,
      sell_fee_pct: 13.25,
      sell_fee_fixed_cents: 30,
      ship_out_cents: 100,
      buy_ship_cents: 100,
      min_margin_pct: 15,
      use_cardkingdom: true,
      use_tcgcsv: false,
    });
    expect((await one("select count(*)::int n from public.mi_settings")).n).toBe(1);
  });

  it("saves only what's given, and refuses values out of range", async () => {
    const s = await rpc("mi_save_settings", { settings: { target_rise_pct: 25, use_tcgcsv: true } });
    expect(s.target_rise_pct).toBe(25);
    expect(s.use_tcgcsv).toBe(true);
    expect(s.min_price_cents).toBe(500);
    expect(await errorOf(`select public.mi_save_settings('{"settings":{"predictions_per_day":500}}'::jsonb)`)).toMatch(/check/);
    await rpc("mi_save_settings", { settings: { target_rise_pct: 20, use_tcgcsv: false } });
  });

  it("keeps adopted model weights apart from the form's settings", async () => {
    expect((await rpc("mi_get_settings")).model_weights).toBeNull();
    const weights = { tuning: { weights: { persistence: 25, breadth: 20, finish: 10, acceleration: 15, steadiness: 15, early: 15, manyDownDays: 10, longFall: 5 }, skipInSpike: true }, variant: "skip_spikes" };
    expect((await rpc("mi_save_settings", { model_weights: weights })).model_weights).toMatchObject({ variant: "skip_spikes" });
    // Saving the form (no model_weights key) leaves them alone.
    expect((await rpc("mi_save_settings", { settings: { min_margin_pct: 16 } })).model_weights).toMatchObject({ variant: "skip_spikes" });
    expect((await rpc("mi_save_settings", { model_weights: null, settings: { min_margin_pct: 15 } })).model_weights).toBeNull();
    expect(await errorOf(`update public.mi_settings set model_weights = '[1]'::jsonb`)).toMatch(/check/);
    expect(await errorOf(`update public.mi_settings set model_weights = '{"tuning": {}}'::jsonb`)).toMatch(/check/);
  });

  it("has self-tuning on by default, switched only by the form, and keeps self-tuning's notes in the weights", async () => {
    expect((await rpc("mi_get_settings")).auto_tune).toBe(true);
    expect((await rpc("mi_save_settings", { settings: { auto_tune: false } })).auto_tune).toBe(false);
    // Self-tuning saves weights alone: the switch and the other settings stay as they were.
    const auto = { tuning: { weights: { persistence: 25, breadth: 20, finish: 10, acceleration: 15, steadiness: 15, early: 15, demand: 10, manyDownDays: 10, longFall: 5 }, skipInSpike: false, threshold: 45 }, variant: "learned", auto: true, previous: null, previousLabel: "Original model (heuristic-v1)" };
    const saved = await rpc("mi_save_settings", { model_weights: auto });
    expect(saved).toMatchObject({ auto_tune: false, min_margin_pct: 15, model_weights: { variant: "learned", auto: true, previous: null } });
    expect((await rpc("mi_save_settings", { settings: { auto_tune: true }, model_weights: null })).auto_tune).toBe(true);
  });
});

describe("model versions", () => {
  it("makes one row per strategy + code + parameters, with a hash of the parameters", async () => {
    const again = await rpc("mi_model_version", { strategy: "model", code: "heuristic-v1", params: { a: 1 } });
    expect(again.id).toBe(modelV);
    const other = await rpc("mi_model_version", { strategy: "model", code: "heuristic-v1", params: { a: 2 } });
    expect(other.id).not.toBe(modelV);
    const row = await one("select params_hash from public.mi_model_versions where id = $1", [modelV]);
    expect(row.params_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.params_hash).toBe(again.params_hash);
  });
});

describe("runs", () => {
  it("claims a price day once, skips a finished one, and retries only a failed purchase-price step", async () => {
    const first = await rpc("mi_claim_run", { price_date: "2026-11-20", trigger: "schedule" });
    expect(first.action).toBe("run");
    expect((await rpc("mi_claim_run", { price_date: "2026-11-20" })).reason).toBe("in_progress");
    await rpc("mi_finish_run", { run_id: first.run_id, status: "completed", sourcing_status: "failed", sourcing_note: "CK down" });
    expect((await rpc("mi_claim_run", { price_date: "2026-11-20" })).reason).toBe("already_done");
    expect((await rpc("mi_claim_run", { price_date: "2026-11-20", retry_sourcing: true })).action).toBe("sourcing_only");
  });

  it("takes over a failed run or one that died part-way", async () => {
    const r = await rpc("mi_claim_run", { price_date: "2026-11-21" });
    await rpc("mi_finish_run", { run_id: r.run_id, status: "failed", error: "boom" });
    const retry = await rpc("mi_claim_run", { price_date: "2026-11-21", trigger: "manual" });
    expect(retry).toMatchObject({ action: "run", run_id: r.run_id, retry: true });
    await db.query("update public.mi_runs set started_at = now() - interval '1 hour' where id = $1", [r.run_id]);
    expect((await rpc("mi_claim_run", { price_date: "2026-11-21" })).action).toBe("run");
    const row = await one("select attempts, error, trigger from public.mi_runs where id = $1", [r.run_id]);
    expect(row).toMatchObject({ attempts: 3, error: null });
  });
});

describe("recording a day's predictions", () => {
  let runId = 0;
  let recorded: Row;

  beforeAll(async () => {
    await setToday("2026-12-01");
    runId = (await rpc("mi_claim_run", { price_date: "2026-12-01" })).run_id;
    recorded = await rpc("mi_record_predictions", {
      run_id: runId,
      assumptions: ASSUMPTIONS,
      predictions: [
        pred("model", 1, 1000),
        pred("model", 2, 500, { stage: "in_spike" }),
        pred("momentum", 3, 800),
        pred("control", 4, 1050, { match_scryfall_id: CARD(1), match_finish: "nonfoil" }),
        pred("control", 5, 480, { match_scryfall_id: CARD(2), match_finish: "nonfoil" }),
        // Its model prediction doesn't exist: dropped, not recorded unmatched.
        pred("control", 6, 480, { match_scryfall_id: CARD(99), match_finish: "nonfoil" }),
      ],
    });
  });

  it("records each strategy, with the database's target and commitment, and a buy for each", async () => {
    expect(recorded).toMatchObject({ recorded: 5, model: 2, momentum: 1, control: 2 });
    expect(recorded.digest).toMatch(/^[0-9a-f]{64}$/);
    const p1 = await one("select * from public.mi_predictions where scryfall_id = $1 and strategy = 'model'", [CARD(1)]);
    expect(p1.target_cents).toBe(1200);
    expect(p1.commitment).toMatch(/^[0-9a-f]{64}$/);
    expect(p1.commitment).not.toBe("0".repeat(64));
    const c = await one("select matched_to from public.mi_predictions where scryfall_id = $1", [CARD(4)]);
    expect(c.matched_to).toBe(p1.id);
    const buy = await one("select * from public.mi_simulated_trades where prediction_id = $1", [p1.id]);
    expect(buy).toMatchObject({ side: "buy", reason: "entry", price_cents: 1000, shipping_cents: 100, cash_cents: -1100, fees_cents: 0 });
    const run = await one("select model_predictions, momentum_predictions, control_predictions, predictions_digest from public.mi_runs where id = $1", [runId]);
    expect(run).toMatchObject({ model_predictions: 2, momentum_predictions: 1, control_predictions: 2, predictions_digest: recorded.digest });
  });

  it("never adds to a day that already has predictions", async () => {
    const again = await rpc("mi_record_predictions", { run_id: runId, assumptions: ASSUMPTIONS, predictions: [pred("model", 7, 900)] });
    expect(again).toEqual({ recorded: 0, existing: 5 });
    expect((await one("select count(*)::int n from public.mi_predictions where price_date = '2026-12-01'")).n).toBe(5);
  });

  it("refuses a prediction for an old price day (no backfilling once outcomes are known)", async () => {
    const old = await rpc("mi_claim_run", { price_date: "2026-11-25" });
    const err = await errorOf(`select public.mi_record_predictions($1::jsonb)`, [
      JSON.stringify({ run_id: old.run_id, assumptions: ASSUMPTIONS, predictions: [pred("model", 8, 900)] }),
    ]);
    expect(err).toMatch(/latest price day/);
  });

  it("refuses a version from another strategy, and a control without a match", async () => {
    expect(
      await errorOf(
        `insert into public.mi_predictions (run_id, model_version_id, strategy, price_date, scryfall_id, finish, card_name, set_code, collector_number, entry_cents, target_pct, target_cents, window_days, stage, commitment)
         values ($1, $2, 'model', '2026-12-01', $3, 'foil', 'X', 'X', '1', 100, 20, 0, 30, 'pre_spike', repeat('0', 64))`,
        [runId, momentumV, CARD(1)],
      ),
    ).toMatch(/not a model version/);
    expect(
      await errorOf(
        `insert into public.mi_predictions (run_id, model_version_id, strategy, price_date, scryfall_id, finish, card_name, set_code, collector_number, entry_cents, target_pct, target_cents, window_days, stage, commitment)
         values ($1, $2, 'control', '2026-12-01', $3, 'foil', 'X', 'X', '1', 100, 20, 0, 30, 'pre_spike', repeat('0', 64))`,
        [runId, controlV, CARD(1)],
      ),
    ).toMatch(/mi_predictions_match_check/);
  });

  it("is a permanent record: no updates, deletes or truncates", async () => {
    const touch: Record<string, string> = { mi_predictions: "card_name", mi_simulated_trades: "reason", mi_model_versions: "code" };
    for (const t of ["mi_predictions", "mi_simulated_trades", "mi_model_versions"]) {
      expect(await errorOf(`update public.${t} set ${touch[t]} = ${touch[t]}`)).toMatch(/permanent record/);
      expect(await errorOf(`delete from public.${t}`)).toMatch(/permanent record/);
      expect(await errorOf(`truncate public.${t} cascade`)).toMatch(/permanent record/);
    }
    expect((await one("select count(*)::int n from public.mi_predictions")).n).toBe(5);
  });
});

describe("prices, checkpoints and simulated exits", () => {
  const obs = (date: string, rows: [number, number][]) =>
    rpc("mi_append_observations", { date, rows: rows.map(([n, cents]) => ({ scryfall_id: CARD(n), finish: "nonfoil", cents })) });

  it("tracks the cards under test", async () => {
    const tracked = await rpc("mi_tracked_series", { today: "2026-12-01" });
    expect(tracked.map((t: Row) => t.scryfall_id).sort()).toEqual([CARD(1), CARD(2), CARD(3), CARD(4), CARD(5)]);
  });

  it("keeps one price per day, overwriting a re-run, with gaps left empty", async () => {
    await obs("2026-12-01", [[1, 1000], [2, 500], [3, 800], [4, 1050], [5, 480]]);
    await obs("2026-12-02", [[1, 1100], [2, 650], [3, 700], [4, 1050], [5, 480]]);
    await obs("2026-12-02", [[1, 1150], [2, 650], [3, 700], [4, 1050], [5, 480]]); // re-run
    // 12-03 missed entirely; 12-04 card 1 jumps to $17 (past its $12 target and its $16.09 profit price).
    await obs("2026-12-04", [[1, 1700], [2, 560], [3, 820], [4, 1100], [5, 470]]);
    const row = await one("select start_date::text, last_date::text, to_jsonb(market_cents) market_cents from public.mi_price_observations where scryfall_id = $1", [CARD(1)]);
    expect(row).toEqual({ start_date: "2026-12-01", last_date: "2026-12-04", market_cents: [1000, 1150, null, 1700] });
  });

  it("records due checkpoints, using the next day with a price for a missed one", async () => {
    await setToday("2026-12-04");
    expect((await rpc("mi_evaluate_due", { today: "2026-12-04" })).recorded).toBe(15); // 5 cards × 1, 2, 3 days
    const ev = (await db.query<Row>(
      `select e.horizon_days, e.observed_date::text, e.observed_cents, e.change_pct::float, e.hit_target
       from public.mi_evaluations e join public.mi_predictions p on p.id = e.prediction_id
       where p.scryfall_id = $1 order by e.horizon_days`,
      [CARD(1)],
    )).rows;
    expect(ev).toEqual([
      { horizon_days: 1, observed_date: "2026-12-02", observed_cents: 1150, change_pct: 15, hit_target: false },
      { horizon_days: 2, observed_date: "2026-12-04", observed_cents: 1700, change_pct: 70, hit_target: true },
      { horizon_days: 3, observed_date: "2026-12-04", observed_cents: 1700, change_pct: 70, hit_target: true },
    ]);
    expect((await rpc("mi_evaluate_due", { today: "2026-12-04" })).recorded).toBe(0);
    expect(await errorOf("update public.mi_evaluations set observed_cents = 1")).toMatch(/permanent record/);
  });

  it("refuses a checkpoint from a day that hasn't happened or is too early", async () => {
    const id = (await one("select id from public.mi_predictions where scryfall_id = $1", [CARD(3)])).id;
    expect(
      await errorOf(
        `insert into public.mi_evaluations (prediction_id, horizon_days, target_date, observed_date, observed_cents, hit_target) values ($1, 7, '2026-12-08', '2026-12-09', 900, true)`,
        [id],
      ),
    ).toMatch(/can't use a price/);
  });

  it("works out the price a sale needs to clear the margin after fees and shipping", async () => {
    // ($10 + $1 shipping in) x 1.15 + $0.30 + $1 out = $13.95, over (1 - 13.25%) → $16.09
    expect((await one("select public.mi_profit_price(1100, $1::jsonb) p", [JSON.stringify(ASSUMPTIONS)])).p).toBe(1609);
    expect((await one("select public.mi_profit_price(1100, '{}'::jsonb) p")).p).toBe(1100);
  });

  it("takes profit the first day the price clears that, with fees and shipping from the buy — not just the target", async () => {
    // Card 2 hit its $6 target (+30% on day 1) but never its $9.46 profit price.
    expect((await rpc("mi_settle_positions", { today: "2026-12-04" })).recorded).toBe(1);
    const sell = await one(
      `select t.*, t.trade_date::text as trade_date from public.mi_simulated_trades t join public.mi_predictions p on p.id = t.prediction_id
       where p.scryfall_id = $1 and t.side = 'sell'`,
      [CARD(1)],
    );
    // $17.00 - 13.25% ($2.25) - $0.30 - $1.00 shipping = $13.45
    expect(sell).toMatchObject({ trade_date: "2026-12-04", price_cents: 1700, reason: "take_profit", fees_cents: 255, shipping_cents: 100, cash_cents: 1345 });
    const r = await one("select profit_price_cents, net_cents from public.mi_prediction_results where scryfall_id = $1", [CARD(1)]);
    expect(r).toEqual({ profit_price_cents: 1609, net_cents: 1345 - 1100 });
  });

  it("sells at the window's end, or at the last price after a week with none", async () => {
    // Day 30 (12-31): card 3 has a price; card 4 and 5 go quiet.
    for (let d = 5; d <= 31; d++) {
      const date = `2026-12-${String(d).padStart(2, "0")}`;
      await obs(date, d <= 20 ? [[3, 850], [4, 1100], [5, 470]] : [[3, d === 31 ? 760 : 850]]);
    }
    await setToday("2026-12-31");
    expect((await rpc("mi_settle_positions", { today: "2026-12-31" })).recorded).toBe(1);
    const card3 = await one(
      `select t.trade_date::text, t.price_cents, t.reason from public.mi_simulated_trades t join public.mi_predictions p on p.id = t.prediction_id where p.scryfall_id = $1 and t.side = 'sell'`,
      [CARD(3)],
    );
    expect(card3).toEqual({ trade_date: "2026-12-31", price_cents: 760, reason: "time_exit" });
    await setToday("2027-01-07");
    expect((await rpc("mi_settle_positions", { today: "2027-01-07" })).recorded).toBe(3);
    const quiet = (await db.query<Row>(
      `select p.scryfall_id, t.price_cents, t.reason from public.mi_simulated_trades t join public.mi_predictions p on p.id = t.prediction_id
       where t.side = 'sell' and p.scryfall_id in ($1, $2, $3) order by p.scryfall_id`,
      [CARD(2), CARD(4), CARD(5)],
    )).rows;
    expect(quiet).toEqual([
      { scryfall_id: CARD(2), price_cents: 560, reason: "no_price" },
      { scryfall_id: CARD(4), price_cents: 1100, reason: "no_price" },
      { scryfall_id: CARD(5), price_cents: 470, reason: "no_price" },
    ]);
  });

  it("records a 'no price' checkpoint after a week without one", async () => {
    await rpc("mi_evaluate_due", { today: "2027-01-07" });
    const c4 = await one(
      `select e.observed_cents, e.hit_target, e.observed_date::text from public.mi_evaluations e join public.mi_predictions p on p.id = e.prediction_id
       where p.scryfall_id = $1 and e.horizon_days = 30`,
      [CARD(4)],
    );
    expect(c4).toEqual({ observed_cents: null, hit_target: false, observed_date: "2027-01-07" });
  });

  it("classifies outcomes: hit, rose then fell, failed", async () => {
    const rows = (await db.query<Row>(
      "select scryfall_id, strategy, outcome, first_hit_horizon, net_cents from public.mi_prediction_results order by scryfall_id",
    )).rows;
    const by = Object.fromEntries(rows.map((r) => [r.scryfall_id, r]));
    // Card 1: hit at 2 and 3 days, 7 days back to $8.50 (12-08 has no row; next is... none) — see below.
    expect(by[CARD(1)].first_hit_horizon).toBe(2);
    expect(by[CARD(2)].outcome).toBe("rose_then_fell"); // +30% day 1, then $5.60 (+12%) at 3 days
    expect(by[CARD(3)].outcome).toBe("failed");
    expect(by[CARD(4)].outcome).toBe("failed");
    expect(by[CARD(2)].net_cents).toBe(-600 + 560 - 74 - 30 - 100); // buy $6.00 incl. shipping, sell $5.60 with no price after
  });
});

describe("reads for the admin pages", () => {
  it("lists predictions with their results, filtered", async () => {
    const all = await rpc("mi_list_predictions", { strategy: "model" });
    expect(all.total).toBe(2);
    expect(all.rows[0]).not.toHaveProperty("commitment");
    expect(all.rows[0]).toHaveProperty("checkpoints");
    const failed = await rpc("mi_list_predictions", { outcome: "failed" });
    expect(failed.rows.map((r: Row) => r.scryfall_id).sort()).toEqual([CARD(3), CARD(4), CARD(5)].sort());
    const open = await rpc("mi_list_predictions", { open_only: true, today: "2026-12-10" });
    expect(open.total).toBe(5);
    expect((await rpc("mi_list_predictions", { open_only: true, today: "2027-02-01" })).total).toBe(0);
  });

  it("sorts and searches the list, and pages in that order", async () => {
    const ids = async (p: Row) => (await rpc("mi_list_predictions", p)).rows.map((r: Row) => r.scryfall_id);
    const cards = (...ns: number[]) => ns.map(CARD);
    // No sort (and an unknown one): the original order, newest day, then score, then id.
    expect(await ids({})).toEqual(cards(1, 2, 3, 4, 5));
    expect(await ids({ sort: "bogus" })).toEqual(cards(1, 2, 3, 4, 5));
    // Latest price vs predicted: 1 +70%, 2 +12%, 4 +4.8%, 5 −2.1%, 3 −5%.
    expect(await ids({ sort: "gain" })).toEqual(cards(1, 2, 4, 5, 3));
    expect(await ids({ sort: "drop" })).toEqual(cards(3, 5, 4, 2, 1));
    expect(await ids({ sort: "price" })).toEqual(cards(4, 1, 3, 2, 5));
    expect(await ids({ sort: "name" })).toEqual(cards(1, 2, 3, 4, 5));
    expect((await ids({ sort: "score" })).slice(0, 2)).toEqual(cards(1, 2)); // unscored picks last
    const nets = (await rpc("mi_list_predictions", { sort: "profit" })).rows.map((r: Row) => r.net_cents as number);
    expect(nets[0]).toBe(245);
    expect(nets).toEqual([...nets].sort((a, b) => b - a));

    const page = await rpc("mi_list_predictions", { sort: "gain", limit: 2, offset: 2 });
    expect(page.total).toBe(5);
    expect(page.rows.map((r: Row) => r.scryfall_id)).toEqual(cards(4, 5));
    expect(page.rows[0]).not.toHaveProperty("sort_rank");
    expect(page.rows[0]).not.toHaveProperty("now_change_pct");
    expect(page.rows[0]).not.toHaveProperty("commitment");

    expect(await ids({ q: "card 3" })).toEqual(cards(3));
    expect(await ids({ q: " mh2 " })).toHaveLength(5); // set code, any case
    expect(await ids({ q: "%" })).toEqual([]); // literal, not a wildcard
    expect(await ids({ q: "card", strategy: "control", sort: "gain" })).toEqual(cards(4, 5));
  });

  it("gives one prediction's record, trades and price path", async () => {
    const id = (await one("select id from public.mi_predictions where scryfall_id = $1 and strategy='model'", [CARD(1)])).id;
    const d = await rpc("mi_prediction_detail", { id });
    expect(d.prediction.commitment).toMatch(/^[0-9a-f]{64}$/);
    expect(d.trades.map((t: Row) => t.side)).toEqual(["buy", "sell"]);
    expect(d.path.start_date).toBe("2026-12-01");
    expect(d.matched.scryfall_id ?? d.matched.card_name).toBe("Card 4");
  });

  it("summarizes accuracy per strategy and checkpoint", async () => {
    const a = await rpc("mi_accuracy");
    const model1 = a.by_horizon.find((h: Row) => h.strategy === "model" && h.horizon_days === 1);
    expect(model1).toMatchObject({ n: 2, hits: 1 }); // card 2 hit at day 1 (+30%), card 1 +15%
    expect(a.trades.find((t: Row) => t.strategy === "model")).toMatchObject({ positions: 2, closed: 2, took_profit: 1, profitable: 1 });
    expect(a.calibration.length).toBeGreaterThan(0);
    expect(a.predictions).toBe(5);
    expect(a.versions.length).toBeGreaterThanOrEqual(3);
  });

  it("values the simulated portfolio", async () => {
    const p = await rpc("mi_portfolio", { strategy: "model" });
    const model = p.summary.find((s: Row) => s.strategy === "model");
    expect(model).toMatchObject({ positions: 2, closed_positions: 2, open_positions: 0, invested_cents: 1100 + 600 });
    expect(p.positions).toHaveLength(2);
  });

  it("lists in-stock inventory with a printing", async () => {
    await db.query(
      `insert into public.inventory_items (scryfall_id, card_name, finish, quantity, price_cents, cost_cents, status) values
       ($1, 'Card 1', 'foil', 2, 1300, 700, 'active'), ($1, 'Card 1', 'nonfoil', 0, 1100, null, 'active'),
       (null, 'Mystery', 'nonfoil', 3, 100, null, 'active'), ($1, 'Card 1', 'nonfoil', 1, 1000, null, 'archived')`,
      [CARD(1)],
    );
    const lines = await rpc("mi_inventory_lines");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ scryfall_id: CARD(1), finish: "foil", quantity: 2, cost_cents: 700 });
  });
});

describe("observations housekeeping", () => {
  it("keeps the last 120 days of a card and drops cards unchecked for 180 days", async () => {
    const id = CARD(500);
    await db.query(
      "insert into public.mi_price_observations (scryfall_id, finish, start_date, last_date, market_cents) values ($1, 'foil', '2026-08-01', '2026-11-28', array_fill(100, array[120]))",
      [id],
    );
    await rpc("mi_append_observations", { date: "2026-11-30", rows: [{ scryfall_id: id, finish: "foil", cents: 222 }] });
    const row = await one("select start_date::text, cardinality(market_cents) n, market_cents[120] last from public.mi_price_observations where scryfall_id = $1", [id]);
    expect(row).toEqual({ start_date: "2026-08-03", n: 120, last: 222 });
    await rpc("mi_append_observations", { date: "2027-06-30", rows: [] });
    expect((await one("select count(*)::int n from public.mi_price_observations where scryfall_id = $1", [id])).n).toBe(0);
  });
});

describe("access", () => {
  it("gives anon and authenticated nothing, and service_role only what it needs", async () => {
    const tables = ["mi_settings", "mi_model_versions", "mi_runs", "mi_predictions", "mi_evaluations", "mi_simulated_trades", "mi_price_observations", "mi_prediction_results"];
    for (const t of tables) {
      for (const role of ["anon", "authenticated"]) {
        const r = await one(
          `select has_table_privilege($1, 'public.${t}', 'select') s, has_table_privilege($1, 'public.${t}', 'insert') i`,
          [role],
        );
        expect(r, `${role} on ${t}`).toEqual({ s: false, i: false });
      }
      expect((await one(`select has_table_privilege('service_role', 'public.${t}', 'select') s`)).s).toBe(true);
    }
    for (const t of ["mi_predictions", "mi_evaluations", "mi_simulated_trades"]) {
      expect((await one(`select has_table_privilege('service_role', 'public.${t}', 'update') u`)).u).toBe(false);
    }
    const fns = (await db.query<Row>(
      `select p.oid::regprocedure::text f from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'mi\\_%'`,
    )).rows.map((r) => r.f);
    expect(fns.length).toBeGreaterThan(15);
    for (const f of fns) {
      for (const role of ["anon", "authenticated"]) {
        expect((await one(`select has_function_privilege($1, $2, 'execute') x`, [role, f])).x, `${role} ${f}`).toBe(false);
      }
    }
    const rls = (await db.query<Row>(
      "select relname, relrowsecurity from pg_class where relname like 'mi\\_%' and relkind = 'r'",
    )).rows;
    expect(rls.every((r) => r.relrowsecurity)).toBe(true);
  });
});
