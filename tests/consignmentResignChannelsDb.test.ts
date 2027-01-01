import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { STANDINS, UPSERT } from "./helpers/tradeDbStandins";
import { CONSIGNMENT_MIGRATIONS, PROD } from "./helpers/checkoutDbStandins";

// Signing an updated agreement, and turning sales channels off or on
// (supabase/migrations/20261231120000_consignment_resign_and_channels.sql) in
// PGlite. Re-signing: a signed consignor can be sent changed text only; their
// agreement stays in force until they sign the new one, which then replaces
// it on record, records their choices again, and applies only to sales made
// afterwards. Channels: only the consignor's own account, never their last
// channel, turning one on needs their approval and fees they signed for, and
// turning the website off takes their cards off the site at once.

const read = (f: string) => readFileSync(new URL(`../supabase/migrations/${f}.sql`, import.meta.url), "utf8");
const MIGRATIONS = [
  ...CONSIGNMENT_MIGRATIONS,
  "20261029120000_consignment_sales",
  "20261230120000_consignment_shipping_risk",
  "20261230130000_consignment_inspection_five_days",
  "20261230140000_consignment_consignor_minimums",
  "20261230150000_consignment_minimum_trigger_grants",
  "20261230160000_consignment_deduction_order",
  "20261231120000_consignment_resign_and_channels",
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
const V2 = "## 1. Parties\n\n" + "Consignment terms, version two. ".repeat(10);
const V3 = "## 1. Parties\n\n" + "Consignment terms, version three. ".repeat(10);
const ACKS = { esign: true, reviewed: true, commission: true, deductions: true, shipping_liability: true, inspection: true, term: true, estimates: true };
const OLD_TERMS = { commissionTiers: [{ maxPriceCents: 15000, rateBps: 2000 }, { maxPriceCents: null, rateBps: 1000 }], inspectionDays: 5 };
const fee = { marketplaceBps: 1075, perOrderFixedCents: 30 };
const NEW_TERMS = {
  commissionTiers: [{ maxPriceCents: null, rateBps: 1500 }],
  inspectionDays: 5,
  channels: { website: fee, tcgplayer: fee, ebay: fee },
};
const APPROVAL = "I approve Geega Games selling my consigned cards on TCGplayer, with its fees (Section 3.3).";

let consignmentId: string;
let v2: string;
let v3: string;
let firstAgreement: string;
let solLot: string;
let counterLot: string;

const invite = (versionId: string, text: string, terms: unknown, hashChar: string) =>
  one(`select public.consignment_create_invitation($1, $2, $3, $4::jsonb, 'pat@x.com', $5, now() + interval '14 days', 'jacob') as id`, [
    consignmentId,
    versionId,
    text,
    JSON.stringify(terms),
    hashChar.repeat(64),
  ]).then((r) => r.id as string);
const sign = (agreementId: string, text: string, channels: Record<string, boolean>, insured = true, user = pat) =>
  db.query(
    `select public.consignment_sign_agreement($1, $2, 'pat@x.com', 'Pat Consignor', 'pat consignor', $3::jsonb, $4::jsonb, $5, $6, '203.0.113.9', 'Mozilla/5.0')`,
    [agreementId, user, JSON.stringify(insured ? ACKS : { ...ACKS, insurance_declined: true }), JSON.stringify(channels), insured, sha(text)],
  );
const setChannel = (channel: string, on: boolean, approval: string | null = null, user = pat) =>
  db.query<Row>(`select public.consignment_set_channel($1, $2, 'Pat@X.com', $3, $4, $5) as r`, [consignmentId, user, channel, on, approval]).then(
    (r) => r.rows[0].r,
  );
const elections = () => one(`select public.consignment_current_elections($1) as e`, [consignmentId]).then((r) => r.e);
const mine = async () => {
  await asUser(pat);
  try {
    return (await one(`select public.my_consignments() as m`)).m[0];
  } finally {
    await asUser("");
  }
};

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
  v2 = (await one(`insert into public.consignment_agreement_versions (version_number, body_md) values (2, $1) returning id`, [V2])).id;
  v3 = (
    await one(`insert into public.consignment_agreement_versions (version_number, body_md, change_summary) values (3, $1, 'New commission rate.') returning id`, [V3])
  ).id;

  await asService(async () => {
    await db.query(`select public.consignment_publish_version($1, 'jacob')`, [v2]);
    firstAgreement = await invite(v2, V2, OLD_TERMS, "a");
    await sign(firstAgreement, V2, { website: true, tcgplayer: false, ebay: true });
    const line = (cardName: string, cn: string, quantity: number) => ({ scryfallId: null, oracleId: null, cardName, setCode: "CMR", setName: "Commander Legends",
      collectorNumber: cn, finish: "nonfoil", declaredCondition: "NM", quantity, listPriceCents: null, minPriceCents: null });
    await db.query(`select public.consignment_receive($1, $2::jsonb, 'mail', null, null, null, 'jacob')`, [
      consignmentId,
      JSON.stringify([line("Sol Ring", "472", 3), line("Counterspell", "81", 2)]),
    ]);
    solLot = (await one(`select id from public.consignment_lots where card_name = 'Sol Ring'`)).id;
    counterLot = (await one(`select id from public.consignment_lots where card_name = 'Counterspell'`)).id;
    await db.query(`select public.consignment_inspect_lot($1, 'accept', 3, 'NM', null, 30000, null, null, false, 'jacob')`, [solLot]);
    await db.query(`select public.consignment_inspect_lot($1, 'accept', 2, 'NM', null, 2000, null, null, false, 'jacob')`, [counterLot]);
    await db.query(`select public.consignment_set_min_prices($1, $2, 'pat@x.com', $3::jsonb)`, [
      consignmentId,
      pat,
      JSON.stringify([{ lotId: solLot, minPriceCents: 20000 }, { lotId: counterLot, minPriceCents: 1500 }]),
    ]);
  });
});

afterAll(async () => {
  await db?.close();
});

describe("re-signing an updated agreement", () => {
  it("won't send a signed consignor the same text again", async () => {
    const err = await asService(() => errorOf(
      `select public.consignment_create_invitation($1, $2, $3, '{}'::jsonb, 'pat@x.com', $4, now() + interval '14 days', 'jacob')`,
      [consignmentId, v2, V2, "b".repeat(64)],
    ));
    expect(err?.code).toBe("GC031");
    expect(err?.message).toMatch(/Nothing in the agreement has changed/);
  });

  it("keeps the old terms in force while the update waits, and the sale made then keeps them", async () => {
    const before = (await one(`select status, signed_at from public.consignments where id = $1`, [consignmentId]));
    const saleId = await asService(async () => {
      await db.query(`select public.consignment_publish_version($1, 'jacob')`, [v3]);
      await invite(v3, V3, NEW_TERMS, "c");
      return (await one(`select public.consignment_record_external_sale($1, 'ebay', 1, 25000, now(), 'EB-OLD', 3000, 0, 500, null, 'jacob') as id`, [solLot])).id;
    });
    const after = await one(`select status, signed_at from public.consignments where id = $1`, [consignmentId]);
    expect(after).toEqual(before);
    expect((await one(`select public.consignment_signed_terms($1) as t`, [consignmentId])).t).toEqual(OLD_TERMS);
    expect((await one(`select commission_tiers from public.consignment_sales where id = $1`, [saleId])).commission_tiers).toEqual(OLD_TERMS.commissionTiers);
    const m = await mine();
    const pending = m.agreements.find((a: Row) => a.status === "pending");
    expect(pending).toMatchObject({ versionNumber: 3, changeSummary: "New commission rate.", supersededAt: null });
    expect(m.agreements.filter((a: Row) => a.status === "signed")).toHaveLength(1);
  });

  it("replaces the old agreement when signed: kept on record, new choices recorded, new terms for later sales", async () => {
    const pendingId = (await one(`select id from public.consignment_agreements where consignment_id = $1 and status = 'pending'`, [consignmentId])).id;
    const firstSignedAt = (await one(`select signed_at from public.consignments where id = $1`, [consignmentId])).signed_at;
    await asService(() => sign(pendingId, V3, { website: true, tcgplayer: true, ebay: false }, false));

    const old = await one(`select status, superseded_at, superseded_by from public.consignment_agreements where id = $1`, [firstAgreement]);
    expect(old.status).toBe("signed");
    expect(old.superseded_at).not.toBeNull();
    expect(old.superseded_by).toBe(pendingId);
    expect((await one(`select status, superseded_at from public.consignment_agreements where id = $1`, [pendingId]))).toEqual({ status: "signed", superseded_at: null });
    expect((await one(`select signed_at from public.consignments where id = $1`, [consignmentId])).signed_at).toEqual(firstSignedAt);
    expect((await one(`select public.consignment_signed_terms($1) as t`, [consignmentId])).t).toEqual(NEW_TERMS);
    expect(await elections()).toEqual({ channels: { website: true, tcgplayer: true, ebay: false }, additionalInsurance: false });

    const newSale = await asService(async () =>
      (await one(`select public.consignment_record_external_sale($1, 'tcgplayer', 1, 25000, now(), 'TCG-NEW', 3000, 0, 500, null, 'jacob') as id`, [solLot])).id,
    );
    expect((await one(`select commission_tiers from public.consignment_sales where id = $1`, [newSale])).commission_tiers).toEqual(NEW_TERMS.commissionTiers);
    // The eBay sale made under the old agreement still stands, with its terms.
    expect((await one(`select commission_tiers from public.consignment_sales where external_order_ref = 'EB-OLD'`)).commission_tiers).toEqual(OLD_TERMS.commissionTiers);

    const m = await mine();
    expect(m.agreements.find((a: Row) => a.id === firstAgreement).supersededAt).not.toBeNull();
  });

  it("only lets the signing flow mark an agreement replaced, once", async () => {
    const current = (await one(`select id from public.consignment_agreements where consignment_id = $1 and status = 'signed' and superseded_at is null`, [consignmentId])).id;
    expect((await errorOf(`update public.consignment_agreements set superseded_at = now(), superseded_by = $1 where id = $1`, [current]))?.code).toBe("GC026");
    expect((await errorOf(`update public.consignment_agreements set superseded_at = null, superseded_by = null where id = $1`, [firstAgreement]))?.code).toBe("GC026");
    // Only one agreement is ever in force.
    const inForce = await one(`select count(*)::int as n from public.consignment_agreements where consignment_id = $1 and status = 'signed' and superseded_at is null`, [consignmentId]);
    expect(inForce.n).toBe(1);
  });
});

describe("turning channels off and on", () => {
  it("is only for the consignor's own account", async () => {
    expect((await asService(() => errorOf(`select public.consignment_set_channel($1, $2, 'eve@x.com', 'website', false, null)`, [consignmentId, eve])))?.code).toBe("GC030");
    expect((await errorOf(`select public.consignment_set_channel($1, $2, 'pat@x.com', 'website', false, null)`, [consignmentId, pat]))?.code).toBe("42501");
  });

  it("records nothing when the channel is already that way", async () => {
    const r = await asService(() => setChannel("ebay", false));
    expect(r.changed).toBe(false);
  });

  it("turns TCGplayer off, but never the last channel", async () => {
    const r = await asService(() => setChannel("tcgplayer", false));
    expect(r).toMatchObject({ changed: true, channel: "tcgplayer", authorized: false, websiteCopiesRemoved: 0, channels: { website: true, tcgplayer: false, ebay: false } });
    const row = await one(`select source, recorded_by, note from public.consignment_channel_authorizations where consignment_id = $1 order by recorded_at desc, id desc limit 1`, [consignmentId]);
    expect(row).toEqual({ source: "consignor_request", recorded_by: "pat@x.com", note: null });
    const err = await asService(() => errorOf(`select public.consignment_set_channel($1, $2, 'pat@x.com', 'website', false, null)`, [consignmentId, pat]));
    expect(err?.code).toBe("GC031");
    expect(err?.message).toMatch(/only sales channel/);
  });

  it("still records a TCGplayer sale made before the listing came down, but not one long after", async () => {
    const off = (await one(
      `select recorded_at from public.consignment_channel_authorizations where consignment_id = $1 and channel = 'tcgplayer' and not authorized order by recorded_at desc limit 1`,
      [consignmentId],
    )).recorded_at as Date;
    const open = (offsetMs: number) =>
      one(`select public.consignment_channel_open_at($1, 'tcgplayer', $2::timestamptz) as o`, [consignmentId, new Date(off.getTime() + offsetMs).toISOString()]).then((r) => r.o);
    expect(await open(-1)).toBe(true); // still on then
    expect(await open(3_600_000)).toBe(true); // off, but listings take up to 2 Business Days to come down
    expect(await open(6 * 86_400_000)).toBe(false);
    const id = await asService(async () =>
      (await one(`select public.consignment_record_external_sale($1, 'tcgplayer', 1, 2500, now(), 'TCG-LATE', 300, 0, 100, null, 'jacob') as id`, [counterLot])).id,
    );
    expect(id).toBeTruthy();
  });

  it("turns a channel on only with the consignor's approval, kept with the change", async () => {
    expect((await asService(() => errorOf(`select public.consignment_set_channel($1, $2, 'pat@x.com', 'tcgplayer', true, '')`, [consignmentId, pat])))?.code).toBe("GC038");
    const r = await asService(() => setChannel("tcgplayer", true, APPROVAL));
    expect(r).toMatchObject({ changed: true, authorized: true });
    expect((await one(`select note from public.consignment_channel_authorizations where consignment_id = $1 order by recorded_at desc, id desc limit 1`, [consignmentId])).note).toBe(APPROVAL);
  });

  it("takes every copy off the website at once when the website is turned off", async () => {
    await asService(() => db.query(`select public.consignment_list_lot($1, 1, null, 'jacob')`, [solLot]));
    const listed = await one(`select quantity from public.inventory_items where consignment_lot_id = $1`, [solLot]);
    expect(listed.quantity).toBe(1);
    const r = await asService(() => setChannel("website", false));
    expect(r.websiteCopiesRemoved).toBe(1);
    expect((await one(`select quantity from public.inventory_items where consignment_lot_id = $1`, [solLot])).quantity).toBe(0);
    const ev = await one(`select event, actor from public.consignment_lot_events where lot_id = $1 order by created_at desc, id desc limit 1`, [solLot]);
    expect(ev).toEqual({ event: "unlisted", actor: "consignor turned off website sales" });
    // And nothing can be put back on the site while it's off.
    expect((await asService(() => errorOf(`select public.consignment_list_lot($1, 1, null, 'jacob')`, [solLot])))?.code).toMatch(/^GC/);
  });

  it("won't turn on a channel whose fees aren't in the agreement they signed", async () => {
    // Back to the version without channel fees (a fresh consignment signed with OLD_TERMS).
    const consignor = (await one(`select consignor_id from public.consignments where id = $1`, [consignmentId])).consignor_id;
    const other = (await one(`insert into public.consignments (consignor_id) values ($1) returning id`, [consignor])).id;
    await asService(async () => {
      const v4 = (await one(`insert into public.consignment_agreement_versions (version_number, body_md) values (4, $1) returning id`, [V2 + " Four."])).id;
      await db.query(`select public.consignment_publish_version($1, 'jacob')`, [v4]);
      const a = (await one(`select public.consignment_create_invitation($1, $2, $3, $4::jsonb, 'pat@x.com', $5, now() + interval '14 days', 'jacob') as id`, [
        other, v4, V2 + " Four.", JSON.stringify(OLD_TERMS), "d".repeat(64),
      ])).id;
      await sign(a, V2 + " Four.", { website: true, tcgplayer: false, ebay: false });
    });
    const err = await asService(() => errorOf(`select public.consignment_set_channel($1, $2, 'pat@x.com', 'ebay', true, $3)`, [other, pat, APPROVAL]));
    expect(err?.code).toBe("GC031");
    expect(err?.message).toMatch(/doesn't include fees for eBay/);
    // A channel declined from the start was never open for a sale.
    expect((await one(`select public.consignment_channel_open_at($1, 'ebay', now()) as o`, [other])).o).toBe(false);
  });

  it("refuses changes, new invitations and signing once the consignment has ended", async () => {
    await db.query(`update public.consignments set status = 'terminated' where id = $1`, [consignmentId]);
    expect((await asService(() => errorOf(`select public.consignment_set_channel($1, $2, 'pat@x.com', 'website', true, $3)`, [consignmentId, pat, APPROVAL])))?.code).toBe("GC031");
    const err = await asService(() => errorOf(
      `select public.consignment_create_invitation($1, $2, $3, '{}'::jsonb, 'pat@x.com', $4, now() + interval '14 days', 'jacob')`,
      [consignmentId, v3, V3 + " Again.", "e".repeat(64)],
    ));
    expect(err?.code).toBe("GC031");
    expect(err?.message).toMatch(/has ended/);
  });
});

describe("agreement version 1", () => {
  const V1_DOC = readFileSync(new URL("../docs/consignment-agreement-v1.md", import.meta.url), "utf8").replace(/\n+$/, "");
  const RESIGN = MIGRATIONS[MIGRATIONS.length - 1];
  const BEFORE = /set body_md = \$agreement\$([\s\S]*?)\$agreement\$/.exec(MIGRATIONS[MIGRATIONS.length - 2])![1];

  it("is identical to docs/consignment-agreement-v1.md, still a draft", async () => {
    const v1 = await one(`select status, body_md, body_sha256, change_summary from public.consignment_agreement_versions where version_number = 1`);
    expect(v1.status).toBe("draft");
    expect(v1.body_md).toBe(V1_DOC);
    expect(v1.body_sha256).toBe(sha(v1.body_md));
    expect(v1.body_md).toContain("**3.3 Changing your channels.**");
    expect(v1.body_md).toContain("**There is no fee for ending this Agreement or withdrawing cards early, at any time.**");
    expect(v1.body_md).toContain("3. you pay the return shipping");
    expect(v1.body_md).toContain("by email and in your account");
    expect(v1.change_summary).toMatch(/no fee for withdrawing early/);
  });

  it("updates the production draft (CRLF line endings), and leaves an edited one alone", async () => {
    const id = (await one(`select id from public.consignment_agreement_versions where version_number = 1`)).id;
    await db.query(`update public.consignment_agreement_versions set body_md = $1 where id = $2`, [BEFORE.replace(/\n/g, "\r\n"), id]);
    await db.exec(RESIGN);
    expect((await one(`select body_md from public.consignment_agreement_versions where id = $1`, [id])).body_md).toBe(V1_DOC);
    await db.query(`update public.consignment_agreement_versions set body_md = body_md || E'\n\nOwner edit.' where id = $1`, [id]);
    await db.exec(RESIGN);
    expect((await one(`select body_md from public.consignment_agreement_versions where id = $1`, [id])).body_md.endsWith("Owner edit.")).toBe(true);
  });
});

describe("privileges", () => {
  it("leaves the new functions to the service role", async () => {
    for (const fn of ["public.consignment_set_channel(uuid, uuid, text, text, boolean, text)", "public.consignment_channel_open_at(uuid, text, timestamptz)"]) {
      const grants = await one(
        `select has_function_privilege('anon', $1, 'execute') as anon, has_function_privilege('authenticated', $1, 'execute') as authed`,
        [fn],
      );
      expect(grants).toEqual({ anon: false, authed: false });
    }
  });
});
