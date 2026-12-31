import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { STANDINS, UPSERT } from "./helpers/tradeDbStandins";
import { CONSIGNMENT_MIGRATIONS, PROD } from "./helpers/checkoutDbStandins";
import { ALL_STAFF_PUSH_KINDS } from "../src/admin/utils/pushKinds";

// The consignor's minimum prices
// (supabase/migrations/20261230140000_consignment_consignor_minimums.sql) in
// PGlite: staff grade a card and enter its estimated value, never a minimum;
// a card can't be listed or sold until the consignor sets one from their own
// account; asking for minimums waits until every received card is decided;
// a new minimum above the listing raises it; a re-inspection asks again.

const read = (f: string) => readFileSync(new URL(`../supabase/migrations/${f}.sql`, import.meta.url), "utf8");
const MIGRATIONS = [
  ...CONSIGNMENT_MIGRATIONS,
  "20261029120000_consignment_sales",
  "20261230120000_consignment_shipping_risk",
  "20261230130000_consignment_inspection_five_days",
  "20261230140000_consignment_consignor_minimums",
  "20261230150000_consignment_minimum_trigger_grants",
].map(read);

// oxlint-disable-next-line typescript/no-explicit-any
type Row = Record<string, any>;

let db: PGlite;
const one = async (q: string, params?: unknown[]): Promise<Row> => (await db.query<Row>(q, params)).rows[0];
async function errorOf(statement: string, params?: unknown[]): Promise<{ code?: string; message?: string } | null> {
  try {
    await db.query(statement, params);
    return null;
  } catch (e) {
    return e as { code?: string; message?: string };
  }
}
const asRole = (role: string) => db.query(`select set_config('test.role', $1, false)`, [role]);
const asUser = (uid: string) => db.query(`select set_config('test.uid', $1, false)`, [uid]);
async function asService<T>(fn: () => Promise<T>): Promise<T> {
  await asRole("service_role");
  try {
    return await fn();
  } finally {
    await asRole("");
  }
}
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

const pat = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const eve = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const RENDERED = "## 1. Parties\n\n" + "Consignment terms. ".repeat(20);
const ACKS = { esign: true, reviewed: true, commission: true, deductions: true, shipping_liability: true, inspection: true, term: true, estimates: true };
const TERMS = { commissionTiers: [{ maxPriceCents: 15000, rateBps: 2000 }, { maxPriceCents: null, rateBps: 1000 }], inspectionDays: 5 };

let consignmentId: string;
let solLot: string; // 3 copies
let jaceLot: string; // 1 copy
let boltLot: string; // 1 copy, inspected last

const lot = (id: string) => one(`select * from public.consignment_lots where id = $1`, [id]);
const mine = async () => {
  await asUser(pat);
  try {
    return (await one(`select public.my_consignments() as m`)).m[0];
  } finally {
    await asUser("");
  }
};
const setMins = (prices: unknown, user = pat, id?: string) =>
  db.query<Row>(`select public.consignment_set_min_prices($1, $2, 'Pat@X.com', $3::jsonb) as r`, [id ?? consignmentId, user, JSON.stringify(prices)]).then(
    (r) => r.rows[0].r,
  );
const ask = (remind: boolean) =>
  db.query<Row>(`select public.consignment_request_minimums($1, 'jacob', $2) as r`, [consignmentId, remind]).then((r) => r.rows[0].r);
const accept = (id: string, qty: number, estimate: number, min: number | null = null) =>
  db.query(`select public.consignment_inspect_lot($1, 'accept', $2, 'LP', null, $3, $4, null, false, 'jacob')`, [id, qty, estimate, min]);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(STANDINS);
  await db.exec(UPSERT);
  await db.exec(`create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;`);
  await db.exec(PROD);
  for (const sql of MIGRATIONS) await db.exec(sql);

  await db.query(`insert into auth.users (id, email) values ($1, 'pat@x.com'), ($2, 'eve@x.com')`, [pat, eve]);
  const consignor = await one(`insert into public.consignors (legal_name, email) values ('Pat Consignor', 'pat@x.com') returning id`);
  consignmentId = (await one(`insert into public.consignments (consignor_id) values ($1) returning id`, [consignor.id])).id;
  const versionId = (await one(`insert into public.consignment_agreement_versions (version_number, body_md) values (2, $1) returning id`, [RENDERED])).id;

  await asService(async () => {
    await db.query(`select public.consignment_publish_version($1, 'jacob')`, [versionId]);
    const agreementId = (
      await one(`select public.consignment_create_invitation($1, $2, $3, $4::jsonb, 'pat@x.com', $5, now() + interval '14 days', 'jacob') as id`, [
        consignmentId,
        versionId,
        RENDERED,
        JSON.stringify(TERMS),
        "a".repeat(64),
      ])
    ).id;
    await db.query(
      `select public.consignment_sign_agreement($1, $2, 'pat@x.com', 'Pat Consignor', 'pat consignor', $3::jsonb, $4::jsonb, true, $5, '203.0.113.9', 'Mozilla/5.0')`,
      [agreementId, pat, JSON.stringify(ACKS), JSON.stringify({ website: true, tcgplayer: false, ebay: true }), sha(RENDERED)],
    );
    const line = (cardName: string, cn: string, quantity: number) => ({
      scryfallId: null, oracleId: null, cardName, setCode: "CMR", setName: "Commander Legends", collectorNumber: cn,
      finish: "nonfoil", declaredCondition: "NM", quantity, listPriceCents: 999, minPriceCents: 500,
    });
    await db.query(`select public.consignment_receive($1, $2::jsonb, 'mail', null, null, null, 'jacob')`, [
      consignmentId,
      JSON.stringify([line("Sol Ring", "472", 3), line("Jace, the Mind Sculptor", "999", 1), line("Lightning Bolt", "100", 1)]),
    ]);
    solLot = (await one(`select id from public.consignment_lots where card_name = 'Sol Ring'`)).id;
    jaceLot = (await one(`select id from public.consignment_lots where card_name like 'Jace%'`)).id;
    boltLot = (await one(`select id from public.consignment_lots where card_name = 'Lightning Bolt'`)).id;
  });
});

afterAll(async () => {
  await db?.close();
});

describe("inspection", () => {
  it("refuses a minimum from staff: the consignor sets it", async () => {
    const err = await asService(() => errorOf(`select public.consignment_inspect_lot($1, 'accept', 3, 'LP', null, 225, 175, null, false, 'jacob')`, [solLot]));
    expect(err?.code).toBe("GC045");
    expect(err?.message).toMatch(/consignor sets their own minimum/);
  });

  it("records the grade and estimated value, leaving the minimum (even one typed at receiving) unset", async () => {
    await asService(async () => {
      await accept(solLot, 3, 225);
      await accept(jaceLot, 1, 20000);
    });
    expect(await lot(solLot)).toMatchObject({
      status: "accepted",
      condition: "LP",
      estimated_value_cents: 225,
      list_price_cents: 225,
      min_price_cents: null,
      min_price_set_at: null,
    });
    const event = await one(`select details from public.consignment_lot_events where lot_id = $1 and event = 'accepted'`, [solLot]);
    expect(event.details).toMatchObject({ estimatedValueCents: 225 });
    expect(event.details).not.toHaveProperty("minPriceCents");
  });

  it("shows the consignor the grade, the estimate and that a minimum is needed", async () => {
    const card = (await mine()).cards.find((c: Row) => c.cardName === "Sol Ring");
    expect(card).toMatchObject({ status: "accepted", condition: "LP", estimatedValueCents: 225, minPriceCents: null, minPriceSetAt: null, needsMinimum: true });
    const bolt = (await mine()).cards.find((c: Row) => c.cardName === "Lightning Bolt");
    expect(bolt).toMatchObject({ status: "received", needsMinimum: false, estimatedValueCents: null });
  });
});

describe("nothing sells without a minimum", () => {
  it("won't list a card waiting for its minimum", async () => {
    const err = await asService(() => errorOf(`select public.consignment_list_lot($1, 1, null, 'jacob')`, [solLot]));
    expect(err?.code).toBe("GC067");
    expect(err?.message).toMatch(/waiting for the consignor's minimum price/);
    expect((await one(`select count(*)::int as n from public.inventory_items where consignment_lot_id = $1`, [solLot])).n).toBe(0);
  });

  it("won't record a marketplace sale of one either", async () => {
    const err = await asService(() =>
      errorOf(`select public.consignment_record_external_sale($1, 'ebay', 1, 25000, now(), 'ORDER-1', 3300, 0, 500, null, 'jacob')`, [jaceLot]),
    );
    expect(err?.code).toBe("GC067");
  });
});

describe("asking for minimums", () => {
  it("waits until every received card is decided", async () => {
    expect(await asService(() => ask(false))).toEqual({ ready: false });
  });

  it("then lists every accepted card waiting, once, and records the ask", async () => {
    await asService(() => db.query(`select public.consignment_inspect_lot($1, 'reject', null, null, null, null, null, 'Counterfeit', false, 'jacob')`, [boltLot]));
    const r = await asService(() => ask(false));
    expect(r).toMatchObject({ ready: true, consignmentNumber: 1001, consignorName: "Pat Consignor", email: "pat@x.com" });
    expect(r.cards.map((c: Row) => [c.cardName, c.condition, c.quantity, c.estimatedValueCents])).toEqual([
      ["Jace, the Mind Sculptor", "LP", 1, 20000],
      ["Sol Ring", "LP", 3, 225],
    ]);
    expect((await lot(solLot)).min_price_requested_at).not.toBeNull();
    expect((await one(`select count(*)::int as n from public.consignment_lot_events where event = 'minimum_requested'`)).n).toBe(2);
    // Asked already: the automatic ask doesn't repeat; staff's reminder does.
    expect(await asService(() => ask(false))).toEqual({ ready: false });
    expect((await asService(() => ask(true))).cards).toHaveLength(2);
  });

  it("is only for the service role", async () => {
    expect((await errorOf(`select public.consignment_request_minimums($1, 'x', true)`, [consignmentId]))?.code).toBe("42501");
  });
});

describe("the consignor sets minimums", () => {
  it("is only for the service role, and only the consignor's own account", async () => {
    expect((await errorOf(`select public.consignment_set_min_prices($1, $2, 'pat@x.com', '[]'::jsonb)`, [consignmentId, pat]))?.code).toBe("42501");
    await asService(async () => {
      const err = await errorOf(`select public.consignment_set_min_prices($1, $2, 'eve@x.com', $3::jsonb)`, [
        consignmentId,
        eve,
        JSON.stringify([{ lotId: solLot, minPriceCents: 100 }]),
      ]);
      expect(err?.code).toBe("GC030");
    });
  });

  it("refuses amounts that aren't whole cents from $0.01 to $1,000,000, cards from elsewhere, and rejected cards", async () => {
    await asService(async () => {
      for (const bad of [0, -5, 1.5, "200", null, 100000001]) {
        expect((await errorOf(`select public.consignment_set_min_prices($1, $2, 'pat@x.com', $3::jsonb)`, [consignmentId, pat, JSON.stringify([{ lotId: solLot, minPriceCents: bad }])]))?.code).toBe("GC038");
      }
      expect((await errorOf(`select public.consignment_set_min_prices($1, $2, 'pat@x.com', '[]'::jsonb)`, [consignmentId, pat]))?.code).toBe("GC038");
      const elsewhere = await errorOf(`select public.consignment_set_min_prices($1, $2, 'pat@x.com', $3::jsonb)`, [
        consignmentId,
        pat,
        JSON.stringify([{ lotId: "00000000-0000-4000-8000-000000000000", minPriceCents: 100 }]),
      ]);
      expect(elsewhere?.code).toBe("GC030");
      const rejected = await errorOf(`select public.consignment_set_min_prices($1, $2, 'pat@x.com', $3::jsonb)`, [consignmentId, pat, JSON.stringify([{ lotId: boltLot, minPriceCents: 100 }])]);
      expect(rejected?.code).toBe("GC031");
    });
    expect((await lot(solLot)).min_price_set_at).toBeNull(); // nothing half-saved
  });

  it("saves each minimum with who and when, and says what's still waiting", async () => {
    const r = await asService(() => setMins([{ lotId: solLot, minPriceCents: 175 }]));
    expect(r).toMatchObject({ consignmentNumber: 1001, stillWaiting: 1 });
    expect(r.updated).toEqual([
      { lotId: solLot, cardName: "Sol Ring", minPriceCents: 175, previousMinPriceCents: null, estimatedValueCents: 225, listPriceRaisedTo: null, listed: false },
    ]);
    expect(await lot(solLot)).toMatchObject({ min_price_cents: 175, min_price_set_by: "pat@x.com", list_price_cents: 225 });
    expect((await lot(solLot)).min_price_set_at).not.toBeNull();
    const card = (await mine()).cards.find((c: Row) => c.cardName === "Sol Ring");
    expect(card).toMatchObject({ minPriceCents: 175, needsMinimum: false });
    const event = await one(`select actor, details from public.consignment_lot_events where lot_id = $1 and event = 'minimum_set'`, [solLot]);
    expect(event).toEqual({ actor: "pat@x.com", details: { minPriceCents: 175, previousMinPriceCents: null, estimatedValueCents: 225, listPriceRaisedTo: null } });
  });

  it("lets the card be listed, never below the minimum", async () => {
    await asService(async () => {
      expect((await errorOf(`select public.consignment_list_lot($1, 1, 150, 'jacob')`, [solLot]))?.code).toBe("GC051");
      await db.query(`select public.consignment_list_lot($1, 2, null, 'jacob')`, [solLot]);
    });
    expect(await one(`select price_cents, quantity from public.inventory_items where consignment_lot_id = $1`, [solLot])).toEqual({ price_cents: 225, quantity: 2 });
  });

  it("raises the listing when a new minimum is above it, and leaves it when the minimum drops", async () => {
    const up = await asService(() => setMins([{ lotId: solLot, minPriceCents: 300 }]));
    expect(up.updated[0]).toMatchObject({ minPriceCents: 300, previousMinPriceCents: 175, listPriceRaisedTo: 300, listed: true });
    expect(await lot(solLot)).toMatchObject({ min_price_cents: 300, list_price_cents: 300 });
    expect((await one(`select price_cents from public.inventory_items where consignment_lot_id = $1`, [solLot])).price_cents).toBe(300);

    const down = await asService(() => setMins([{ lotId: solLot, minPriceCents: 200 }]));
    expect(down.updated[0]).toMatchObject({ minPriceCents: 200, listPriceRaisedTo: null });
    expect((await one(`select price_cents from public.inventory_items where consignment_lot_id = $1`, [solLot])).price_cents).toBe(300);
    // Listing more copies works now that a minimum is set.
    await asService(() => db.query(`select public.consignment_list_lot($1, 1, null, 'jacob')`, [solLot]));
    expect((await one(`select quantity from public.inventory_items where consignment_lot_id = $1`, [solLot])).quantity).toBe(3);
  });

  it("lets a marketplace sale be recorded once the minimum is set", async () => {
    await asService(() => setMins([{ lotId: jaceLot, minPriceCents: 18000 }]));
    const saleId = await asService(async () =>
      (await one(`select public.consignment_record_external_sale($1, 'ebay', 1, 25000, now(), 'ORDER-1', 3300, 0, 500, null, 'jacob') as id`, [jaceLot])).id,
    );
    expect(saleId).toBeTruthy();
    // A card that's all sold takes no more minimums.
    expect((await lot(jaceLot)).status).toBe("sold");
    const err = await asService(() => errorOf(`select public.consignment_set_min_prices($1, $2, 'pat@x.com', $3::jsonb)`, [consignmentId, pat, JSON.stringify([{ lotId: jaceLot, minPriceCents: 100 }])]));
    expect(err?.code).toBe("GC031");
  });

  it("asks again after a re-inspection changes the decision", async () => {
    const counter = await asService(async () => {
      await db.query(`select public.consignment_receive($1, $2::jsonb, 'mail', null, null, null, 'jacob')`, [
        consignmentId,
        JSON.stringify([{ cardName: "Counterspell", setCode: "CMR", collectorNumber: "395", finish: "nonfoil", quantity: 1 }]),
      ]);
      const id = (await one(`select id from public.consignment_lots where card_name = 'Counterspell'`)).id as string;
      await accept(id, 1, 150);
      await setMins([{ lotId: id, minPriceCents: 120 }]);
      // Reopened before it's listed, then accepted again with a new estimate.
      await db.query(`select public.consignment_inspect_lot($1, 'reopen', null, null, null, null, null, null, false, 'jacob')`, [id]);
      await accept(id, 1, 175);
      return id;
    });
    expect(await lot(counter)).toMatchObject({ estimated_value_cents: 175, min_price_cents: null, min_price_set_at: null, min_price_requested_at: null });
    expect((await mine()).cards.find((c: Row) => c.cardName === "Counterspell").needsMinimum).toBe(true);
    const reopened = await one(`select details from public.consignment_lot_events where lot_id = $1 and event = 'reopened'`, [counter]);
    expect(reopened.details.previous).toMatchObject({ estimatedValueCents: 150, minPriceCents: 120 });
  });

  it("can't change prices once the consignment has ended", async () => {
    await db.query(`select set_config('geega.consignment_write', 'on', false)`);
    await db.query(`update public.consignments set status = 'terminated' where id = $1`, [consignmentId]);
    await db.query(`select set_config('geega.consignment_write', '', false)`);
    const err = await asService(() => errorOf(`select public.consignment_set_min_prices($1, $2, 'pat@x.com', $3::jsonb)`, [consignmentId, pat, JSON.stringify([{ lotId: solLot, minPriceCents: 100 }])]));
    expect(err?.code).toBe("GC031");
  });
});

describe("staff notifications", () => {
  it("adds the consignment kind to push devices", async () => {
    expect((await one(`select kinds from public.staff_push_subscriptions limit 1`)).kinds).toContain("consignment");
    // A new device defaults to every kind the app offers.
    const fresh = await one(`insert into public.staff_push_subscriptions default values returning kinds`);
    expect(fresh.kinds).toEqual(expect.arrayContaining(ALL_STAFF_PUSH_KINDS));
    expect(await errorOf(`insert into public.staff_push_subscriptions (kinds) values (array['consignment'])`)).toBeNull();
    expect((await errorOf(`insert into public.staff_push_subscriptions (kinds) values (array['nope'])`))?.code).toBe("23514");
  });
});
