import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { STANDINS, UPSERT } from "./helpers/tradeDbStandins";
import { CONSIGNMENT_MIGRATIONS, PROD } from "./helpers/checkoutDbStandins";

// supabase/migrations/20261211050000_local_pickup_checkout.sql in PGlite: a
// signed-in customer can check out for local pickup (pay in person) while
// staff have it switched on. The order holds its cards like any order, has no
// address and no shipping, empties the cart, and isn't a checkout hold: a new
// checkout doesn't replace it and it doesn't count toward the customer's cart.

const read = (f: string) => readFileSync(new URL(`../supabase/migrations/${f}.sql`, import.meta.url), "utf8");
/** One function's definition, as production has it, from the migration that last defined it. */
function fn(file: string, name: string): string {
  const sql = read(file);
  const start = sql.indexOf(`create or replace function public.${name}(`);
  const end = sql.indexOf("$function$;", start) + "$function$;".length;
  if (start < 0 || end < start) throw new Error(`${name} not found in ${file}`);
  return sql.slice(start, end);
}

// What production has that these functions read: the store settings row,
// yard sales, carts, and the cancelled_at column cancel_unpaid_order stamps.
const STORE = `
create table public.store_settings (
  id boolean primary key default true check (id),
  orders_paused boolean not null default false,
  orders_paused_message text not null default 'Away',
  orders_paused_until timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.store_settings default values;
create table public.yard_sales (id uuid primary key default gen_random_uuid(), started_at timestamptz not null default now(),
  ends_at timestamptz not null, ended_at timestamptz);
create table public.carts (id uuid primary key default gen_random_uuid(), user_id uuid unique);
create table public.cart_items (id uuid primary key default gen_random_uuid(), cart_id uuid not null,
  inventory_item_id uuid not null, quantity integer not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
alter table public.orders add column cancelled_at timestamptz;
`;

// oxlint-disable-next-line typescript/no-explicit-any
type Row = Record<string, any>;
let db: PGlite;
const one = async (q: string, params?: unknown[]): Promise<Row> => (await db.query<Row>(q, params)).rows[0];
const all = async (q: string, params?: unknown[]): Promise<Row[]> => (await db.query<Row>(q, params)).rows;
async function errorOf(statement: string, params?: unknown[]): Promise<{ code?: string; message?: string } | null> {
  try {
    await db.query(statement, params);
    return null;
  } catch (e) {
    return e as { code?: string; message?: string };
  }
}
const asRole = (role: string) => db.query(`select set_config('test.role', $1, false)`, [role]);
const asUser = (uid: string | null) => db.query(`select set_config('test.uid', $1, false)`, [uid ?? ""]);

const BUYER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GHOST = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // an anonymous session
const cards: Record<string, string> = {};
let cartId: string;

const stock = async (name: string) =>
  (await one(`select quantity from public.inventory_items where id = $1`, [cards[name]])).quantity as number;
async function fillCart(lines: [string, number][]) {
  await db.query(`delete from public.cart_items where cart_id = $1`, [cartId]);
  for (const [name, qty] of lines) {
    await db.query(`insert into public.cart_items (cart_id, inventory_item_id, quantity) values ($1, $2, $3)`, [
      cartId,
      cards[name],
      qty,
    ]);
  }
}
const cartCount = async () => (await one(`select count(*)::int as n from public.cart_items where cart_id = $1`, [cartId])).n;
const setPickup = (on: boolean, note = "") =>
  db.query(`update public.store_settings set local_pickup_enabled = $1, local_pickup_note = $2`, [on, note]);
const placePickup = (credit = 0) => one(`select * from public.checkout_create_pickup_order($1)`, [credit]);
const placeShipped = () =>
  one(
    `select * from public.checkout_create_order('pwe', 0, 'Buyer', '1 Main St', null, 'Kansas City', 'MO', '64105', 'US')`,
  );
const order = (id: string) => one(`select * from public.orders where id = $1`, [id]);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(STANDINS);
  await db.exec(UPSERT);
  await db.exec(
    `create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;`,
  );
  await db.exec(PROD);
  for (const f of CONSIGNMENT_MIGRATIONS) await db.exec(read(f));
  await db.exec(read("20261029120000_consignment_sales"));
  await db.exec(read("20261117120000_member_discount_cash_orders_only"));
  await db.exec(STORE);
  await db.exec(read("20261123210000_max_order_lines_setting"));
  await db.exec(read("20261127233000_cart_regular_price"));
  await db.exec(fn("20260924050000_checkout_holds_expire_and_keep_cart", "cancel_unpaid_order"));
  await db.exec(fn("20260924050000_checkout_holds_expire_and_keep_cart", "mark_order_paid"));
  for (let i = 0; i < 2; i++) await db.exec(read("20261211050000_local_pickup_checkout")); // safe twice

  await db.query(`insert into auth.users (id, email, is_anonymous) values ($1, 'buyer@x.com', false), ($2, null, true)`, [
    BUYER,
    GHOST,
  ]);
  cartId = (await one(`insert into public.carts (user_id) values ($1) returning id`, [BUYER])).id;

  await asRole("service_role");
  for (const [name, cn, price] of [
    ["Sol Ring", "1", 200],
    ["Arcane Signet", "2", 300],
    ["Mana Crypt", "3", 9000],
  ] as const) {
    cards[name] = (
      await one(
        `select (public.admin_upsert_inventory(null, null, $1, 'CMR', 'Commander Legends', $2, 'common', null, null, 'NM', 'nonfoil', 5, $3)).id as id`,
        [name, cn, price],
      )
    ).id;
  }
  await asRole("");
}, 60_000);
afterAll(() => db?.close());

describe("local pickup checkout", () => {
  it("is off until staff switch it on, and refuses before touching the cart", async () => {
    expect(await one(`select * from public.checkout_pickup_option()`)).toEqual({ enabled: false, note: "" });
    await fillCart([["Sol Ring", 1]]);
    await asUser(BUYER);
    const err = await errorOf(`select * from public.checkout_create_pickup_order(0)`);
    expect(err?.code).toBe("P0011");
    expect(err?.message).toBe("local pickup unavailable");
    expect(await cartCount()).toBe(1);
    expect((await one(`select count(*)::int as n from public.orders`)).n).toBe(0);
    expect(await stock("Sol Ring")).toBe(5);
  });

  it("tells the checkout page when it's on, with the note", async () => {
    await setPickup(true, "Venmo @geega-games, pick up at the shop");
    expect(await one(`select * from public.checkout_pickup_option()`)).toEqual({
      enabled: true,
      note: "Venmo @geega-games, pick up at the shop",
    });
    expect((await errorOf(`update public.store_settings set local_pickup_note = repeat('x', 501)`))?.code).toBe("23514");
  });

  it("places the cart as an unpaid pickup order: no address, no shipping, cards held, cart emptied", async () => {
    await fillCart([
      ["Sol Ring", 2],
      ["Arcane Signet", 1],
    ]);
    await asUser(BUYER);
    const placed = await placePickup();
    expect(placed).toMatchObject({ subtotal_cents: 700, shipping_cents: 0, store_credit_used_cents: 0 });
    // The member discount applies as it does to any signed-in order: 5% of $7.
    expect(placed.total_cents).toBe(665);
    expect(placed.amount_due_cents).toBe(665);

    const o = await order(placed.order_id);
    expect(o).toMatchObject({
      channel: "online",
      user_id: BUYER,
      email: "buyer@x.com",
      shipping_method: null,
      ship_recipient: null,
      ship_line1: null,
      ship_city: null,
      ship_state: null,
      ship_postal_code: null,
      ship_country: null,
      status: "pending_payment",
      payment_status: "unpaid",
      payment_provider: null,
      discount_cents: 35,
    });
    expect(await stock("Sol Ring")).toBe(3);
    expect(await stock("Arcane Signet")).toBe(4);
    expect(await cartCount()).toBe(0);
  });

  it("stays a pickup order (no shipping) when the cards would have shipped free", async () => {
    await fillCart([["Mana Crypt", 1]]);
    await asUser(BUYER);
    const placed = await placePickup();
    expect(placed.shipping_cents).toBe(0);
    expect((await order(placed.order_id)).shipping_method).toBeNull();
  });

  it("isn't replaced when the customer checks out again, and doesn't count toward their cart", async () => {
    const pickups = await all(
      `select id from public.orders where user_id = $1 and shipping_method is null and status = 'pending_payment'`,
      [BUYER],
    );
    expect(pickups).toHaveLength(2);

    // A shipped checkout for another Sol Ring: the pickup orders stay put.
    await fillCart([["Sol Ring", 1]]);
    await asUser(BUYER);
    const shipped = await placeShipped();
    expect(shipped.amount_due_cents).toBeGreaterThan(0);
    for (const p of pickups) expect((await order(p.id)).status).toBe("pending_payment");

    // What the cart may hold: public stock plus their own unpaid checkout
    // (1, from the shipped order), never their pickup order's 2.
    expect(await stock("Sol Ring")).toBe(2);
    const avail = await one(`select quantity from public.cart_item_availability($1::uuid[])`, [[cards["Sol Ring"]]]);
    expect(avail.quantity).toBe(3);

    // Checking out again replaces the earlier unpaid shipped checkout only.
    await asUser(BUYER);
    await placeShipped();
    expect((await order(shipped.order_id)).status).toBe("cancelled");
    for (const p of pickups) expect((await order(p.id)).status).toBe("pending_payment");
  });

  it("is paid like any order: mark_order_paid keeps the cards sold", async () => {
    const [p] = await all(
      `select id from public.orders where user_id = $1 and shipping_method is null and status = 'pending_payment' order by created_at limit 1`,
      [BUYER],
    );
    const before = await stock("Arcane Signet");
    await db.query(`select public.mark_order_paid($1, 'manual', 'Venmo — local pickup')`, [p.id]);
    expect(await order(p.id)).toMatchObject({
      status: "paid",
      payment_status: "paid",
      payment_provider: "manual",
      payment_reference: "Venmo — local pickup",
    });
    expect(await stock("Arcane Signet")).toBe(before);
  });

  it("gives its cards back when cancelled unpaid", async () => {
    const [p] = await all(
      `select id from public.orders where user_id = $1 and shipping_method is null and status = 'pending_payment'`,
      [BUYER],
    );
    expect(await stock("Mana Crypt")).toBe(4);
    await db.query(`select public.cancel_unpaid_order($1, 'Cancelled by staff')`, [p.id]);
    expect((await order(p.id)).status).toBe("cancelled");
    expect(await stock("Mana Crypt")).toBe(5);
  });

  it("is paid on the spot when store credit covers it", async () => {
    await db.query(
      `insert into public.store_credit_transactions (user_id, amount_cents, type, reason) values ($1, 1000, 'admin_adjustment', 'test')`,
      [BUYER],
    );
    await fillCart([["Arcane Signet", 1]]);
    await asUser(BUYER);
    const placed = await placePickup(1000);
    expect(placed).toMatchObject({ total_cents: 300, store_credit_used_cents: 300, amount_due_cents: 0 });
    expect(await order(placed.order_id)).toMatchObject({
      status: "paid",
      payment_status: "paid",
      payment_provider: "store_credit",
      shipping_method: null,
      discount_cents: 0, // no member discount on orders that use store credit
    });
    expect(await cartCount()).toBe(0);
  });

  it("is for accounts only: no guests, no anonymous sessions", async () => {
    await asRole("service_role");
    const guest = await errorOf(
      `select * from public.checkout_place_order_core(null, 'guest@x.com', $1::jsonb, null, 0, null, null, null, null, null, null, null)`,
      [JSON.stringify([{ inventory_item_id: cards["Sol Ring"], quantity: 1 }])],
    );
    await asRole("");
    expect(guest?.code).toBe("P0011");
    expect(guest?.message).toBe("local pickup needs an account");

    await db.query(`insert into public.carts (user_id) values ($1)`, [GHOST]);
    await asUser(GHOST);
    const ghost = await errorOf(`select * from public.checkout_create_pickup_order(0)`);
    expect(ghost?.code).toBe("P0011");
    expect(ghost?.message).toBe("local pickup needs an account");
  });

  it("stops the moment staff switch it off", async () => {
    await setPickup(false);
    await fillCart([["Sol Ring", 1]]);
    await asUser(BUYER);
    expect((await errorOf(`select * from public.checkout_create_pickup_order(0)`))?.message).toBe(
      "local pickup unavailable",
    );
    // Even straight through the core (the server's own path).
    await asRole("service_role");
    const err = await errorOf(
      `select * from public.checkout_place_order_core($1, 'buyer@x.com', $2::jsonb, null, 0, null, null, null, null, null, null, null)`,
      [BUYER, JSON.stringify([{ inventory_item_id: cards["Sol Ring"], quantity: 1 }])],
    );
    await asRole("");
    expect(err?.message).toBe("local pickup unavailable");
    expect(await cartCount()).toBe(1);
  });

  it("leaves shipped orders exactly as they were: an address is still required", async () => {
    await asRole("service_role");
    const err = await errorOf(
      `select * from public.checkout_place_order_core($1, 'buyer@x.com', $2::jsonb, 'tracked', 0, null, null, null, null, null, null, null)`,
      [BUYER, JSON.stringify([{ inventory_item_id: cards["Sol Ring"], quantity: 1 }])],
    );
    await asRole("");
    expect(err?.code).toBe("P0009");
  });

  it("won't store an online order with an address but no shipping method", async () => {
    const err = await errorOf(
      `insert into public.orders (user_id, email, channel, shipping_method, subtotal_cents, total_cents, amount_due_cents, ship_line1)
       values ($1, 'buyer@x.com', 'online', null, 100, 100, 100, '1 Main St')`,
      [BUYER],
    );
    expect(err?.code).toBe("23514");
    const charged = await errorOf(
      `insert into public.orders (user_id, email, channel, shipping_method, subtotal_cents, shipping_cents, total_cents, amount_due_cents)
       values ($1, 'buyer@x.com', 'online', null, 100, 550, 650, 650)`,
      [BUYER],
    );
    expect(charged?.code).toBe("23514");
  });
});
