import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeState, createFakeSupabase, fakeId, fakeResponse, type FakeState } from "./helpers/fakeSupabase";

// /api/admin/business: owner only, validates everything it writes, maps
// overlapping time to a clear 409, refuses an unsafe payday without explicit
// acknowledgement, never records a draw before the owner confirms the money
// moved, and imports statements duplicate-proof.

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
  ]) state.tables[t] = [];
  state.tables.biz_settings = [{ id: true, hourly_target_cents: 2000, payday_weekday: 5 }];
  state.tables.biz_accounts = [{ id: accountId, name: "Checking", kind: "bank", counts_as_cash: true, sort: 1 }];
  state.unique.biz_import_lines = [{ columns: ["line_hash"] }];
  state.unique.biz_transactions = [{ columns: ["source", "external_ref"], where: (r) => r.external_ref != null }];
  state.unique.biz_paydays = [{ columns: ["period_end"] }];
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

  it("only edits the owner's own stopped entries, and can remember a page's category", async () => {
    const id = fakeId();
    state.tables.biz_time_entries.push({ id, user_id: ownerId, started_at: hourAgo(), ended_at: null, category_key: "inventory_processing", source: "auto" });
    expect((await post({ action: "entry.update", id, startedAt: hourAgo() })).statusCode).toBe(400);
    state.tables.biz_time_entries[0].ended_at = now();
    const res = await post({ action: "entry.update", id, categoryKey: "card_pricing", rememberPage: "inventory" });
    expect(res.statusCode).toBe(200);
    expect(state.tables.biz_time_entries[0].category_key).toBe("card_pricing");
    expect(state.tables.biz_settings[0].page_categories).toEqual({ inventory: "card_pricing" });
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

  it("refuses a stale pay period", async () => {
    expect((await post({ action: "payday.approve", periodEnd: "2020-01-03T06:00:00.000Z", hourlyCents: 100 })).statusCode).toBe(409);
  });
});
