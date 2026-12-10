import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeState, createFakeSupabase, fakeId, fakeResponse, type FakeState } from "./helpers/fakeSupabase";

// /api/admin/business: owner only, validates everything it writes, maps
// overlapping time to a clear 409, refuses an unsafe payday without explicit
// acknowledgement, never records a draw before the owner confirms the money
// moved, imports statements duplicate-proof, keeps per-job hourly rates, and
// lists expenses (inventory buys included, Buying Lead purchases read only).

let state: FakeState = createFakeState();
vi.mock("../api/_lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => createFakeSupabase(state) }));

const { default: handler } = await import("../api/admin/business.ts");

async function call(method: string, opts: { body?: Record<string, unknown>; query?: Record<string, string>; auth?: string | null } = {}) {
  const res = fakeResponse();
  const auth = opts.auth === undefined ? "owner" : opts.auth;
  await handler(
    { method, body: opts.body ?? {}, query: opts.query ?? {}, headers: auth ? { authorization: `Bearer ${auth}` } : {} } as never,
    res as never,
  );
  return res as { statusCode: number; body: Record<string, unknown> };
}
const post = (body: Record<string, unknown>, auth?: string | null) => call("POST", { body, auth });

const EMPTY_TOTALS = {
  start: "",
  end: "",
  orders: {
    count: 0, merchandiseCents: 0, consignedCents: 0, shippingIncomeCents: 0, salesTaxCents: 0, postageCents: 0,
    feesVerifiedCents: 0, feesEstimatedCents: 0, feesUnverifiedCount: 0, cogsCents: 0, cogsEstimatedCents: 0, cogsMissingCount: 0, byChannel: {},
  },
  refundsCents: 0,
  consignmentCommissionCents: 0,
  external: { salesCents: 0, taxCents: 0, feeCents: 0, shippingCostCents: 0, cogsCents: 0, cogsEstimatedCents: 0, cogsMissingCount: 0, refundsCents: 0, byChannel: {} },
  expenses: { totalCents: 0, byCategory: {} },
  purchases: { leadCount: 0, leadCents: 0, otherCount: 0, otherCents: 0 },
  owner: { drawsHourlyCents: 0, drawsDiscretionaryCents: 0, contributionsCents: 0, drawCount: 0 },
  taxes: { incomeTaxPaidCents: 0, salesTaxRemittedCents: 0 },
  time: { seconds: 0, targetCents: 0, byBucket: {}, byCategory: {}, pendingCount: 0, running: false },
};

let ownerId = "";
let accountId = "";
let periodTotals: (args: Record<string, unknown>) => unknown = () => EMPTY_TOTALS;
let cashBalance: number | null = 300000;
let timerCalls: Record<string, unknown>[] = [];

beforeEach(() => {
  state = createFakeState();
  ownerId = fakeId();
  accountId = fakeId();
  cashBalance = 300000;
  timerCalls = [];
  state.sessions.owner = { id: ownerId, email: "owner@geega-games.com", app_metadata: { role: "admin" } };
  state.sessions.staff = { id: fakeId(), email: "staff@geega-games.com", app_metadata: { role: "staff" } };
  for (const t of [
    "biz_settings", "biz_time_entries", "biz_transactions", "biz_import_batches", "biz_import_lines", "biz_rules", "biz_paydays",
    "biz_recurring_expenses", "biz_obligations", "biz_accounts", "biz_automation_runs", "biz_balance_snapshots", "admin_audit_log", "orders",
    "biz_categories", "biz_resets", "biz_rate_history", "sell_submissions", "biz_mileage_trips", "biz_mileage_rates",
  ]) state.tables[t] = [];
  state.tables.biz_settings = [{ id: true, hourly_target_cents: 2000, payday_weekday: 5 }];
  state.tables.biz_accounts = [{ id: accountId, name: "Checking", kind: "bank", counts_as_cash: true, sort: 1 }];
  state.unique.biz_import_lines = [{ columns: ["line_hash"] }];
  state.unique.biz_transactions = [{ columns: ["source", "external_ref"], where: (r) => r.external_ref != null }];
  state.unique.biz_paydays = [{ columns: ["period_end"] }];
  state.unique.biz_mileage_rates = [{ columns: ["effective_from"] }];
  state.tables.biz_mileage_rates = [
    { effective_from: "2026-01-01", cents_per_mile: 72.5, source: "IRS Notice 2026-10" },
    { effective_from: "2026-07-01", cents_per_mile: 76, source: "IRS Announcement 2026-11" },
  ];
  periodTotals = () => EMPTY_TOTALS;
  state.rpc.biz_timer_op = (args) => {
    timerCalls.push(args);
    return { data: { state: args.p_op === "start" ? "running" : "idle", entry: null, pendingCount: 0, todaySeconds: 0, todayTargetCents: 0 }, error: null };
  };
  state.rpc.biz_period_totals = (args) => ({ data: periodTotals(args), error: null });
  state.rpc.biz_current_cost_ratio_bps = () => ({ data: null, error: null });
  state.rpc.biz_position = () => ({
    data: {
      asOf: new Date().toISOString(),
      accounts: [
        {
          id: accountId, name: "Checking", kind: "bank", provider: null, countsAsCash: true,
          availableCents: cashBalance, pendingCents: 0, asOf: cashBalance == null ? null : new Date().toISOString(), source: "manual",
        },
      ],
      inventory: { retailCents: 0, costedCostCents: 0, uncostedRetailCents: 0, uncostedLines: 0, lines: 0, units: 0 },
      reset: {
        id: "r", resetAt: "2026-01-01T06:00:00Z", inventoryCostBasisCents: 100000, startingCashCents: 200000, startingCapitalCents: 200000,
        obligationsCents: 0, taxReserveCents: 0, liquidationPlanned: false, expectedLiquidationCents: null, purchasesSinceCents: 0, cogsSinceCents: 0,
        poolRemainingCents: 100000,
      },
      storeCreditOutstandingCents: 0,
      payables: { openCents: 0, dueSoonCents: 0, count: 0 },
      receivablesCents: 0,
      recurring: [],
      salesTax: { collectedCents: 0, remittedCents: 0 },
      review: { importLines: 0, transactions: 0, timeEntries: 0 },
    },
    error: null,
  });
});

describe("access", () => {
  it("is for the store owner only", async () => {
    expect((await call("GET", { query: { view: "timer" }, auth: null })).statusCode).toBe(401);
    expect((await call("GET", { query: { view: "timer" }, auth: "staff" })).statusCode).toBe(403);
    expect((await call("PUT", {})).statusCode).toBe(405);
    expect((await call("GET", { query: { view: "nope" } })).statusCode).toBe(400);
    expect((await post({ action: "nope" })).statusCode).toBe(400);
  });
});

describe("timer", () => {
  it("passes validated actions to the state machine for the signed-in owner", async () => {
    const opId = "11111111-1111-4111-8111-111111111111";
    const res = await post({ action: "timer", op: "start", args: { categoryKey: "card_pricing", opId, note: "  Commander staples  ", extra: "ignored" } });
    expect(res.statusCode).toBe(200);
    expect(timerCalls[0]).toEqual({ p_user: ownerId, p_op: "start", p_args: { categoryKey: "card_pricing", opId, note: "Commander staples" } });
  });

  it("refuses malformed actions before they reach the database", async () => {
    expect((await post({ action: "timer", op: "explode" })).statusCode).toBe(400);
    expect((await post({ action: "timer", op: "start", args: { categoryKey: "DROP TABLE" } })).statusCode).toBe(400);
    expect((await post({ action: "timer", op: "heartbeat", args: { actions: -1 } })).statusCode).toBe(400);
    expect((await post({ action: "timer", op: "start", args: { categoryKey: "card_pricing", collectionId: "x" } })).statusCode).toBe(400);
    expect(timerCalls).toHaveLength(0);
  });

  it("reports a timer already running as a conflict with the database's message", async () => {
    state.rpc.biz_timer_op = () => ({ data: null, error: { message: "A timer is already running. Switch or stop it first.", code: "P0001", hint: "already_running" } as never });
    const res = await post({ action: "timer", op: "start", args: { categoryKey: "card_pricing" } });
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toMatch(/already running/);
  });
});

describe("time entries", () => {
  const hourAgo = () => new Date(Date.now() - 3600000).toISOString();
  const now = () => new Date().toISOString();

  it("logs manual time and audits it", async () => {
    const res = await post({ action: "entry.create", startedAt: hourAgo(), endedAt: now(), categoryKey: "ai_development", note: "Inventory tool" });
    expect(res.statusCode).toBe(200);
    expect(state.tables.biz_time_entries[0]).toMatchObject({ user_id: ownerId, source: "manual", status: "confirmed", category_key: "ai_development" });
    expect(state.tables.admin_audit_log[0]).toMatchObject({ action: "business.time_entry_created" });
  });

  it.each([
    ["end before start", { startedAt: now(), endedAt: hourAgo() }],
    ["in the future", { startedAt: now(), endedAt: new Date(Date.now() + 3600000).toISOString() }],
    ["longer than a day", { startedAt: new Date(Date.now() - 30 * 3600000).toISOString(), endedAt: now() }],
  ])("refuses time %s", async (_label, times) => {
    expect((await post({ action: "entry.create", categoryKey: "seo", ...times })).statusCode).toBe(400);
    expect(state.tables.biz_time_entries).toHaveLength(0);
  });

  it("explains an overlap instead of failing", async () => {
    state.failNext.biz_time_entries = { message: "conflicting key value violates exclusion constraint", code: "23P01" };
    const res = await post({ action: "entry.create", startedAt: hourAgo(), endedAt: now(), categoryKey: "seo" });
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toMatch(/overlaps/);
  });

  it("only edits the owner's own stopped entries", async () => {
    const id = fakeId();
    state.tables.biz_time_entries.push({ id, user_id: ownerId, started_at: hourAgo(), ended_at: null, category_key: "inventory_processing", source: "auto" });
    expect((await post({ action: "entry.update", id, startedAt: hourAgo() })).statusCode).toBe(400);
    state.tables.biz_time_entries[0].ended_at = now();
    const res = await post({ action: "entry.update", id, categoryKey: "card_pricing", rememberPage: "inventory" });
    expect(res.statusCode).toBe(200);
    expect(state.tables.biz_time_entries[0].category_key).toBe("card_pricing");
    // Page categories belonged to automatic page tracking, which is gone.
    expect(state.tables.biz_settings[0].page_categories).toBeUndefined();
    expect((await post({ action: "entry.update", id: fakeId(), note: "x" })).statusCode).toBe(404);
  });
});

describe("money", () => {
  it("validates transactions by kind", async () => {
    expect((await post({ action: "txn.save", kind: "expense", occurredOn: "2026-06-01", amountCents: 1299 })).statusCode).toBe(400);
    expect((await post({ action: "txn.save", kind: "expense", occurredOn: "2026-06-01", amountCents: 0, expenseCategory: "software" })).statusCode).toBe(400);
    expect((await post({ action: "txn.save", kind: "owner_draw", occurredOn: "2999-01-01", amountCents: 100 })).statusCode).toBe(400);
    const ok = await post({ action: "txn.save", kind: "expense", occurredOn: "2026-06-01", amountCents: 1299, expenseCategory: "software", taxCents: 50 });
    expect(ok.statusCode).toBe(200);
    // Sale-only fields are dropped for other kinds.
    expect(state.tables.biz_transactions[0]).toMatchObject({ kind: "expense", amount_cents: 1299, tax_cents: 0, source: "manual" });
  });

  it("imports a statement once, however many times it's uploaded", async () => {
    const lines = [
      { postedOn: "2026-06-01", amountCents: -450, description: "USPS PO 123", occurrence: 1 },
      { postedOn: "2026-06-01", amountCents: -450, description: "USPS PO 123", occurrence: 2, balanceCents: 99100 },
    ];
    const first = await post({ action: "import.statement", accountId, lines, filename: "june.csv" });
    expect(first.statusCode).toBe(200);
    expect(first.body).toMatchObject({ imported: 2, duplicates: 0 });
    expect(state.tables.biz_import_lines[0]).toMatchObject({ suggested_kind: "expense", suggested_category: "postage", status: "unreviewed" });
    expect(state.tables.biz_balance_snapshots[0]).toMatchObject({ account_id: accountId, available_cents: 99100, source: "csv" });
    const again = await post({ action: "import.statement", accountId, lines, filename: "june.csv" });
    expect(again.body).toMatchObject({ imported: 0, duplicates: 2 });
    expect(state.tables.biz_import_lines).toHaveLength(2);
  });

  it("turns a reviewed line into a verified transaction only in the right direction, and remembers it", async () => {
    await post({ action: "import.statement", accountId, lines: [{ postedOn: "2026-06-02", amountCents: -2599, description: "CANVA* 123", occurrence: 1 }] });
    const id = state.tables.biz_import_lines[0].id as string;
    expect((await post({ action: "line.resolve", id, resolution: "create", kind: "owner_contribution" })).statusCode).toBe(400);
    const res = await post({ action: "line.resolve", id, resolution: "create", kind: "expense", expenseCategory: "software", remember: true, pattern: "Canva" });
    expect(res.statusCode).toBe(200);
    expect(state.tables.biz_transactions[0]).toMatchObject({ kind: "expense", amount_cents: 2599, status: "verified", source: "csv", account_id: accountId });
    expect(state.tables.biz_import_lines[0]).toMatchObject({ status: "created" });
    expect(state.tables.biz_rules[0]).toMatchObject({ pattern: "canva", kind: "expense", expense_category: "software" });
    expect((await post({ action: "line.resolve", id, resolution: "ignore" })).statusCode).toBe(409);
  });
});

describe("jobs and hourly rates", () => {
  beforeEach(() => {
    state.tables.biz_categories = [
      { key: "order_fulfillment", label: "Packing and shipping orders", bucket: "revenue", tracking: "offline", sort: 20, active: true, rate_cents: null },
    ];
  });

  it("sets and clears a job's own rate, and lists it with the jobs", async () => {
    let res = await post({ action: "category.save", key: "order_fulfillment", label: "Packing orders", bucket: "revenue", rateCents: 1500 });
    expect(res.statusCode).toBe(200);
    expect(state.tables.biz_categories[0]).toMatchObject({ label: "Packing orders", rate_cents: 1500 });
    expect((res.body.categories as { key: string; rateCents: number | null }[])[0]).toMatchObject({ key: "order_fulfillment", rateCents: 1500 });
    expect(state.tables.admin_audit_log.at(-1)).toMatchObject({ action: "business.category_changed" });

    res = await post({ action: "category.save", key: "order_fulfillment", label: "Packing orders", bucket: "revenue", rateCents: null });
    expect(state.tables.biz_categories[0].rate_cents).toBeNull();
    expect((await post({ action: "category.save", key: "order_fulfillment", label: "x", bucket: "revenue", rateCents: 12.5 })).statusCode).toBe(400);
    expect((await post({ action: "category.save", key: "order_fulfillment", label: "x", bucket: "revenue", rateCents: 100001 })).statusCode).toBe(400);

    res = await post({ action: "category.save", label: "Whatnot shows", bucket: "revenue", rateCents: 2500 });
    expect(state.tables.biz_categories.at(-1)).toMatchObject({ key: "whatnot_shows", rate_cents: 2500, active: true });
  });

  it("gives the timer and time pages each job's rate", async () => {
    state.tables.biz_categories[0].rate_cents = 1800;
    const res = await call("GET", { query: { view: "lookups" } });
    expect((res.body.categories as { rateCents: number }[])[0].rateCents).toBe(1800);
  });
});

describe("expenses", () => {
  beforeEach(() => {
    periodTotals = () => ({
      ...EMPTY_TOTALS,
      expenses: { totalCents: 6512, byCategory: { fuel: 4012, shipping_supplies: 2500 } },
      purchases: { leadCount: 1, leadCents: 31500, otherCount: 1, otherCents: 12000 },
    });
  });

  it("adds gas, inventory and other expenses and answers with the Expenses page", async () => {
    const gas = await post({ action: "txn.save", view: "expenses", kind: "expense", expenseCategory: "fuel", occurredOn: "2026-12-01", amountCents: 4012, description: "Casey's — trip to Lincoln" });
    expect(gas.statusCode).toBe(200);
    const cards = await post({ action: "txn.save", view: "expenses", kind: "collection_purchase", occurredOn: "2026-12-02", amountCents: 12000, description: "Binder from a show" });
    expect(cards.statusCode).toBe(200);
    expect(state.tables.biz_transactions.map((t) => [t.kind, t.expense_category, t.amount_cents])).toEqual([
      ["expense", "fuel", 4012],
      ["collection_purchase", null, 12000],
    ]);
    const body = cards.body as { month: { expensesCents: number; inventoryCents: number; byCategory: Record<string, number> }; expenses: unknown[] };
    // Inventory is kept apart from expenses (it becomes cost of goods when it sells).
    expect(body.month).toMatchObject({ expensesCents: 6512, inventoryCents: 43500, byCategory: { fuel: 4012 } });
    expect(body.expenses).toHaveLength(2);

    const id = state.tables.biz_transactions[0].id as string;
    const voided = await post({ action: "txn.void", view: "expenses", id, reason: "Personal trip" });
    expect(voided.statusCode).toBe(200);
    expect((voided.body as { expenses: unknown[] }).expenses).toHaveLength(1);
  });

  it("shows Buying Lead purchases read only, so they're never entered twice", async () => {
    const recent = new Date(Date.now() - 3 * 86400000).toISOString();
    state.tables.sell_submissions = [
      { id: fakeId(), status: "completed", reference_number: "GG-1042", first_name: "Sam", last_name: "Lee", purchase_amount_cents: 30000, acquisition_cost_cents: 1500, closed_at: recent, updated_at: recent },
      { id: fakeId(), status: "offer_made", purchase_amount_cents: 99999, closed_at: null, updated_at: recent },
      { id: fakeId(), status: "completed", purchase_amount_cents: 5000, closed_at: "2020-01-01T00:00:00Z", updated_at: "2020-01-01T00:00:00Z" },
    ];
    const res = await call("GET", { query: { view: "expenses" } });
    expect(res.statusCode).toBe(200);
    expect(res.body.leadPurchases).toEqual([
      expect.objectContaining({ label: "GG-1042 · Sam L.", purchaseCents: 30000, costsCents: 1500 }),
    ]);
    expect(res.body.accounts).toEqual([{ id: accountId, name: "Checking" }]);
  });
});

describe("mileage", () => {
  const thisYear = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" }).slice(0, 4);

  it("logs trips, prices each at the IRS rate on its date, and audits it", async () => {
    let res = await post({ action: "trip.save", tripOn: "2026-06-30", miles: "12.5", purpose: "Post office", year: 2026 });
    expect(res.statusCode).toBe(200);
    res = await post({ action: "trip.save", tripOn: "2026-07-01", miles: 100, purpose: "  Buying a collection  ", destination: "Lincoln, NE", year: 2026 });
    const body = res.body as { year: number; summary: { year: { miles: number; deductionCents: number } }; trips: { tripOn: string; centsPerMile: number; deductionCents: number; purpose: string }[] };
    expect(body.year).toBe(2026);
    // 12.5 × 72.5¢ + 100 × 76¢ = 906.25¢ + 7,600¢ → $85.06
    expect(body.summary.year).toMatchObject({ miles: 112.5, deductionCents: 8506 });
    expect(body.trips.map((t) => [t.tripOn, t.centsPerMile, t.deductionCents, t.purpose])).toEqual([
      ["2026-07-01", 76, 7600, "Buying a collection"],
      ["2026-06-30", 72.5, 906, "Post office"],
    ]);
    expect(state.tables.admin_audit_log.map((a) => a.action)).toEqual(["business.mileage_trip_added", "business.mileage_trip_added"]);

    const id = state.tables.biz_mileage_trips[0].id as string;
    res = await post({ action: "trip.save", id, tripOn: "2026-06-30", miles: 14, purpose: "Post office", year: 2026 });
    expect(state.tables.biz_mileage_trips[0].miles).toBe(14);
    res = await post({ action: "trip.void", id, reason: "Personal errand", year: 2026 });
    expect((res.body as { trips: unknown[] }).trips).toHaveLength(1);
    expect(state.tables.biz_mileage_trips[0]).toMatchObject({ void_reason: "Personal errand" });
    expect((await post({ action: "trip.void", id, reason: "again" })).statusCode).toBe(404);
  });

  it.each([
    ["no miles", { miles: 0 }],
    ["too many miles", { miles: 2500 }],
    ["miles that aren't a number", { miles: "far" }],
    ["no purpose", { purpose: "  " }],
    ["a future date", { tripOn: "2999-01-01" }],
  ])("refuses a trip with %s", async (_label, change) => {
    const res = await post({ action: "trip.save", tripOn: "2026-07-01", miles: 10, purpose: "Bank deposit", ...change });
    expect(res.statusCode).toBe(400);
    expect(state.tables.biz_mileage_trips).toHaveLength(0);
  });

  it("adds next year's IRS rate when it's announced, and keeps at least one", async () => {
    let res = await call("GET", { query: { view: "mileage" } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ year: Number(thisYear), rateToday: 76 });
    expect((await post({ action: "mileageRate.save", effectiveFrom: "2027-01-01", centsPerMile: "seventy" })).statusCode).toBe(400);
    expect((await post({ action: "mileageRate.save", effectiveFrom: "2027-01-01", centsPerMile: 72.555 })).statusCode).toBe(400);
    res = await post({ action: "mileageRate.save", effectiveFrom: "2027-01-01", centsPerMile: 72.55, source: "IRS notice" });
    expect(res.statusCode).toBe(200);
    expect((res.body as { rates: { effectiveFrom: string; centsPerMile: number }[] }).rates[0]).toMatchObject({ effectiveFrom: "2027-01-01", centsPerMile: 72.55 });
    // Saving the same date again corrects it rather than adding a second.
    await post({ action: "mileageRate.save", effectiveFrom: "2027-01-01", centsPerMile: 73 });
    expect(state.tables.biz_mileage_rates.filter((r) => r.effective_from === "2027-01-01")).toHaveLength(1);
    await post({ action: "mileageRate.delete", effectiveFrom: "2027-01-01" });
    await post({ action: "mileageRate.delete", effectiveFrom: "2026-07-01" });
    expect((await post({ action: "mileageRate.delete", effectiveFrom: "2026-01-01" })).statusCode).toBe(400);
    expect((await call("GET", { query: { view: "mileage", year: "1999" } })).statusCode).toBe(400);
  });
});

describe("payday", () => {
  beforeEach(() => {
    // Every period has 10 confirmed hours ($200 target); nothing paid yet.
    periodTotals = () => ({ ...EMPTY_TOTALS, time: { ...EMPTY_TOTALS.time, seconds: 36000, targetCents: 20000 } });
  });

  async function periodEnd(): Promise<string> {
    const res = await call("GET", { query: { view: "payday" } });
    expect(res.statusCode).toBe(200);
    return (res.body.review as { period: { end: string } }).period.end;
  }

  it("shows a recommendation capped by the unpaid target", async () => {
    const res = await call("GET", { query: { view: "payday" } });
    const review = res.body.review as { recommendedCents: number; unpaidTargetCents: number; maxSafeDrawCents: number };
    expect(review.unpaidTargetCents).toBe(20000);
    expect(review.recommendedCents).toBe(20000);
    expect(review.maxSafeDrawCents).toBe(200000);
  });

  it("approves without moving money, then records the draw only when the owner confirms it happened", async () => {
    const end = await periodEnd();
    expect((await post({ action: "payday.approve", periodEnd: end, hourlyCents: 30000 })).statusCode).toBe(400); // more than unpaid target
    const approved = await post({ action: "payday.approve", periodEnd: end, hourlyCents: 20000, discretionaryCents: 5000 });
    expect(approved.statusCode).toBe(200);
    expect(state.tables.biz_paydays[0]).toMatchObject({ status: "approved", approved_hourly_cents: 20000, approved_discretionary_cents: 5000 });
    expect(state.tables.biz_transactions).toHaveLength(0);
    expect((await post({ action: "payday.approve", periodEnd: end, hourlyCents: 100 })).statusCode).toBe(409);

    const paydayId = state.tables.biz_paydays[0].id as string;
    const paid = await post({ action: "payday.paid", paydayId, paidOn: "2026-06-12", accountId });
    expect(paid.statusCode).toBe(200);
    expect(state.tables.biz_transactions.map((t) => [t.kind, t.draw_kind, t.amount_cents, t.payday_id])).toEqual([
      ["owner_draw", "hourly", 20000, paydayId],
      ["owner_draw", "discretionary", 5000, paydayId],
    ]);
    expect(state.tables.biz_paydays[0].status).toBe("paid");
    expect((await post({ action: "payday.paid", paydayId, paidOn: "2026-06-12" })).statusCode).toBe(409);
  });

  it("refuses an unsafe draw unless the risk is acknowledged", async () => {
    cashBalance = 60000; // $600 cash: $100 is safe after the $500 minimum
    const end = await periodEnd();
    const res = await post({ action: "payday.approve", periodEnd: end, hourlyCents: 20000 });
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toMatch(/maximum safe draw/);
    expect((await post({ action: "payday.approve", periodEnd: end, hourlyCents: 20000, acknowledgeRisk: true })).statusCode).toBe(200);
    expect((state.tables.biz_paydays[0].snapshot as { approvedOverSafe: boolean }).approvedOverSafe).toBe(true);
  });

  it("withholds the recommendation without a current cash balance", async () => {
    cashBalance = null;
    const res = await call("GET", { query: { view: "payday" } });
    const review = res.body.review as { recommendedCents: number | null; blockers: string[] };
    expect(review.recommendedCents).toBeNull();
    expect(review.blockers[0]).toMatch(/no balance/);
  });

  it("records \"I paid myself\" in one step: earned pay first, the rest as extra", async () => {
    const end = await periodEnd();
    expect((await post({ action: "payday.record", periodEnd: end, amountCents: 25000, paidOn: "2999-01-01" })).statusCode).toBe(400);
    const res = await post({ action: "payday.record", periodEnd: end, amountCents: 25000, paidOn: "2026-12-05", accountId });
    expect(res.statusCode).toBe(200);
    expect(state.tables.biz_paydays[0]).toMatchObject({ status: "paid", approved_hourly_cents: 20000, approved_discretionary_cents: 5000 });
    expect(state.tables.biz_transactions.map((t) => [t.kind, t.draw_kind, t.amount_cents, t.occurred_on])).toEqual([
      ["owner_draw", "hourly", 20000, "2026-12-05"],
      ["owner_draw", "discretionary", 5000, "2026-12-05"],
    ]);
    expect((await post({ action: "payday.record", periodEnd: end, amountCents: 100, paidOn: "2026-12-05" })).statusCode).toBe(409);
  });

  it("asks before recording more than is safe", async () => {
    cashBalance = 60000;
    const end = await periodEnd();
    const res = await post({ action: "payday.record", periodEnd: end, amountCents: 20000, paidOn: "2026-12-05" });
    expect(res.statusCode).toBe(409);
    expect(state.tables.biz_paydays).toHaveLength(0);
    expect(state.tables.biz_transactions).toHaveLength(0);
    expect((await post({ action: "payday.record", periodEnd: end, amountCents: 20000, paidOn: "2026-12-05", acknowledgeRisk: true })).statusCode).toBe(200);
    expect(state.tables.biz_paydays[0].status).toBe("paid");
  });

  it("refuses a stale pay period", async () => {
    expect((await post({ action: "payday.approve", periodEnd: "2020-01-03T06:00:00.000Z", hourlyCents: 100 })).statusCode).toBe(409);
  });
});
