import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { ALL_STAFF_PUSH_KINDS } from "../src/admin/utils/pushKinds";

// supabase/migrations/20261201220000_price_alerts.sql in PGlite: the settings
// row and its limits, one check per price day, alert rows that can only
// describe a rise, staff-only reads, the private price file bucket, and the
// new 'price_alert' push kind (on for devices that already have
// notifications on, and allowed by both device tables).

const MIGRATION = readFileSync(new URL("../supabase/migrations/20261201220000_price_alerts.sql", import.meta.url), "utf8");

// What production has that the migration touches.
const STANDINS = `
create role anon; create role authenticated; create role service_role;
create schema auth;
create schema storage;
create table auth.users (id uuid primary key);
create table storage.buckets (id text primary key, name text not null, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
create function public.is_staff() returns boolean language sql stable as $$ select false $$;
create table public.staff_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  kinds text[] not null default array['order', 'buying_lead', 'partner_lead', 'signup', 'offer_response', 'pickup', 'photo_request', 'sorting_request', 'trade']::text[],
  updated_at timestamptz not null default now(),
  constraint staff_push_subscriptions_kinds_check check (kinds <@ array['order', 'buying_lead', 'partner_lead', 'signup', 'offer_response', 'pickup', 'photo_request', 'sorting_request', 'trade']::text[])
);
create table public.staff_apns_devices (
  id uuid primary key default gen_random_uuid(),
  kinds text[] not null,
  updated_at timestamptz not null default now(),
  constraint staff_apns_devices_kinds_check check (kinds <@ array['order', 'buying_lead', 'partner_lead', 'signup', 'offer_response', 'pickup', 'photo_request', 'sorting_request', 'trade']::text[])
);
insert into public.staff_push_subscriptions (kinds) values (array['order', 'pickup']), (array['trade']);
insert into public.staff_apns_devices (kinds) values (array['order']);
`;

// oxlint-disable-next-line typescript/no-explicit-any
type Row = Record<string, any>;
let db: PGlite;
const one = async (q: string, params?: unknown[]): Promise<Row> => (await db.query<Row>(q, params)).rows[0];
async function errorOf(statement: string, params?: unknown[]): Promise<string | null> {
  try {
    await db.query(statement, params);
    return null;
  } catch (e) {
    return (e as { message?: string }).message ?? "error";
  }
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(STANDINS);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // safe to run twice
});
afterAll(() => db?.close());

describe("price alerts migration", () => {
  it("creates one settings row with the owner's defaults", async () => {
    expect(await one("select count(*)::int as n from public.price_watch_settings")).toEqual({ n: 1 });
    expect(await one("select inventory_enabled, inventory_rise_pct, inventory_min_price_cents, market_enabled, market_rise_pct, market_min_price_cents, lookback_days from public.price_watch_settings")).toEqual({
      inventory_enabled: true,
      inventory_rise_pct: 5,
      inventory_min_price_cents: 50,
      market_enabled: true,
      market_rise_pct: 10,
      market_min_price_cents: 100,
      lookback_days: 7,
    });
    expect(await errorOf("insert into public.price_watch_settings (id) values (false)")).toMatch(/check/);
  });

  it("keeps the settings inside the limits the admin form allows", async () => {
    expect(await errorOf("update public.price_watch_settings set inventory_rise_pct = 0")).toMatch(/check/);
    expect(await errorOf("update public.price_watch_settings set market_rise_pct = 501")).toMatch(/check/);
    expect(await errorOf("update public.price_watch_settings set market_min_price_cents = -1")).toMatch(/check/);
    expect(await errorOf("update public.price_watch_settings set lookback_days = 3")).toMatch(/check/);
    expect(await errorOf("update public.price_watch_settings set lookback_days = 1")).toBeNull();
  });

  it("checks each price day once, and alerts can only describe a rise", async () => {
    const run = await one(
      "insert into public.price_watch_runs (price_date, source_updated_at, lookback_days) values ('2026-12-01', now(), 7) returning id, status",
    );
    expect(run.status).toBe("running");
    expect(await errorOf("insert into public.price_watch_runs (price_date, source_updated_at, lookback_days) values ('2026-12-01', now(), 7)")).toMatch(/unique|duplicate/);

    const insert = (cents: number, finish = "nonfoil") =>
      errorOf(
        `insert into public.price_alerts (run_id, scope, price_date, baseline_date, scryfall_id, finish, card_name, set_code, collector_number, baseline_cents, current_cents, change_pct)
         values ($1, 'market', '2026-12-01', '2026-11-24', '11111111-1111-4111-8111-111111111111', $3, 'Sol Ring', 'CMR', '472', 1000, $2, ($2 - 1000) / 10.0)`,
        [run.id, cents, finish],
      );
    expect(await insert(900)).toMatch(/check/); // a drop isn't an alert
    expect(await insert(1000)).toMatch(/check/);
    expect(await insert(1100)).toBeNull();
    expect(await insert(1200)).toMatch(/unique|duplicate/); // one row per card, finish and check
    expect(await insert(1200, "foil")).toBeNull();

    await db.query("delete from public.price_watch_runs where id = $1", [run.id]);
    expect(await one("select count(*)::int as n from public.price_alerts")).toEqual({ n: 0 });
  });

  it("lets staff read and nobody but the server write", async () => {
    for (const table of ["price_watch_settings", "price_watch_runs", "price_alerts"]) {
      expect(await one(`select has_table_privilege('authenticated', 'public.${table}', 'select') as ok`)).toEqual({ ok: true });
      for (const priv of ["insert", "update", "delete"]) {
        expect(await one(`select has_table_privilege('authenticated', 'public.${table}', '${priv}') as ok`)).toEqual({ ok: false });
      }
      expect(await one(`select has_table_privilege('anon', 'public.${table}', 'select') as ok`)).toEqual({ ok: false });
      expect(await one(`select relrowsecurity as on from pg_class where oid = 'public.${table}'::regclass`)).toEqual({ on: true });
    }
  });

  it("adds a private bucket for the daily price files", async () => {
    expect(await one("select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'price-snapshots'")).toEqual({
      public: false,
      file_size_limit: 20971520,
      allowed_mime_types: ["application/gzip"],
    });
  });

  it("turns price alert pushes on for every device, once, and keeps every other kind", async () => {
    const subs = (await db.query<Row>("select kinds from public.staff_push_subscriptions order by kinds")).rows.map((r) => r.kinds);
    expect(subs).toEqual([
      ["order", "pickup", "price_alert"],
      ["trade", "price_alert"],
    ]);
    expect((await one("select kinds from public.staff_apns_devices")).kinds).toEqual(["order", "price_alert"]);

    // A new device defaults to every kind the app offered at this migration
    // (later kinds come with their own migrations: 'consignment' with
    // 20261230140000), and unknown kinds are still refused.
    const fresh = await one("insert into public.staff_push_subscriptions default values returning kinds");
    expect(fresh.kinds).toEqual(expect.arrayContaining(ALL_STAFF_PUSH_KINDS.filter((k) => k !== "consignment")));
    expect(await errorOf("insert into public.staff_push_subscriptions (kinds) values (array['everything'])")).toMatch(/check/);
    expect(await errorOf("insert into public.staff_apns_devices (kinds) values (array['price_alert'])")).toBeNull();
  });
});
