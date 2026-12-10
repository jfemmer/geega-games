import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";

// supabase/migrations/20261210050000_business_management.sql and
// 20261210070000_business_jobs_packing_expenses.sql in PGlite: nobody but the
// service role can reach any of it, hourly rates (default and per job) stay
// with the work they were recorded for, counted time can never overlap, the
// timer state machine (manual, packing, long sessions, offline-queued)
// behaves, the money totals add up, the financial reset and COGS work, and the
// rollbacks undo it all. The mileage log (20261210080000) keeps trips and
// IRS rates by date, reachable only by the service role.

const MIGRATION = readFileSync(
  new URL("../supabase/migrations/20261210050000_business_management.sql", import.meta.url),
  "utf8",
);
const HARDENING = readFileSync(
  new URL("../supabase/migrations/20261210060000_business_search_path.sql", import.meta.url),
  "utf8",
);
const SIMPLIFY = readFileSync(
  new URL("../supabase/migrations/20261210070000_business_jobs_packing_expenses.sql", import.meta.url),
  "utf8",
);
const ROLLBACK = readFileSync(
  new URL("../supabase/rollbacks/20261210050000_business_management.down.sql", import.meta.url),
  "utf8",
);
const MILEAGE = readFileSync(new URL("../supabase/migrations/20261210080000_business_mileage.sql", import.meta.url), "utf8");
const MILEAGE_ROLLBACK = readFileSync(new URL("../supabase/rollbacks/20261210080000_business_mileage.down.sql", import.meta.url), "utf8");
const SIMPLIFY_ROLLBACK = readFileSync(
  new URL("../supabase/rollbacks/20261210070000_business_jobs_packing_expenses.down.sql", import.meta.url),
  "utf8",
);

const OWNER = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";

// What production has that the migration touches.
const STANDINS = `
create role anon; create role authenticated; create role service_role bypassrls;
grant usage on schema public to anon, authenticated, service_role;
create schema extensions;
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users values ('${OWNER}'), ('${OTHER}');
create function public.tg_set_updated_at() returns trigger language plpgsql as
  $$ begin new.updated_at := now(); return new; end $$;
create table public.sell_submissions (
  id uuid primary key default gen_random_uuid(), status text not null default 'new',
  purchase_amount_cents integer, acquisition_cost_cents integer, closed_at timestamptz,
  updated_at timestamptz not null default now()
);
create table public.inventory_items (
  id uuid primary key default gen_random_uuid(), price_cents integer not null, cost_cents integer,
  quantity integer not null, status text not null default 'active', ownership text not null default 'business'
);
create table public.orders (
  id uuid primary key default gen_random_uuid(), channel text not null default 'online',
  payment_provider text, payment_status text not null default 'paid', paid_at timestamptz,
  subtotal_cents integer not null, discount_cents integer not null default 0, shipping_cents integer not null default 0,
  tax_cents integer not null default 0, postage_cost_cents integer, amount_due_cents integer, total_cents integer not null
);
create table public.order_items (
  id uuid primary key default gen_random_uuid(), order_id uuid not null references public.orders (id),
  inventory_item_id uuid references public.inventory_items (id), quantity integer not null, line_total_cents integer not null
);
create table public.order_refunds (id uuid primary key default gen_random_uuid(), order_id uuid, amount_cents integer not null, created_at timestamptz not null default now());
create table public.consignment_sales (id uuid primary key default gen_random_uuid(), commission_cents integer, sold_at timestamptz, cancelled_at timestamptz);
create table public.store_credit_transactions (id uuid primary key default gen_random_uuid(), amount_cents integer not null);
`;

// oxlint-disable-next-line typescript/no-explicit-any
type Row = Record<string, any>;
let db: PGlite;
const one = async (q: string, params: unknown[] = []): Promise<Row> => (await db.query<Row>(q, params)).rows[0];
const all = async (q: string, params: unknown[] = []): Promise<Row[]> => (await db.query<Row>(q, params)).rows;
async function errorOf(statement: string, params: unknown[] = []): Promise<string | null> {
  try {
    await db.query(statement, params);
    return null;
  } catch (e) {
    return (e as { message?: string }).message ?? "error";
  }
}
async function as<T>(role: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
  }
}

/** A timestamp `minutes` ago, ISO. */
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const minutesBetween = (a: string | Date, b: string | Date) => (new Date(b).getTime() - new Date(a).getTime()) / 60_000;

async function op(user: string, action: string, args: Record<string, unknown> = {}): Promise<Row> {
  return (await one("select public.biz_timer_op($1, $2, $3::jsonb) as v", [user, action, JSON.stringify(args)])).v;
}
async function entries(user: string): Promise<Row[]> {
  return all(
    `select category_key, source, status, pending_reason, started_at, ended_at, rate_cents, evidence
       from public.biz_time_entries where user_id = $1 order by started_at, status`,
    [user],
  );
}
async function clearTime() {
  await db.exec("delete from public.biz_timer_ops; delete from public.biz_timer_state; delete from public.biz_time_entries;");
}

beforeAll(async () => {
  db = new PGlite({ extensions: { btree_gist } });
  await db.exec(STANDINS);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // safe to run twice
  await db.exec(HARDENING);
  await db.exec(SIMPLIFY);
  await db.exec(SIMPLIFY); // safe to run twice
  await db.exec(MILEAGE);
  await db.exec(MILEAGE);
});
afterAll(() => db?.close());

describe("business migration: setup and access", () => {
  it("starts with the owner's targets", async () => {
    expect(await one("select * from public.biz_settings")).toMatchObject({
      hourly_target_cents: 2000,
      payday_weekday: 5,
      tax_reserve_bps: 2500,
      protected_capital_cents: 200000,
      weekly_household_goal_cents: 25000,
      monthly_household_goal_cents: 108300,
      inactivity_minutes: 30,
      auto_track: true,
      alloc_revenue_pct: 70,
      alloc_development_pct: 20,
      alloc_admin_pct: 10,
      min_margin_bps: 3000,
      min_hourly_profit_cents: 2000,
    });
    expect((await one("select count(*)::int n from public.biz_categories")).n).toBe(27);
    expect((await one("select count(*)::int n from public.biz_rate_history")).n).toBe(1);
  });

  it("keeps allocation targets at 100% and categories well-formed", async () => {
    expect(await errorOf("update public.biz_settings set alloc_revenue_pct = 80")).toMatch(/alloc_sum/);
    expect(await errorOf("insert into public.biz_categories (key, label, bucket) values ('Bad Key', 'x', 'revenue')")).toMatch(/check/);
  });

  it("pins search_path on every business function", async () => {
    const unpinned = await all(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and (p.proname like 'biz\\_%' or p.proname like 'tg\\_biz\\_%')
          and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`,
    );
    expect(unpinned).toEqual([]);
  });

  it("is unreachable for shoppers and signed-in customers", async () => {
    for (const role of ["anon", "authenticated"]) {
      await as(role, async () => {
        expect(await errorOf("select * from public.biz_settings")).toMatch(/permission denied/);
        expect(await errorOf("select * from public.biz_time_entries")).toMatch(/permission denied/);
        expect(await errorOf("select * from public.biz_transactions")).toMatch(/permission denied/);
        expect(await errorOf("select * from public.biz_mileage_trips")).toMatch(/permission denied/);
        expect(await errorOf("select * from public.biz_mileage_rates")).toMatch(/permission denied/);
        expect(await errorOf(`select public.biz_timer_op('${OWNER}', 'state', '{}')`)).toMatch(/permission denied/);
        expect(await errorOf("select public.biz_position()")).toMatch(/permission denied/);
      });
    }
    await as("service_role", async () => {
      expect((await one("select count(*)::int n from public.biz_settings")).n).toBe(1);
    });
  });
});

describe("hourly rate history", () => {
  it("keeps each entry's rate when the target changes", async () => {
    await db.query(
      `insert into public.biz_time_entries (user_id, started_at, ended_at, category_key, source)
       values ($1, $2, $3, 'card_pricing', 'manual')`,
      [OWNER, ago(300), ago(240)],
    );
    await db.exec("update public.biz_settings set hourly_target_cents = 2500");
    // Back-dated work keeps the rate of its day; work after the change gets the new rate.
    await db.query(
      `insert into public.biz_time_entries (user_id, started_at, ended_at, category_key, source)
       values ($1, $2, $3, 'card_pricing', 'manual')`,
      [OWNER, ago(200), ago(180)],
    );
    await db.query(
      `insert into public.biz_time_entries (user_id, started_at, ended_at, category_key, source)
       values ($1, now() + interval '1 second', now() + interval '10 minutes', 'card_pricing', 'manual')`,
      [OWNER],
    );
    const rows = await entries(OWNER);
    expect(rows.map((r) => r.rate_cents)).toEqual([2000, 2000, 2500]);
    expect((await one("select count(*)::int n from public.biz_rate_history")).n).toBe(2);
    await db.exec("update public.biz_settings set hourly_target_cents = 2000");
    await clearTime();
  });

  it("pays each job its own rate, falls back to the default, and re-prices an entry moved to another job", async () => {
    await db.exec("update public.biz_categories set rate_cents = 1500 where key = 'order_fulfillment'");
    await db.exec("update public.biz_categories set rate_cents = 3000 where key = 'collection_acquisition'");
    expect(await errorOf("update public.biz_categories set rate_cents = -1 where key = 'seo'")).toMatch(/check/);
    const packing = await one(
      `insert into public.biz_time_entries (user_id, started_at, ended_at, category_key, source)
       values ($1, $2, $3, 'order_fulfillment', 'manual') returning id, rate_cents`,
      [OWNER, ago(120), ago(90)],
    );
    const pricing = await one(
      `insert into public.biz_time_entries (user_id, started_at, ended_at, category_key, source)
       values ($1, $2, $3, 'card_pricing', 'manual') returning id, rate_cents`,
      [OWNER, ago(80), ago(60)],
    );
    expect([packing.rate_cents, pricing.rate_cents]).toEqual([1500, 2000]);
    // Moved to another job: priced at that job's rate. Other edits keep the rate.
    expect((await one("update public.biz_time_entries set category_key = 'collection_acquisition' where id = $1 returning rate_cents", [pricing.id])).rate_cents).toBe(3000);
    expect((await one("update public.biz_time_entries set note = 'x' where id = $1 returning rate_cents", [pricing.id])).rate_cents).toBe(3000);
    expect((await one("update public.biz_time_entries set category_key = 'seo' where id = $1 returning rate_cents", [pricing.id])).rate_cents).toBe(2000);
    // Changing a job's rate leaves time already logged alone.
    await db.exec("update public.biz_categories set rate_cents = 1800 where key = 'order_fulfillment'");
    expect((await one("select rate_cents from public.biz_time_entries where id = $1", [packing.id])).rate_cents).toBe(1500);
    // A timer picks up the job's rate too, and the view shows it.
    const v = await op(OWNER, "start", { categoryKey: "order_fulfillment" });
    expect(v.entry.rateCents).toBe(1800);
    await op(OWNER, "stop");
    await db.exec("update public.biz_categories set rate_cents = null");
    await clearTime();
  });
});

describe("overlap protection", () => {
  it("never lets two counted stretches overlap, but allows pending ones", async () => {
    await db.query(
      `insert into public.biz_time_entries (user_id, started_at, ended_at, category_key, source)
       values ($1, $2, $3, 'card_scanning', 'manual')`,
      [OWNER, ago(120), ago(60)],
    );
    expect(
      await errorOf(
        `insert into public.biz_time_entries (user_id, started_at, ended_at, category_key, source)
         values ($1, $2, $3, 'card_pricing', 'manual')`,
        [OWNER, ago(90), ago(30)],
      ),
    ).toMatch(/no_overlap/);
    // Another person's time doesn't conflict.
    expect(
      await errorOf(
        `insert into public.biz_time_entries (user_id, started_at, ended_at, category_key, source)
         values ($1, $2, $3, 'card_pricing', 'manual')`,
        [OTHER, ago(90), ago(30)],
      ),
    ).toBeNull();
    // A pending overlap is fine, but confirming it reports the conflict.
    const pending = await one(
      `insert into public.biz_time_entries (user_id, started_at, ended_at, category_key, source, status, pending_reason)
       values ($1, $2, $3, 'card_pricing', 'suggested', 'pending', 'suggestion') returning id`,
      [OWNER, ago(90), ago(30)],
    );
    const ok = await one(
      `insert into public.biz_time_entries (user_id, started_at, ended_at, category_key, source, status, pending_reason)
       values ($1, $2, $3, 'card_pricing', 'suggested', 'pending', 'suggestion') returning id`,
      [OWNER, ago(50), ago(40)],
    );
    const res = (await one("select public.biz_confirm_entries($1, $2::uuid[]) v", [OWNER, [pending.id, ok.id]])).v;
    expect(res).toEqual({ confirmed: [ok.id], conflicts: [pending.id] });
    await clearTime();
  });

  it("allows only one running stretch per person", async () => {
    await db.query(
      `insert into public.biz_time_entries (user_id, started_at, category_key, source) values ($1, $2, 'card_scanning', 'timer')`,
      [OWNER, ago(10)],
    );
    expect(
      await errorOf(
        `insert into public.biz_time_entries (user_id, started_at, category_key, source, status, pending_reason)
         values ($1, $2, 'card_scanning', 'timer', 'pending', 'idle')`,
        [OWNER, ago(5)],
      ),
    ).toMatch(/running_confirmed|one_running/);
    await clearTime();
  });
});

describe("timer state machine", () => {
  beforeEach(clearTime);

  it("starts, refuses a second start, pauses, resumes, switches and stops — and counts what was started by hand", async () => {
    const t = (m: number) => ago(180 - m); // minutes after a start 3 hours ago
    let v = await op(OWNER, "start", { categoryKey: "card_pricing", at: t(0) });
    expect(v.state).toBe("running");
    expect(minutesBetween(v.entry.startedAt, t(0))).toBeCloseTo(0, 1);

    expect(await errorOf(`select public.biz_timer_op('${OWNER}', 'start', '{"categoryKey":"card_scanning"}')`)).toMatch(
      /already running/,
    );

    await op(OWNER, "heartbeat", { firstAt: t(2), lastAt: t(3), actions: 7, page: "inventory" });
    // Quiet from minute 3 to 20: a timer started by hand keeps counting (no idle rule).
    await op(OWNER, "heartbeat", { firstAt: t(20), lastAt: t(21), actions: 2, page: "inventory" });
    v = await op(OWNER, "pause", { at: t(30) });
    expect(v.state).toBe("paused");
    expect(v.pausedContext.category_key).toBe("card_pricing");

    v = await op(OWNER, "resume", { at: t(40) });
    expect(v.state).toBe("running");
    expect(v.pausedContext).toBeNull();
    v = await op(OWNER, "switch", { categoryKey: "inventory_processing", at: t(50) });
    expect(v.entry.categoryKey).toBe("inventory_processing");
    v = await op(OWNER, "stop", { at: t(65) });
    expect(v.state).toBe("idle");

    const rows = await entries(OWNER);
    const shape = rows.map((r) => [
      r.category_key,
      r.status,
      Math.round(minutesBetween(t(0), r.started_at)) || 0,
      Math.round(minutesBetween(t(0), r.ended_at)) || 0,
    ]);
    expect(shape).toEqual([
      ["card_pricing", "confirmed", 0, 30],
      ["card_pricing", "confirmed", 40, 50],
      ["inventory_processing", "confirmed", 50, 65],
    ]);
    expect(rows[0].evidence).toEqual({ actions: 9, pages: { inventory: 9 } });
    expect(v.pendingCount).toBe(0);
  });

  it("applies a retried action once (offline queue / double tap)", async () => {
    const opId = "11111111-1111-4111-8111-111111111111";
    const a = await op(OWNER, "start", { categoryKey: "card_scanning", opId, at: ago(10) });
    const b = await op(OWNER, "start", { categoryKey: "card_scanning", opId, at: ago(10) });
    expect(b).toEqual(a);
    expect((await entries(OWNER)).length).toBe(1);
    await op(OWNER, "stop");
  });

  it("still accepts 'keep' from older clients without changing what counts", async () => {
    await op(OWNER, "start", { categoryKey: "card_pricing", at: ago(30) });
    await op(OWNER, "keep", { at: ago(1) });
    await op(OWNER, "stop");
    const rows = await entries(OWNER);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("confirmed");
    expect(minutesBetween(rows[0].started_at, rows[0].ended_at)).toBeGreaterThan(29);
  });

  it("holds time past the long-session limit for review, whatever the job", async () => {
    await op(OWNER, "start", { categoryKey: "business_travel", at: ago(8 * 60) });
    await op(OWNER, "stop");
    let rows = await entries(OWNER);
    expect(rows.map((r) => [r.status, r.pending_reason, Math.round(minutesBetween(r.started_at, r.ended_at) / 60)])).toEqual([
      ["confirmed", null, 6],
      ["pending", "long_session", 2],
    ]);
    await clearTime();
    // A forgotten timer is stopped at the limit on the next look (no stop needed).
    await op(OWNER, "start", { categoryKey: "card_pricing", at: ago(14 * 60) });
    const v = await op(OWNER, "state");
    expect(v.state).toBe("idle");
    expect(v.notice).toBe("long_session");
    rows = await entries(OWNER);
    expect(rows.map((r) => [r.status, r.pending_reason, Math.round(minutesBetween(r.started_at, r.ended_at) / 60)])).toEqual([
      ["confirmed", null, 6],
      ["pending", "long_session", 6],
    ]);
  });

  it("ends an old page-tracked entry at its last activity when the change is applied", async () => {
    await db.query(
      `insert into public.biz_time_entries (user_id, started_at, category_key, source, evidence) values ($1, $2, 'business_management', 'auto', '{"actions": 3}')`,
      [OWNER, ago(40)],
    );
    await db.query(
      `insert into public.biz_timer_state (user_id, state, entry_id, last_activity_at)
       select $1, 'running', id, $2 from public.biz_time_entries where user_id = $1`,
      [OWNER, ago(39)],
    );
    await db.exec(SIMPLIFY);
    const rows = await entries(OWNER);
    expect(rows.map((r) => [r.status, r.source, Math.round(minutesBetween(r.started_at, r.ended_at))])).toEqual([["confirmed", "auto", 1]]);
    expect((await op(OWNER, "state")).state).toBe("idle");
    // A packing session running when it's applied again is left alone.
    await op(OWNER, "pack_start", { orderId: "aaaaaaaa-0000-4000-8000-000000000001", at: ago(5) });
    await db.exec(SIMPLIFY);
    expect((await op(OWNER, "state")).state).toBe("running");
  });

  it("never starts or switches anything from page activity", async () => {
    // Older clients still send a category with heartbeats: ignored.
    let v = await op(OWNER, "heartbeat", { firstAt: ago(3), lastAt: ago(2), actions: 4, page: "scanning", categoryKey: "card_scanning" });
    expect(v.state).toBe("idle");
    expect(await entries(OWNER)).toHaveLength(0);
    await op(OWNER, "start", { categoryKey: "card_pricing", at: ago(10) });
    v = await op(OWNER, "heartbeat", { firstAt: ago(1), lastAt: ago(0.5), actions: 2, page: "orders", categoryKey: "order_fulfillment" });
    expect(v.entry).toMatchObject({ categoryKey: "card_pricing", source: "timer" });
    await op(OWNER, "stop");
    expect((await entries(OWNER)).map((r) => r.category_key)).toEqual(["card_pricing"]);
  });

  const ORDER_A = "aaaaaaaa-0000-4000-8000-000000000001";
  const ORDER_B = "bbbbbbbb-0000-4000-8000-000000000002";

  it("tracks packing from Start packing until the last order of the session is done", async () => {
    let v = await op(OWNER, "pack_start", { orderId: ORDER_A, at: ago(20) });
    expect(v.state).toBe("running");
    expect(v.entry).toMatchObject({ source: "auto", categoryKey: "order_fulfillment", note: "Packing #AAAAAAAA", packingOrders: 1 });
    // A second order joins the same session.
    v = await op(OWNER, "pack_start", { orderId: ORDER_B, at: ago(15) });
    expect(v.entry).toMatchObject({ note: "Packing #AAAAAAAA, #BBBBBBBB", packingOrders: 2 });
    // Starting an order again doesn't add it twice.
    v = await op(OWNER, "pack_start", { orderId: ORDER_B, at: ago(14) });
    expect(v.entry.packingOrders).toBe(2);
    await op(OWNER, "heartbeat", { firstAt: ago(6), lastAt: ago(5), actions: 3, page: "orders" });
    v = await op(OWNER, "pack_done", { orderId: ORDER_A });
    expect(v.state).toBe("running");
    expect(v.entry.packingOrders).toBe(1);
    // Done with an order that isn't part of the session: nothing happens.
    v = await op(OWNER, "pack_done", { orderId: "cccccccc-0000-4000-8000-000000000003" });
    expect(v.state).toBe("running");
    v = await op(OWNER, "pack_done", { orderId: ORDER_B });
    expect(v.state).toBe("idle");
    expect(v.notice).toBeNull();
    const rows = await entries(OWNER);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ category_key: "order_fulfillment", source: "auto", status: "confirmed" });
    expect(Math.round(minutesBetween(rows[0].started_at, rows[0].ended_at))).toBe(20);
  });

  it("stops a quiet packing timer at the last activity on Orders", async () => {
    await op(OWNER, "pack_start", { orderId: ORDER_A, at: ago(60) });
    await op(OWNER, "heartbeat", { firstAt: ago(50), lastAt: ago(45), actions: 6, page: "orders" });
    // Activity elsewhere in the dashboard doesn't keep packing going.
    await op(OWNER, "heartbeat", { firstAt: ago(10), lastAt: ago(9), actions: 6, page: "inventory" });
    const v = await op(OWNER, "state");
    expect(v.state).toBe("idle");
    expect(v.notice).toBe("packing_idle");
    const rows = await entries(OWNER);
    expect(rows.map((r) => [r.status, Math.round(minutesBetween(r.started_at, r.ended_at))])).toEqual([["confirmed", 15]]);
    // Nothing is held for review: it simply stopped.
    expect(v.pendingCount).toBe(0);
    // Finishing that order afterwards changes nothing.
    expect((await op(OWNER, "pack_done", { orderId: ORDER_A })).state).toBe("idle");
  });

  it("leaves a timer started by hand alone, and brings a paused one back after packing", async () => {
    await op(OWNER, "start", { categoryKey: "card_pricing", at: ago(30) });
    let v = await op(OWNER, "pack_start", { orderId: ORDER_A });
    expect(v.entry).toMatchObject({ categoryKey: "card_pricing", source: "timer" });
    await op(OWNER, "stop");
    await clearTime();

    await op(OWNER, "start", { categoryKey: "whatnot_streaming", at: ago(30) });
    await op(OWNER, "pause", { at: ago(20) });
    v = await op(OWNER, "pack_start", { orderId: ORDER_A, at: ago(10) });
    expect(v.state).toBe("running");
    expect(v.entry.source).toBe("auto");
    v = await op(OWNER, "pack_done", { orderId: ORDER_A });
    expect(v.state).toBe("paused");
    expect(v.pausedContext.category_key).toBe("whatnot_streaming");
    v = await op(OWNER, "resume");
    expect(v.entry.categoryKey).toBe("whatnot_streaming");
    await op(OWNER, "stop");
  });

  it("lets a hand-started timer take over from packing, and does nothing when packing tracking is off", async () => {
    await op(OWNER, "pack_start", { orderId: ORDER_A, at: ago(10) });
    let v = await op(OWNER, "start", { categoryKey: "card_pricing" });
    expect(v.entry.source).toBe("timer");
    expect((await op(OWNER, "pack_done", { orderId: ORDER_A })).state).toBe("running");
    await op(OWNER, "stop");
    expect((await entries(OWNER)).map((r) => [r.category_key, r.source])).toEqual([
      ["order_fulfillment", "auto"],
      ["card_pricing", "timer"],
    ]);
    await clearTime();

    await db.exec("update public.biz_settings set auto_track = false");
    v = await op(OWNER, "pack_start", { orderId: ORDER_A });
    expect(v.state).toBe("idle");
    expect(await entries(OWNER)).toHaveLength(0);
    await db.exec("update public.biz_settings set auto_track = true");
  });

  it("never starts an offline-queued action inside time already logged", async () => {
    await db.query(
      `insert into public.biz_time_entries (user_id, started_at, ended_at, category_key, source) values ($1, $2, $3, 'card_scanning', 'manual')`,
      [OWNER, ago(60), ago(20)],
    );
    const v = await op(OWNER, "start", { categoryKey: "card_pricing", at: ago(45) });
    expect(Math.round(minutesBetween(v.entry.startedAt, ago(20)))).toBe(0);
    await op(OWNER, "stop");
  });

  it("refuses unknown categories, actions, stale actions and packing without an order", async () => {
    expect(await errorOf(`select public.biz_timer_op('${OWNER}', 'start', '{"categoryKey":"nope"}')`)).toMatch(/category/);
    expect(await errorOf(`select public.biz_timer_op('${OWNER}', 'explode', '{}')`)).toMatch(/Unknown timer action/);
    expect(await errorOf(`select public.biz_timer_op('${OWNER}', 'pack_start', '{}')`)).toMatch(/order is required/);
    expect(await errorOf(`select public.biz_timer_op('${OWNER}', 'pack_start', '{"orderId":"not-a-uuid"}')`)).toMatch(/uuid/);
    expect(
      await errorOf(`select public.biz_timer_op($1, 'start', $2::jsonb)`, [
        OWNER,
        JSON.stringify({ categoryKey: "card_pricing", at: ago(8 * 24 * 60) }),
      ]),
    ).toMatch(/7 days/);
  });
});

describe("calendar", () => {
  it("builds Friday-to-Friday Chicago pay periods, across daylight saving time", async () => {
    // Wed March 11, 2026 noon Chicago (CDT began Sunday March 8).
    const r = await one("select * from public.biz_pay_period('2026-03-11T17:00:00Z', 5::smallint)");
    expect(new Date(r.period_start).toISOString()).toBe("2026-03-06T06:00:00.000Z"); // Fri Mar 6, 00:00 CST
    expect(new Date(r.period_end).toISOString()).toBe("2026-03-13T05:00:00.000Z"); // Fri Mar 13, 00:00 CDT
    // On payday itself the new period has begun.
    const f = await one("select * from public.biz_pay_period('2026-03-13T15:00:00Z', 5::smallint)");
    expect(new Date(f.period_start).toISOString()).toBe("2026-03-13T05:00:00.000Z");
    expect(new Date((await one("select public.biz_local_day('2026-11-01T12:00:00Z') d")).d).toISOString()).toBe(
      "2026-11-01T05:00:00.000Z",
    );
  });
});

describe("money totals", () => {
  it("adds up sales, tax, fees, refunds, external sales, expenses, draws and time", async () => {
    const start = "2026-06-01T05:00:00Z";
    const end = "2026-06-08T05:00:00Z";
    const inv = await one(
      "insert into public.inventory_items (price_cents, cost_cents, quantity, ownership) values (500, null, 0, 'consigned') returning id",
    );
    const o1 = await one(
      `insert into public.orders (channel, payment_provider, paid_at, subtotal_cents, discount_cents, shipping_cents, tax_cents,
         postage_cost_cents, amount_due_cents, total_cents)
       values ('online', 'stripe', '2026-06-02T15:00:00Z', 10000, 1000, 500, 0, 300, 9500, 9500) returning id`,
    );
    await db.query(
      `insert into public.order_items (order_id, inventory_item_id, quantity, line_total_cents) values ($1, $2, 1, 2000)`,
      [o1.id, inv.id],
    );
    const o2 = await one(
      `insert into public.orders (channel, payment_provider, paid_at, subtotal_cents, tax_cents, amount_due_cents, total_cents)
       values ('pos', 'stripe', '2026-06-03T15:00:00Z', 4000, 330, 4330, 4330) returning id`,
    );
    await db.query("insert into public.biz_order_fees (order_id, provider, fee_cents) values ($1, 'stripe', 122)", [o2.id]);
    await db.exec(`
      insert into public.orders (channel, payment_provider, paid_at, subtotal_cents, amount_due_cents, total_cents)
        values ('pos', 'manual', '2026-06-04T15:00:00Z', 2500, 2500, 2500);
      insert into public.orders (channel, payment_provider, payment_status, paid_at, subtotal_cents, total_cents)
        values ('online', 'stripe', 'unpaid', null, 9999, 9999);
      insert into public.orders (channel, payment_provider, paid_at, subtotal_cents, total_cents)
        values ('online', 'stripe', '2026-06-09T15:00:00Z', 7777, 7777);
      insert into public.order_refunds (amount_cents, created_at) values (700, '2026-06-05T15:00:00Z');
      insert into public.consignment_sales (commission_cents, sold_at) values (450, '2026-06-02T15:00:00Z');
      insert into public.biz_transactions (occurred_on, kind, amount_cents, tax_cents, fee_cents, shipping_cost_cents, channel)
        values ('2026-06-05', 'external_sale', 20000, 1650, 1600, 900, 'whatnot');
      insert into public.biz_transactions (occurred_on, kind, amount_cents, expense_category)
        values ('2026-06-02', 'expense', 1299, 'software'), ('2026-06-03', 'expense', 2500, 'shipping_supplies'),
               ('2026-06-08', 'expense', 9999, 'software');
      insert into public.biz_transactions (occurred_on, kind, amount_cents, expense_category, voided_at)
        values ('2026-06-02', 'expense', 5000, 'other', now());
      insert into public.biz_transactions (occurred_on, kind, amount_cents, draw_kind)
        values ('2026-06-06', 'owner_draw', 15000, 'hourly'), ('2026-06-06', 'owner_draw', 5000, 'discretionary');
      insert into public.biz_transactions (occurred_on, kind, amount_cents) values ('2026-06-01', 'owner_contribution', 50000);
    `);
    await db.query(
      `insert into public.sell_submissions (status, purchase_amount_cents, acquisition_cost_cents, closed_at)
       values ('completed', 30000, 1500, '2026-06-03T20:00:00Z'), ('offer_made', 99999, null, null)`,
    );
    await db.query(
      `insert into public.biz_time_entries (user_id, started_at, ended_at, category_key, source, rate_cents)
       values ($1, '2026-06-02T14:00:00Z', '2026-06-02T16:30:00Z', 'card_pricing', 'manual', 2000),
              ($1, '2026-06-03T14:00:00Z', '2026-06-03T15:00:00Z', 'website_development', 'manual', 2400),
              ($1, '2026-06-07T04:00:00Z', '2026-06-07T06:00:00Z', 'bookkeeping', 'manual', 2000)`,
      [OWNER],
    );

    const v = (await one("select public.biz_period_totals($1, $2) v", [start, end])).v;
    expect(v.orders).toMatchObject({
      count: 3,
      merchandiseCents: 10000 - 1000 - 2000 + 4000 + 2500,
      consignedCents: 2000,
      shippingIncomeCents: 500,
      salesTaxCents: 330,
      postageCents: 300,
      feesVerifiedCents: 122,
      // 2.9% of $95.00 + $0.30, for the one Stripe order not yet verified.
      feesEstimatedCents: 306,
      feesUnverifiedCount: 1,
      cogsMissingCount: 3,
      byChannel: { online: 1, pos: 2 },
    });
    expect(v.refundsCents).toBe(700);
    expect(v.consignmentCommissionCents).toBe(450);
    expect(v.external).toMatchObject({ salesCents: 20000, taxCents: 1650, feeCents: 1600, shippingCostCents: 900 });
    expect(v.expenses).toEqual({ totalCents: 3799, byCategory: { software: 1299, shipping_supplies: 2500 } });
    expect(v.purchases).toMatchObject({ leadCount: 1, leadCents: 31500, otherCount: 0, otherCents: 0 });
    expect(v.owner).toMatchObject({ drawsHourlyCents: 15000, drawsDiscretionaryCents: 5000, contributionsCents: 50000 });
    // 2.5h + 1h + 2h (the Saturday-night entry spans midnight but is inside the week).
    expect(v.time.seconds).toBe(5.5 * 3600);
    expect(v.time.targetCents).toBe(5000 + 2400 + 4000);
    expect(v.time.byBucket).toEqual({ revenue: 2.5 * 3600, development: 3600, admin: 7200 });
  });

  it("reports the current position and records COGS after a reset", async () => {
    const cash = await one("insert into public.biz_accounts (name, kind) values ('Checking', 'bank') returning id");
    await db.query(
      "insert into public.biz_balance_snapshots (account_id, as_of, available_cents, source) values ($1, now() - interval '2 days', 120000, 'manual'), ($1, now() - interval '1 day', 150000, 'manual')",
      [cash.id],
    );
    expect(await errorOf("insert into public.biz_accounts (name, kind, counts_as_cash) values ('Tax', 'reserve', true)")).toMatch(
      /reserve_not_cash/,
    );
    const costed = await one(
      "insert into public.inventory_items (price_cents, cost_cents, quantity) values (1000, 400, 2) returning id",
    );
    const uncosted = await one("insert into public.inventory_items (price_cents, cost_cents, quantity) values (3000, null, 1) returning id");
    await db.exec("insert into public.inventory_items (price_cents, cost_cents, quantity, status) values (99999, 1, 5, 'archived')");

    let pos = (await one("select public.biz_position() v")).v;
    expect(pos.accounts[0]).toMatchObject({ name: "Checking", availableCents: 150000 });
    expect(pos.inventory).toMatchObject({ retailCents: 5000, costedCostCents: 800, uncostedRetailCents: 3000, uncostedLines: 1 });
    expect(pos.reset).toBeNull();

    // Without a reset an order with an uncosted line has no COGS (reported missing).
    const o = await one(
      "insert into public.orders (payment_provider, paid_at, subtotal_cents, total_cents) values ('stripe', now(), 4000, 4000) returning id",
    );
    await db.query(
      "insert into public.order_items (order_id, inventory_item_id, quantity, line_total_cents) values ($1, $2, 1, 1000), ($1, $3, 1, 3000)",
      [o.id, costed.id, uncosted.id],
    );
    const before = (await one("select public.biz_record_cogs() v")).v;
    expect(before.skipped).toBe(1);
    expect((await one("select count(*)::int n from public.biz_cogs where order_id = $1", [o.id])).n).toBe(0);
    // Orders with only consigned lines (or none) cost the business nothing.
    expect((await one("select count(*)::int n from public.biz_cogs where cogs_cents = 0 and method = 'item_cost'")).n).toBe(4);

    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
    const reset = (
      await one("select public.biz_apply_reset($1, $2::jsonb) v", [
        OWNER,
        JSON.stringify({
          resetOn: today,
          cashAccountId: cash.id,
          startingCashCents: 200000,
          startingCapitalCents: 210000,
          protectedCapitalCents: 200000,
          inventoryCostBasisCents: 10000,
          hourlyTargetCents: 2200,
          weeklyGoalCents: 30000,
          monthlyGoalCents: 130000,
          obligationsCents: 2500,
        }),
      ])
    ).v;
    expect(reset.id).toBeTruthy();
    const settings = await one("select hourly_target_cents, weekly_household_goal_cents, protected_capital_cents from public.biz_settings");
    expect(settings).toEqual({ hourly_target_cents: 2200, weekly_household_goal_cents: 30000, protected_capital_cents: 200000 });

    // Paid after midnight today → after the reset: costed line at cost, the other at the cost-to-retail ratio.
    expect((await one("select public.biz_record_cogs() v")).v.written).toBeGreaterThanOrEqual(1);
    const cogs = await one("select * from public.biz_cogs where order_id = $1", [o.id]);
    // pool 10000 − costed 800 = 9200 for uncosted retail 3000 + the 3000 line just sold → ratio 1.5333
    expect(cogs.method).toBe("mixed");
    expect(cogs.ratio_bps).toBe(15333);
    expect(Number(cogs.cogs_cents)).toBe(400 + Math.round(3000 * (9200 / 6000)));

    pos = (await one("select public.biz_position() v")).v;
    expect(pos.reset).toMatchObject({ inventoryCostBasisCents: 10000, cogsSinceCents: Number(cogs.cogs_cents) });
    expect(pos.payables.openCents).toBe(2500);

    // A second reset supersedes the first; nothing is deleted.
    await one("select public.biz_apply_reset($1, $2::jsonb) v", [
      OWNER,
      JSON.stringify({ resetOn: today, cashAccountId: cash.id, startingCashCents: 1, startingCapitalCents: 1, inventoryCostBasisCents: 0 }),
    ]);
    expect(await all("select status from public.biz_resets order by created_at")).toEqual([{ status: "superseded" }, { status: "active" }]);
    expect(
      await errorOf("select public.biz_apply_reset($1, $2::jsonb)", [
        OWNER,
        JSON.stringify({ resetOn: "2999-01-01", cashAccountId: cash.id, startingCashCents: 1, startingCapitalCents: 1, inventoryCostBasisCents: 0 }),
      ]),
    ).toMatch(/future/);
  });

  it("gives gas its own expense category", async () => {
    expect(
      await errorOf("insert into public.biz_transactions (occurred_on, kind, amount_cents, expense_category) values ('2026-06-01', 'expense', 4012, 'fuel')"),
    ).toBeNull();
    expect(
      await errorOf("insert into public.biz_transactions (occurred_on, kind, amount_cents, expense_category) values ('2026-06-01', 'expense', 100, 'snacks')"),
    ).toMatch(/expense_category_check/);
    await db.exec("delete from public.biz_transactions where expense_category = 'fuel'");
  });

  it("keeps transactions consistent and imports duplicate-proof", async () => {
    expect(
      await errorOf("insert into public.biz_transactions (occurred_on, kind, amount_cents) values ('2026-06-01', 'owner_draw', 100)"),
    ).toMatch(/draw_kind/);
    expect(await errorOf("insert into public.biz_transactions (occurred_on, kind, amount_cents) values ('2026-06-01', 'expense', 100)")).toMatch(
      /expense_category/,
    );
    expect(
      await errorOf(
        "insert into public.biz_transactions (occurred_on, kind, amount_cents, expense_category, fee_cents) values ('2026-06-01', 'expense', 100, 'other', 5)",
      ),
    ).toMatch(/sale_fields/);
    expect(await errorOf("insert into public.biz_transactions (occurred_on, kind, amount_cents) values ('2026-06-01', 'owner_contribution', 0)")).toMatch(
      /check/,
    );
    const batch = await one("insert into public.biz_import_batches (source) values ('bank_csv') returning id");
    const hash = "a".repeat(64);
    await db.query(
      "insert into public.biz_import_lines (batch_id, line_hash, posted_on, amount_cents, description) values ($1, $2, '2026-06-01', -1299, 'ADOBE')",
      [batch.id, hash],
    );
    expect(
      await errorOf(
        "insert into public.biz_import_lines (batch_id, line_hash, posted_on, amount_cents, description) values ($1, $2, '2026-06-01', -1299, 'ADOBE')",
        [batch.id, hash],
      ),
    ).toMatch(/duplicate key/);
    await db.exec("insert into public.biz_transactions (occurred_on, kind, amount_cents, source, external_ref) values ('2026-06-01', 'owner_contribution', 100, 'stripe', 'po_1')");
    expect(
      await errorOf(
        "insert into public.biz_transactions (occurred_on, kind, amount_cents, source, external_ref) values ('2026-06-01', 'owner_contribution', 100, 'stripe', 'po_1')",
      ),
    ).toMatch(/duplicate key/);
  });
});

describe("mileage log", () => {
  it("starts with the IRS business rates by the date they took effect, including the mid-2026 change", async () => {
    expect(await all("select effective_from::text d, cents_per_mile::float8 c from public.biz_mileage_rates order by 1")).toEqual([
      { d: "2025-01-01", c: 70 },
      { d: "2026-01-01", c: 72.5 },
      { d: "2026-07-01", c: 76 },
    ]);
    expect(await errorOf("insert into public.biz_mileage_rates (effective_from, cents_per_mile) values ('2027-01-01', 0)")).toMatch(/check/);
  });

  it("keeps each trip's date, miles to a tenth, purpose and destination — and voids instead of deleting", async () => {
    const trip = await one(
      "insert into public.biz_mileage_trips (trip_on, miles, purpose, destination) values ('2026-07-15', 42.25, 'Picked up a collection', 'Lincoln, NE') returning id, miles::float8 m",
    );
    expect(trip.m).toBe(42.3);
    expect(await errorOf("insert into public.biz_mileage_trips (trip_on, miles, purpose) values ('2026-07-15', 0, 'x')")).toMatch(/check/);
    expect(await errorOf("insert into public.biz_mileage_trips (trip_on, miles, purpose) values ('2026-07-15', 12, '   ')")).toMatch(/check/);
    expect(await errorOf("insert into public.biz_mileage_trips (trip_on, miles, purpose) values ('2026-07-15', 2500, 'x')")).toMatch(/check/);
    expect(await errorOf("update public.biz_mileage_trips set voided_at = now() where id = $1", [trip.id])).toMatch(/biz_mileage_trips_void/);
    expect(await errorOf("update public.biz_mileage_trips set voided_at = now(), void_reason = 'Duplicate' where id = $1", [trip.id])).toBeNull();
    await db.exec("delete from public.biz_mileage_trips");
  });
});

describe("rollback", () => {
  it("undoes the mileage log on its own", async () => {
    await db.exec(MILEAGE_ROLLBACK);
    expect((await one("select count(*)::int n from information_schema.tables where table_name like 'biz\\_mileage%'")).n).toBe(0);
    await db.exec(MILEAGE);
    expect((await one("select count(*)::int n from public.biz_mileage_rates")).n).toBe(3);
  });

  it("undoes the packing / per-job-rate change and puts the previous behavior back", async () => {
    await db.exec("insert into public.biz_transactions (occurred_on, kind, amount_cents, expense_category) values ('2026-06-01', 'expense', 4012, 'fuel')");
    await db.exec(SIMPLIFY_ROLLBACK);
    await db.exec(MIGRATION);
    await db.exec(HARDENING);
    expect((await one("select count(*)::int n from information_schema.columns where table_name = 'biz_categories' and column_name = 'rate_cents'")).n).toBe(0);
    expect((await one("select count(*)::int n from pg_proc where proname = 'biz_job_rate'")).n).toBe(0);
    expect((await one("select expense_category from public.biz_transactions where amount_cents = 4012")).expense_category).toBe("travel");
    // The old heartbeat auto-tracking is back.
    await clearTime();
    const v = await op(OWNER, "heartbeat", { firstAt: ago(3), lastAt: ago(2), actions: 4, page: "scanning", categoryKey: "card_scanning" });
    expect(v.entry).toMatchObject({ source: "auto", categoryKey: "card_scanning" });
    await clearTime();
  });

  it("removes everything it added and nothing else", async () => {
    await db.exec(MILEAGE_ROLLBACK);
    await db.exec(ROLLBACK);
    expect(
      (await one("select count(*)::int n from information_schema.tables where table_schema = 'public' and table_name like 'biz\\_%'")).n,
    ).toBe(0);
    expect((await one("select count(*)::int n from pg_proc where proname like 'biz\\_%'")).n).toBe(0);
    expect((await one("select count(*)::int n from public.orders")).n).toBeGreaterThan(0);
    // And both can be applied again afterwards.
    await db.exec(MIGRATION);
    await db.exec(SIMPLIFY);
    await db.exec(MILEAGE);
    expect((await one("select count(*)::int n from public.biz_categories")).n).toBe(27);
    expect((await one("select label from public.biz_categories where key = 'order_fulfillment'")).label).toBe("Packing and shipping orders");
  });
});
