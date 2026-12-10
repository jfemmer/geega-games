import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseAdmin } from "./supabaseAdmin.js";
import {
  BUCKET_LABELS,
  addDays,
  allocationAdvice,
  allocationOf,
  buildPayday,
  chicagoMidnight,
  computeCapital,
  dayOf,
  goalProgress,
  indicators,
  localDate,
  mileageRateAt,
  mileageSummary,
  monthOf,
  numberify,
  payPeriodOf,
  previousPeriod,
  profitOf,
  projectWeekly,
  quarterOf,
  tripDeductionCents,
  recurringDueWithin,
  settingsFromRow,
  yearOf,
  type BizCategory,
  type BizSettings,
  type Capital,
  type MileageRate,
  type MileageTrip,
  type Period,
  type PeriodTotals,
  type Position,
  type Profit,
  type TimerView,
} from "../../src/admin/utils/business.js";

// Data for the owner-only Business pages (api/admin/business.ts) and the
// daily job (api/business/process.ts). Reads the biz_* tables and functions
// (supabase/migrations/20261210050000_business_management.sql) with the
// service-role client; all arithmetic is in src/admin/utils/business.ts.

// The generated database types don't include the biz_* tables, so these
// queries use an untyped client (the same service-role connection).
// oxlint-disable-next-line typescript/no-explicit-any
export type Db = SupabaseClient<any, "public", any>;

export function bizDb(): Db {
  return getSupabaseAdmin() as unknown as Db;
}

export class DbError extends Error {
  code?: string;
  hint?: string;
  constructor(message: string, code?: string, hint?: string) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}

export async function rpc<T>(db: Db, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new DbError(error.message, error.code, error.hint ?? undefined);
  return numberify<T>(data);
}

export async function rows<T>(query: PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new DbError(error.message, error.code);
  return numberify<T[]>(data ?? []);
}

/* ------------------------------------------------------------------ *
 * Loaders
 * ------------------------------------------------------------------ */

export async function loadSettings(db: Db): Promise<{ settings: BizSettings; updatedAt: string | null }> {
  const { data, error } = await db.from("biz_settings").select("*").eq("id", true).maybeSingle();
  if (error) throw new DbError(error.message, error.code);
  return { settings: settingsFromRow(data as Record<string, unknown> | null), updatedAt: (data?.updated_at as string) ?? null };
}

export async function loadCategories(db: Db): Promise<BizCategory[]> {
  const list = await rows<Omit<BizCategory, "rateCents"> & { rate_cents?: number | null }>(
    db.from("biz_categories").select("key, label, bucket, tracking, sort, active, rate_cents").order("sort").order("label"),
  );
  return list.map(({ rate_cents, ...c }) => ({ ...c, rateCents: rate_cents ?? null }));
}

export function periodTotals(db: Db, p: { start: string; end: string }): Promise<PeriodTotals> {
  return rpc<PeriodTotals>(db, "biz_period_totals", { p_start: p.start, p_end: p.end });
}

export function loadPosition(db: Db): Promise<Position> {
  return rpc<Position>(db, "biz_position", {});
}

export function timerOp(db: Db, userId: string, op: string, args: Record<string, unknown> = {}): Promise<TimerView> {
  return rpc<TimerView>(db, "biz_timer_op", { p_user: userId, p_op: op, p_args: args });
}

/**
 * The owner started packing an order (pack_start) or it left packing
 * (pack_done): starts or stops the automatic packing timer. Never throws —
 * a timer problem must never fail the order update that triggered it.
 */
export async function packingTimer(db: Db, userId: string, op: "pack_start" | "pack_done", orderId: string): Promise<void> {
  try {
    await timerOp(db, userId, op, { orderId });
  } catch (err) {
    console.error(`[business] ${op} for order ${orderId} failed:`, err);
  }
}

/** Where cumulative compensation is counted from: the active reset, or the beginning. */
function sinceStart(position: Position): string {
  return position.reset?.resetAt ?? "2000-01-01T00:00:00.000Z";
}

export interface CapitalNow {
  settings: BizSettings;
  position: Position;
  ytd: Profit;
  ytdTotals: PeriodTotals;
  capital: Capital;
}

export async function capitalNow(db: Db, now = new Date()): Promise<CapitalNow> {
  const [{ settings }, position] = await Promise.all([loadSettings(db), loadPosition(db)]);
  const year = yearOf(now);
  const ytdTotals = await periodTotals(db, { start: year.start, end: now.toISOString() });
  const ytd = profitOf(ytdTotals);
  const capital = computeCapital({ position, settings, ytd, ytdIncomeTaxPaidCents: ytdTotals.taxes.incomeTaxPaidCents, now });
  return { settings, position, ytd, ytdTotals, capital };
}

/* ------------------------------------------------------------------ *
 * Payday
 * ------------------------------------------------------------------ */

export interface PaydayRow {
  id: string;
  period_start: string;
  period_end: string;
  status: "approved" | "paid" | "skipped";
  hours: number;
  target_cents: number;
  recommended_cents: number | null;
  approved_hourly_cents: number;
  approved_discretionary_cents: number;
  note: string | null;
  approved_at: string;
  paid_at: string | null;
  snapshot?: Record<string, unknown>;
}

export async function paydayView(db: Db, now = new Date()) {
  const base = await capitalNow(db, now);
  const { settings, position, capital } = base;
  const current = payPeriodOf(now, settings.paydayWeekday);
  const review = previousPeriod(current, "week");
  const [reviewTotals, cumulative, currentTotals, history] = await Promise.all([
    periodTotals(db, review),
    periodTotals(db, { start: sinceStart(position), end: review.end }),
    periodTotals(db, { start: current.start, end: now.toISOString() }),
    rows<PaydayRow>(
      db
        .from("biz_paydays")
        .select("id, period_start, period_end, status, hours, target_cents, recommended_cents, approved_hourly_cents, approved_discretionary_cents, note, approved_at, paid_at")
        .order("period_end", { ascending: false })
        .limit(26),
    ),
  ]);
  const decidedRow = history.find((h) => new Date(h.period_end).getTime() === new Date(review.end).getTime()) ?? null;
  const reviewResult = buildPayday({
    period: review,
    periodTotals: reviewTotals,
    capital,
    cumulativeTargetCents: cumulative.time.targetCents,
    cumulativeHourlyDrawsCents: cumulative.owner.drawsHourlyCents,
    alreadyDecided: decidedRow
      ? {
          status: decidedRow.status,
          approvedHourlyCents: decidedRow.approved_hourly_cents,
          approvedDiscretionaryCents: decidedRow.approved_discretionary_cents,
        }
      : null,
  });
  return {
    settings,
    review: reviewResult,
    reviewProfit: profitOf(reviewTotals),
    reviewPaydayId: decidedRow?.id ?? null,
    current: { period: current, seconds: currentTotals.time.seconds, targetCents: currentTotals.time.targetCents },
    isPayday: localDate(now) === current.startDate,
    capital,
    history,
  };
}

/* ------------------------------------------------------------------ *
 * Overview
 * ------------------------------------------------------------------ */

export async function overviewView(db: Db, userId: string, now = new Date()) {
  const base = await capitalNow(db, now);
  const { settings, position, capital, ytd } = base;
  const day = dayOf(now);
  const week = payPeriodOf(now, settings.paydayWeekday);
  const month = monthOf(now);
  const quarter = quarterOf(now);
  const year = yearOf(now);
  const upto = (p: Period) => ({ start: p.start, end: new Date(Math.min(new Date(p.end).getTime(), now.getTime())).toISOString() });

  // Up to 12 complete weeks of history for projections (only after the reset, when there is one).
  const historyWeeks: Period[] = [];
  let w = previousPeriod(week, "week");
  const floor = position.reset ? new Date(position.reset.resetAt).getTime() : 0;
  while (historyWeeks.length < 12 && new Date(w.start).getTime() >= floor) {
    historyWeeks.push(w);
    w = previousPeriod(w, "week");
  }

  const [dayT, weekT, prevWeekT, monthT, prevMonthT, quarterT, prevQuarterT, prevYearT, timer, paydaySummary, ...weeksT] = await Promise.all([
    periodTotals(db, upto(day)),
    periodTotals(db, upto(week)),
    periodTotals(db, previousPeriod(week, "week")),
    periodTotals(db, upto(month)),
    periodTotals(db, previousPeriod(month, "month")),
    periodTotals(db, upto(quarter)),
    periodTotals(db, previousPeriod(quarter, "quarter")),
    periodTotals(db, previousPeriod(year, "year")),
    timerOp(db, userId, "state"),
    paydayView(db, now).then((p) => ({
      period: p.review.period,
      recommendedCents: p.review.recommendedCents,
      maxSafeDrawCents: p.review.maxSafeDrawCents,
      unpaidTargetCents: p.review.unpaidTargetCents,
      blockers: p.review.blockers,
      decided: p.review.decided,
      isPayday: p.isPayday,
    })),
    ...historyWeeks.map((p) => periodTotals(db, p)),
  ]);

  const weekProfit = profitOf(weekT);
  const monthProfit = profitOf(monthT);
  const weekAlloc = allocationOf(weekT.time.byBucket, settings);
  const today = localDate(now);
  const upcoming = position.recurring
    .map((r) => ({ ...r, dueWithin: recurringDueWithin([r], today, settings.obligationsHorizonDays) }))
    .filter((r) => r.dueWithin.count > 0);

  return {
    generatedAt: now.toISOString(),
    settings,
    timer,
    today: { period: day, seconds: dayT.time.seconds, targetCents: dayT.time.targetCents, profit: profitOf(dayT) },
    periods: {
      week: { period: week, profit: weekProfit, previous: profitOf(prevWeekT) },
      month: { period: month, profit: monthProfit, previous: profitOf(prevMonthT) },
      quarter: { period: quarter, profit: profitOf(quarterT), previous: profitOf(prevQuarterT) },
      year: { period: year, profit: ytd, previous: profitOf(prevYearT) },
    },
    allocation: weekAlloc,
    allocationAdvice: allocationAdvice(weekAlloc),
    bucketLabels: BUCKET_LABELS,
    capital,
    position: {
      reset: position.reset,
      inventory: position.inventory,
      review: position.review,
      salesTax: position.salesTax,
    },
    payday: paydaySummary,
    household: {
      weekly: goalProgress(settings.weeklyHouseholdGoalCents, weekProfit.drawsCents, weekProfit),
      monthly: goalProgress(settings.monthlyHouseholdGoalCents, monthProfit.drawsCents, monthProfit),
      projection: projectWeekly(weeksT.map((t) => profitOf(t).netProfitCents)),
      projectionBasis: position.reset ? "weeks since the financial reset" : "the last 12 weeks",
    },
    indicators: indicators({
      capital,
      week: weekProfit,
      weekTargetCents: weekT.time.targetCents,
      settings,
      position,
      weekAllocation: weekAlloc,
      weekDrawsCents: weekProfit.drawsCents,
    }),
    upcoming: upcoming.map((u) => ({ id: u.id, name: u.name, amountCents: u.amountCents, nextDueOn: u.nextDueOn, totalCents: u.dueWithin.totalCents })),
  };
}

/* ------------------------------------------------------------------ *
 * Time
 * ------------------------------------------------------------------ */

export interface EntryRow {
  id: string;
  started_at: string;
  ended_at: string | null;
  category_key: string;
  collection_id: string | null;
  project_id: string | null;
  note: string | null;
  source: string;
  status: string;
  pending_reason: string | null;
  evidence: Record<string, unknown>;
  rate_cents: number;
}

const ENTRY_COLUMNS =
  "id, started_at, ended_at, category_key, collection_id, project_id, note, source, status, pending_reason, evidence, rate_cents";

export async function lookups(db: Db) {
  const since = new Date(Date.now() - 120 * 86400000).toISOString();
  const [categories, projects, collections] = await Promise.all([
    loadCategories(db),
    rows<{ id: string; name: string; status: string; category_key: string | null }>(
      db.from("biz_projects").select("id, name, status, category_key").in("status", ["active", "paused"]).order("name"),
    ),
    rows<{ id: string; reference_number: string | null; first_name: string | null; last_name: string | null; status: string; created_at: string }>(
      db
        .from("sell_submissions")
        .select("id, reference_number, first_name, last_name, status, created_at")
        .or(`created_at.gte."${since}",status.in.(reviewing,contacted,offer_made,accepted,needs_in_person_review)`)
        .neq("status", "declined")
        .order("created_at", { ascending: false })
        .limit(60),
    ),
  ]);
  return {
    categories,
    projects,
    collections: collections.map((c) => ({
      id: c.id,
      label: [c.reference_number, [c.first_name, c.last_name ? `${c.last_name.slice(0, 1)}.` : ""].filter(Boolean).join(" ")].filter(Boolean).join(" · ") || "Buying lead",
      status: c.status,
    })),
  };
}

export async function timeView(db: Db, userId: string, range: { start: string; end: string }) {
  const [entries, pending, totals, look, { settings }] = await Promise.all([
    rows<EntryRow>(
      db
        .from("biz_time_entries")
        .select(ENTRY_COLUMNS)
        .eq("user_id", userId)
        .lt("started_at", range.end)
        .or(`ended_at.gt."${range.start}",ended_at.is.null`)
        .order("started_at", { ascending: false })
        .limit(500),
    ),
    rows<EntryRow>(
      db.from("biz_time_entries").select(ENTRY_COLUMNS).eq("user_id", userId).eq("status", "pending").order("started_at", { ascending: false }).limit(200),
    ),
    periodTotals(db, range),
    lookups(db),
    loadSettings(db),
  ]);
  return {
    range,
    entries,
    pending,
    totals: totals.time,
    allocation: allocationOf(totals.time.byBucket, settings),
    settings,
    ...look,
  };
}

/* ------------------------------------------------------------------ *
 * Money
 * ------------------------------------------------------------------ */

export async function moneyView(db: Db, now = new Date()) {
  const base = await capitalNow(db, now);
  const ninety = new Date(now.getTime() - 90 * 86400000).toISOString().slice(0, 10);
  const [transactions, review, needsReview, recurring, obligations, rules, batches, accounts, runs, feeCoverage] = await Promise.all([
    rows(
      db
        .from("biz_transactions")
        .select("*")
        .is("voided_at", null)
        .gte("occurred_on", ninety)
        .order("occurred_on", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(300),
    ),
    rows(db.from("biz_import_lines").select("*").eq("status", "unreviewed").order("posted_on", { ascending: false }).limit(300)),
    rows(db.from("biz_transactions").select("*").eq("needs_review", true).is("voided_at", null).order("occurred_on", { ascending: false }).limit(100)),
    rows(db.from("biz_recurring_expenses").select("*").order("next_due_on")),
    rows(db.from("biz_obligations").select("*").eq("status", "open").order("due_on", { ascending: true, nullsFirst: false })),
    rows(db.from("biz_rules").select("*").order("pattern")),
    rows(db.from("biz_import_batches").select("*").order("created_at", { ascending: false }).limit(20)),
    rows(db.from("biz_accounts").select("*").order("sort").order("name")),
    rows<{ automation: string; status: string; started_at: string; finished_at: string | null; message: string | null; records: number }>(
      db.from("biz_automation_runs").select("automation, status, started_at, finished_at, message, records").order("started_at", { ascending: false }).limit(40),
    ),
    rows<{ payment_provider: string; verified: boolean }>(
      db
        .from("orders")
        .select("payment_provider, id, biz_order_fees(order_id)")
        .not("paid_at", "is", null)
        .in("payment_provider", ["stripe", "paypal"])
        .limit(2000),
    ).catch(() => [] as never[]),
  ]);

  const lastRun = (name: string) => runs.find((r) => r.automation === name) ?? null;
  const lastOk = (name: string) => runs.find((r) => r.automation === name && (r.status === "ok" || r.status === "partial")) ?? null;
  const verified = (feeCoverage as unknown as { biz_order_fees: unknown }[]).filter((o) => {
    const f = o.biz_order_fees;
    return Array.isArray(f) ? f.length > 0 : f != null;
  }).length;

  type Batch = { source: string; created_at: string; last_posted_on: string | null; account_id: string | null };
  const sources = [
    { key: "orders", label: "Website and register orders", status: "live", lastSync: now.toISOString(), detail: "Read live from your orders — always current." },
    {
      key: "stripe_fees",
      label: "Processing fees (Stripe / PayPal)",
      status: lastRun("processor_sync")?.status ?? "never",
      lastSync: lastOk("processor_sync")?.finished_at ?? null,
      detail: `${verified} of ${feeCoverage.length} card orders have a verified fee; the rest are estimated at ${base.settings.estFeeBps / 100}% + ${base.settings.estFeeFixedCents}¢.`,
    },
    ...base.position.accounts.map((a) => ({
      key: `account:${a.id}`,
      label: `${a.name} balance`,
      status: a.asOf == null ? "missing" : (now.getTime() - new Date(a.asOf).getTime()) / 86400000 > base.settings.balanceStaleDays ? "stale" : "ok",
      lastSync: a.asOf,
      detail: a.provider === "stripe" ? "Updated automatically from Stripe once a day." : a.source === "csv" ? "From the last statement import." : "Entered by hand.",
    })),
    ...["bank_csv", "whatnot_csv", "paypal_csv", "other_csv"]
      .map((src) => (batches as Batch[]).find((b) => b.source === src))
      .filter((b): b is Batch => !!b)
      .map((b) => ({
        key: `import:${b.source}`,
        label: `${b.source === "bank_csv" ? "Bank" : b.source === "whatnot_csv" ? "Whatnot" : b.source === "paypal_csv" ? "PayPal" : "Other"} CSV import`,
        status: "ok",
        lastSync: b.created_at,
        detail: b.last_posted_on ? `Covers through ${b.last_posted_on}.` : "Imported.",
      })),
    {
      key: "cogs",
      label: "Cost of goods sold",
      status: base.position.reset ? "ok" : "incomplete",
      lastSync: lastOk("cogs")?.finished_at ?? null,
      detail: base.position.reset
        ? "Recorded daily per order from item costs and the inventory cost-to-retail ratio."
        : "Needs a financial reset (inventory cost basis) before cost of goods can be recorded for cards without a cost.",
    },
  ];

  return {
    ...base,
    transactions,
    reviewLines: review,
    reviewTransactions: needsReview,
    recurring,
    obligations,
    rules,
    batches,
    accounts,
    sources,
    runs: runs.slice(0, 15),
  };
}

/* ------------------------------------------------------------------ *
 * Expenses
 * ------------------------------------------------------------------ */

export interface ExpenseRow {
  id: string;
  occurred_on: string;
  kind: "expense" | "collection_purchase";
  amount_cents: number;
  expense_category: string | null;
  account_id: string | null;
  description: string | null;
  status: string;
  source: string;
}

export interface LeadPurchase {
  id: string;
  occurredOn: string;
  label: string;
  purchaseCents: number;
  costsCents: number;
}

/**
 * Money spent running the business: expenses, inventory bought outside Buying
 * Leads (collection_purchase), and — read only, so nothing is entered twice —
 * purchases recorded on Buying Leads. Totals come from biz_period_totals, the
 * same numbers profit uses.
 */
export async function expensesView(db: Db, now = new Date()) {
  const month = monthOf(now);
  const year = yearOf(now);
  const upto = (p: Period) => ({ start: p.start, end: new Date(Math.min(new Date(p.end).getTime(), now.getTime())).toISOString() });
  const since = addDays(localDate(now), -90);
  const sinceMs = chicagoMidnight(since).getTime();
  const [monthT, yearT, expenses, leads, accounts] = await Promise.all([
    periodTotals(db, upto(month)),
    periodTotals(db, upto(year)),
    rows<ExpenseRow>(
      db
        .from("biz_transactions")
        .select("id, occurred_on, kind, amount_cents, expense_category, account_id, description, status, source, created_at")
        .in("kind", ["expense", "collection_purchase"])
        .is("voided_at", null)
        .gte("occurred_on", since)
        .order("occurred_on", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(300),
    ),
    rows<{
      id: string;
      reference_number: string | null;
      first_name: string | null;
      last_name: string | null;
      purchase_amount_cents: number;
      acquisition_cost_cents: number | null;
      closed_at: string | null;
      updated_at: string;
    }>(
      db
        .from("sell_submissions")
        .select("id, reference_number, first_name, last_name, purchase_amount_cents, acquisition_cost_cents, closed_at, updated_at")
        .eq("status", "completed")
        .not("purchase_amount_cents", "is", null)
        // updated_at is never before closed_at, so this keeps every lead closed since `since`.
        .gte("updated_at", new Date(sinceMs).toISOString())
        .limit(300),
    ),
    rows<{ id: string; name: string; active: boolean }>(db.from("biz_accounts").select("id, name, active").order("sort").order("name")),
  ]);
  const summary = (t: PeriodTotals) => ({
    expensesCents: t.expenses.totalCents,
    byCategory: t.expenses.byCategory,
    inventoryCents: t.purchases.leadCents + t.purchases.otherCents,
    inventoryFromLeadsCents: t.purchases.leadCents,
  });
  const leadPurchases: LeadPurchase[] = leads
    .map((l) => {
      const at = l.closed_at ?? l.updated_at;
      const who = [l.first_name, l.last_name ? `${l.last_name.slice(0, 1)}.` : ""].filter(Boolean).join(" ");
      return {
        id: l.id,
        at,
        occurredOn: localDate(new Date(at)),
        label: [l.reference_number, who].filter(Boolean).join(" · ") || "Buying lead",
        purchaseCents: l.purchase_amount_cents,
        costsCents: l.acquisition_cost_cents ?? 0,
      };
    })
    .filter((l) => new Date(l.at).getTime() >= sinceMs)
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .map(({ at: _at, ...l }) => l);
  return {
    month: { period: month, ...summary(monthT) },
    year: { period: year, ...summary(yearT) },
    expenses,
    leadPurchases,
    accounts: accounts.filter((a) => a.active !== false).map(({ id, name }) => ({ id, name })),
  };
}

/* ------------------------------------------------------------------ *
 * Mileage
 * ------------------------------------------------------------------ */

/**
 * The mileage log for one calendar year (Chicago), each trip priced at the
 * IRS rate on its date. A tax-deduction estimate: it never feeds profit, cash
 * or the payday numbers.
 */
export async function mileageView(db: Db, year?: number, now = new Date()) {
  const today = localDate(now);
  const thisYear = Number(today.slice(0, 4));
  const y = year ?? thisYear;
  const [rateRows, tripRows] = await Promise.all([
    rows<{ effective_from: string; cents_per_mile: number | string; source: string | null }>(
      db.from("biz_mileage_rates").select("effective_from, cents_per_mile, source").order("effective_from", { ascending: false }),
    ),
    rows<{ id: string; trip_on: string; miles: number | string; purpose: string; destination: string | null }>(
      db
        .from("biz_mileage_trips")
        .select("id, trip_on, miles, purpose, destination, created_at")
        .is("voided_at", null)
        .gte("trip_on", `${y}-01-01`)
        .lt("trip_on", `${y + 1}-01-01`)
        .order("trip_on", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(5000),
    ),
  ]);
  const rates: MileageRate[] = rateRows.map((r) => ({ effectiveFrom: r.effective_from, centsPerMile: Number(r.cents_per_mile), source: r.source }));
  const trips: MileageTrip[] = tripRows.map((t) => ({ id: t.id, tripOn: t.trip_on, miles: Number(t.miles), purpose: t.purpose, destination: t.destination }));
  const month = today.slice(0, 7);
  const latest = rates[0] ?? null;
  return {
    year: y,
    years: [thisYear, thisYear - 1],
    today,
    rates,
    rateToday: mileageRateAt(rates, today),
    // The IRS announces next year's rate in late December; until it's added, the last one is used.
    missingRateForThisYear: latest == null || Number(latest.effectiveFrom.slice(0, 4)) < thisYear,
    summary: {
      year: mileageSummary(trips, rates),
      month: y === thisYear ? mileageSummary(trips.filter((t) => t.tripOn.startsWith(month)), rates) : null,
    },
    trips: trips.map((t) => {
      const rate = mileageRateAt(rates, t.tripOn);
      return { ...t, centsPerMile: rate, deductionCents: rate == null ? null : tripDeductionCents(t.miles, rate) };
    }),
  };
}

/* ------------------------------------------------------------------ *
 * Projects
 * ------------------------------------------------------------------ */

export async function projectsView(db: Db) {
  const [projects, entries, expenses, benefits, { settings }] = await Promise.all([
    rows<Record<string, unknown> & { id: string; planned_hours: number | null; planned_budget_cents: number | null; estimated_monthly_benefit_cents: number | null; status: string; created_at: string }>(
      db.from("biz_projects").select("*").order("status").order("name"),
    ),
    rows<{ project_id: string; started_at: string; ended_at: string | null; rate_cents: number }>(
      db.from("biz_time_entries").select("project_id, started_at, ended_at, rate_cents").eq("status", "confirmed").not("project_id", "is", null).limit(20000),
    ),
    rows<{ project_id: string; amount_cents: number }>(
      db.from("biz_transactions").select("project_id, amount_cents").eq("kind", "expense").is("voided_at", null).not("project_id", "is", null),
    ),
    rows<{ id: string; project_id: string; kind: string; amount_cents: number | null; minutes_saved: number | null; verified: boolean; evidence: string; occurred_on: string }>(
      db.from("biz_project_benefits").select("*").order("occurred_on", { ascending: false }),
    ),
    loadSettings(db),
  ]);
  const now = Date.now();
  const recentCutoff = now - 30 * 86400000;
  return {
    settings,
    projects: projects.map((p) => {
      const mine = entries.filter((e) => e.project_id === p.id);
      let seconds = 0;
      let laborCents = 0;
      let recentSeconds = 0;
      for (const e of mine) {
        const end = e.ended_at ? new Date(e.ended_at).getTime() : now;
        const secs = Math.max(0, (end - new Date(e.started_at).getTime()) / 1000);
        seconds += secs;
        laborCents += (secs * e.rate_cents) / 3600;
        if (end >= recentCutoff) recentSeconds += secs;
      }
      const direct = expenses.filter((x) => x.project_id === p.id).reduce((s, x) => s + x.amount_cents, 0);
      const bens = benefits.filter((b) => b.project_id === p.id);
      // Time saved is valued at the current hourly target.
      const value = (b: (typeof bens)[number]) =>
        b.kind === "time_saved" ? Math.round(((b.minutes_saved ?? 0) / 60) * settings.hourlyTargetCents) : (b.amount_cents ?? 0);
      const verifiedCents = bens.filter((b) => b.verified).reduce((s, b) => s + value(b), 0);
      const estimatedCents = bens.filter((b) => !b.verified).reduce((s, b) => s + value(b), 0);
      const investment = Math.round(laborCents) + direct;
      const flags: string[] = [];
      const hours = seconds / 3600;
      if (p.planned_hours != null && hours > p.planned_hours) flags.push(`Over plan: ${hours.toFixed(1)} of ${p.planned_hours} hours.`);
      if (p.planned_budget_cents != null && direct > p.planned_budget_cents) flags.push("Over its spending budget.");
      if (p.status === "active" && hours >= 10 && verifiedCents === 0 && recentSeconds >= 3 * 3600) {
        flags.push("10+ hours in with no verified benefit yet — worth reviewing, pausing or reprioritizing.");
      }
      return {
        ...p,
        hours,
        recentHours: recentSeconds / 3600,
        laborCents: Math.round(laborCents),
        directExpensesCents: direct,
        investmentCents: investment,
        verifiedBenefitCents: verifiedCents,
        estimatedBenefitCents: estimatedCents,
        actualRoiPct: investment > 0 ? ((verifiedCents - investment) / investment) * 100 : null,
        breakEvenMonths:
          p.estimated_monthly_benefit_cents && p.estimated_monthly_benefit_cents > 0
            ? Math.max(investment - verifiedCents, 0) / p.estimated_monthly_benefit_cents
            : null,
        benefits: bens,
        flags,
      };
    }),
  };
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

export async function settingsView(db: Db) {
  const [{ settings, updatedAt }, categories, resets, accounts, position, rates] = await Promise.all([
    loadSettings(db),
    loadCategories(db),
    rows(db.from("biz_resets").select("*").order("created_at", { ascending: false }).limit(20)),
    rows(db.from("biz_accounts").select("*").order("sort").order("name")),
    loadPosition(db),
    rows(db.from("biz_rate_history").select("effective_from, hourly_target_cents").order("effective_from", { ascending: false }).limit(20)),
  ]);
  return { settings, updatedAt, categories, resets, accounts, inventory: position.inventory, reset: position.reset, rates };
}
