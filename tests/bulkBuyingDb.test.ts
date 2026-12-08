import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

// supabase/migrations/20261208220000_bulk_acquisition.sql in PGlite: nothing is
// published until the owner sets a rate and turns the estimate on, shoppers
// can't read or write the tables, the new lead columns only take sensible
// values, the visit counts are staff-only, and the rollback undoes it all.

const MIGRATION = readFileSync(new URL("../supabase/migrations/20261208220000_bulk_acquisition.sql", import.meta.url), "utf8");
const ROLLBACK = readFileSync(
  new URL("../supabase/rollbacks/20261208220000_bulk_acquisition.down.sql", import.meta.url),
  "utf8",
);

// What production has that the migration touches. is_staff() reads a setting
// so a test can switch who is asking.
const STANDINS = `
create role anon; create role authenticated; create role service_role bypassrls;
grant usage on schema public to anon, authenticated, service_role;
create schema auth;
create table auth.users (id uuid primary key);
create function public.is_staff() returns boolean language sql stable as
  $$ select coalesce(current_setting('test.staff', true), '') = 'yes' $$;
create function public.tg_set_updated_at() returns trigger language plpgsql as
  $$ begin new.updated_at := now(); return new; end $$;
create table public.sell_submissions (id uuid primary key default gen_random_uuid(), first_name text);
create table public.site_page_views (
  id bigint generated always as identity primary key, viewed_at timestamptz not null default now(),
  visitor_hash text not null, path text not null, referrer_host text, utm_source text, is_bot boolean not null default false
);
create function public.site_visits(p_start timestamptz, p_end timestamptz)
returns table (day date, visitor_hash text, is_person boolean, referrer_host text, utm_source text)
language sql stable as $$
  select date_trunc('day', v.viewed_at)::date, v.visitor_hash, not bool_or(v.is_bot),
    (array_agg(v.referrer_host order by v.viewed_at, v.id))[1], (array_agg(v.utm_source order by v.viewed_at, v.id))[1]
  from public.site_page_views v where v.viewed_at >= p_start and v.viewed_at < p_end group by 1, 2
$$;
insert into public.sell_submissions (first_name) values ('Before');
`;

// oxlint-disable-next-line typescript/no-explicit-any
type Row = Record<string, any>;
let db: PGlite;
const one = async (q: string): Promise<Row> => (await db.query<Row>(q)).rows[0];
async function errorOf(statement: string): Promise<string | null> {
  try {
    await db.query(statement);
    return null;
  } catch (e) {
    return (e as { message?: string }).message ?? "error";
  }
}
/** Runs as a visitor ("anon") or a signed-in customer ("authenticated"). */
async function as<T>(role: string, staff: boolean, fn: () => Promise<T>): Promise<T> {
  await db.exec(`set role ${role}; select set_config('test.staff', '${staff ? "yes" : ""}', false);`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; select set_config('test.staff', '', false);`);
  }
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(STANDINS);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // safe to run twice
});
afterAll(() => db?.close());

describe("bulk acquisition migration", () => {
  it("leaves existing leads alone", async () => {
    expect(await one("select first_name, estimated_card_count, expected_resale_cents from public.sell_submissions")).toEqual({
      first_name: "Before",
      estimated_card_count: null,
      expected_resale_cents: null,
    });
  });

  it("starts with no rates and the estimate off", async () => {
    expect(await one("select count(*)::int n, count(rate_per_thousand_cents)::int priced, bool_or(active) live from public.bulk_buy_rates")).toEqual({
      n: 6,
      priced: 0,
      live: false,
    });
    const pub = await as("anon", false, () => one("select public.bulk_buy_public() as r"));
    expect(pub.r).toEqual({ estimatorEnabled: false, rates: [], minimumCards: null, shippingNote: null });
  });

  it("won't show a rate that hasn't been set", async () => {
    expect(await errorOf("update public.bulk_buy_rates set active = true where category = 'rares'")).toMatch(/active_needs_rate/);
  });

  it("shows shoppers active rates only while the estimate is on", async () => {
    await db.exec(`
      update public.bulk_buy_rates set rate_per_thousand_cents = 123, active = true where category = 'commons_uncommons';
      update public.bulk_buy_rates set rate_per_thousand_cents = 999 where category = 'foils';
      update public.bulk_buy_settings set minimum_cards = 1000, shipping_note = 'Ask first';`);
    const off = await as("anon", false, () => one("select public.bulk_buy_public() as r"));
    expect(off.r).toEqual({ estimatorEnabled: false, rates: [], minimumCards: null, shippingNote: null });

    await db.exec("update public.bulk_buy_settings set estimator_enabled = true");
    const on = await as("anon", false, () => one("select public.bulk_buy_public() as r"));
    expect(on.r).toEqual({
      estimatorEnabled: true,
      rates: [{ category: "commons_uncommons", ratePerThousandCents: 123 }],
      minimumCards: 1000,
      shippingNote: "Ask first",
    });
  });

  it("keeps shoppers and customers out of the tables", async () => {
    for (const role of ["anon", "authenticated"]) {
      await as(role, false, async () => {
        expect(await errorOf("update public.bulk_buy_rates set rate_per_thousand_cents = 1"), role).toMatch(/permission denied/);
        expect(await errorOf("update public.bulk_buy_settings set estimator_enabled = true"), role).toMatch(/permission denied/);
        expect(await errorOf("insert into public.bulk_buy_rates (category) values ('rares')"), role).toMatch(/permission denied/);
      });
    }
    await as("anon", false, async () => expect(await errorOf("select * from public.bulk_buy_rates")).toMatch(/permission denied/));
    // A signed-in customer may ask, and sees nothing; staff see every rate.
    expect((await as("authenticated", false, () => one("select count(*)::int n from public.bulk_buy_rates"))).n).toBe(0);
    expect((await as("authenticated", true, () => one("select count(*)::int n from public.bulk_buy_rates"))).n).toBe(6);
  });

  it("only takes sensible answers about a collection", async () => {
    expect(await errorOf("update public.sell_submissions set estimated_card_count = 40000, sorted_state = 'unsorted', overall_condition = 'mixed', asking_price_cents = 50000")).toBeNull();
    expect(await errorOf("update public.sell_submissions set sorted_state = 'alphabetical'")).toMatch(/bulk_fields_check/);
    expect(await errorOf("update public.sell_submissions set estimated_card_count = -5")).toMatch(/bulk_fields_check/);
    expect(await errorOf("update public.sell_submissions set acquisition_cost_cents = -1")).toMatch(/bulk_fields_check/);
  });

  it("counts people on the sell pages for staff only", async () => {
    await db.exec(`insert into public.site_page_views (visitor_hash, path, referrer_host, is_bot) values
      ('a', '/sell-bulk-mtg-cards', 'google.com', false), ('a', '/sell-bulk-mtg-cards', null, false), ('a', '/guides/x', null, false),
      ('b', '/sell-my-collection', null, false),
      ('c', '/shop', 'google.com', false),
      ('bot', '/sell-my-collection', 'google.com', true);`);
    expect(await as("authenticated", false, () => errorOf("select public.admin_sell_visits(30)"))).toMatch(/not authorized/);
    expect(await as("anon", false, () => errorOf("select public.admin_sell_visits(30)"))).toMatch(/permission denied/);

    const { r } = await as("authenticated", true, () => one("select public.admin_sell_visits(30) as r"));
    expect(r.sources).toEqual(
      expect.arrayContaining([
        { referrerHost: "google.com", utmSource: null, visits: 1 },
        { referrerHost: null, utmSource: null, visits: 1 },
      ]),
    );
    expect(r.sources).toHaveLength(2); // not the shopper, not the bot
    expect(r.pages).toEqual(
      expect.arrayContaining([
        { path: "/sell-bulk-mtg-cards", visits: 1, fromSearch: 1 },
        { path: "/sell-my-collection", visits: 1, fromSearch: 0 },
      ]),
    );
  });

  it("can be undone, and redone", async () => {
    await db.exec(ROLLBACK);
    expect(await errorOf("select asking_price_cents from public.sell_submissions")).toMatch(/does not exist/);
    expect(await errorOf("select * from public.bulk_buy_rates")).toMatch(/does not exist/);
    expect((await one("select first_name from public.sell_submissions")).first_name).toBe("Before");
    await db.exec(MIGRATION);
    expect((await one("select count(*)::int n from public.bulk_buy_rates")).n).toBe(6);
  });
});
