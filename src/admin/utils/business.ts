// Business management: shared by the owner-only API (api/admin/business.ts,
// api/_lib/business*.ts), the daily job (api/business/process.ts) and the
// admin Business pages and timer (src/admin/pages/business/, the TopBar
// timer). Mirrors the biz_* tables and functions in
// supabase/migrations/20261210050000_business_management.sql.
// Pure module — no browser or Node APIs (Intl only).
//
// Every financial figure here is deterministic integer-cent arithmetic on
// recorded data. Nothing is guessed: where data is missing the result says
// so (flags), and the payday recommendation is withheld rather than made up.
// Geega Games is a single-member LLC taxed by default, so owner pay is an
// owner's draw — never an expense — and the hourly target is a goal, not a
// debt the business owes.

/* ------------------------------------------------------------------ *
 * Basics
 * ------------------------------------------------------------------ */

export const BIZ_TIME_ZONE = "America/Chicago";
export const BIZ_ADMIN_BASE = "/admin_dashboard/business";

export const BIZ_SUBSECTIONS = [
  { key: "overview", label: "Overview" },
  { key: "time", label: "Time" },
  { key: "payday", label: "Pay" },
  { key: "expenses", label: "Expenses" },
  { key: "money", label: "Money" },
  { key: "projects", label: "Projects" },
  { key: "settings", label: "Settings" },
] as const;

export type BizSubsection = (typeof BIZ_SUBSECTIONS)[number]["key"];

export function isBizSubsection(value: unknown): value is BizSubsection {
  return BIZ_SUBSECTIONS.some((s) => s.key === value);
}

/** "/admin_dashboard/business/payday" → "payday" (overview when missing or unknown). */
export function bizSubsectionOf(path: string): BizSubsection {
  const clean = path.split("?")[0].replace(/\/+$/, "");
  const rest = clean.startsWith(BIZ_ADMIN_BASE) ? clean.slice(BIZ_ADMIN_BASE.length + 1) : "";
  const key = rest.split("/")[0];
  return isBizSubsection(key) ? key : "overview";
}

export type Bucket = "revenue" | "development" | "admin";
export const BUCKET_LABELS: Record<Bucket, string> = {
  revenue: "Revenue generation",
  development: "Business development",
  admin: "Administration",
};

export interface BizCategory {
  key: string;
  label: string;
  bucket: Bucket;
  /** Unused since 20261210070000 (no idle rule for timers started by hand). */
  tracking: "dashboard" | "offline";
  sort: number;
  active: boolean;
  /** This job's hourly rate; null = the default hourly rate. */
  rateCents: number | null;
}

/** The hourly rate work in `categoryKey` earns now. */
export function jobRateCents(categories: Pick<BizCategory, "key" | "rateCents">[] | null | undefined, categoryKey: string, defaultCents: number): number {
  return categories?.find((c) => c.key === categoryKey)?.rateCents ?? defaultCents;
}

/** Money as cents → "$1,234.56"; negative as "−$12.00". */
export function money(cents: number | null | undefined): string {
  if (cents == null || !Number.isFinite(cents)) return "—";
  const s = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Math.abs(cents) / 100);
  return cents < 0 ? `−${s}` : s;
}

/** Whole dollars, for headline figures: "$1,235". */
export function moneyWhole(cents: number | null | undefined): string {
  if (cents == null || !Number.isFinite(cents)) return "—";
  const s = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(
    Math.abs(cents) / 100,
  );
  return cents < 0 ? `−${s}` : s;
}

/** Seconds → "3h 25m" / "45m" / "0m". */
export function hoursLabel(seconds: number): string {
  const total = Math.max(0, Math.round(seconds / 60));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${m.toString().padStart(2, "0")}m` : `${m}m`;
}

/** Seconds → "1:05:09" for the running timer. */
export function clockLabel(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${m.toString().padStart(2, "0")}:${sec.toString().padStart(2, "0")}`;
}

/** Target pay for `seconds` at `rateCents` per hour, rounded to the cent. */
export function earnedCents(seconds: number, rateCents: number): number {
  return Math.round((Math.max(0, seconds) * rateCents) / 3600);
}

/** a / b as a percentage with guards; null when b is 0. */
export function pct(a: number, b: number): number | null {
  return b === 0 ? null : (a / b) * 100;
}

/* ------------------------------------------------------------------ *
 * Chicago calendar
 * ------------------------------------------------------------------ */

const PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: BIZ_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function localParts(at: Date): { y: number; m: number; d: number; hh: number; mm: number } {
  const p = Object.fromEntries(PARTS.formatToParts(at).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hh: Number(p.hour), mm: Number(p.minute) };
}

/** "YYYY-MM-DD" of `at` in Chicago. */
export function localDate(at: Date = new Date()): string {
  const { y, m, d } = localParts(at);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** The instant of 00:00 Chicago on a "YYYY-MM-DD" date (DST-safe). */
export function chicagoMidnight(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  for (const offsetHours of [6, 5]) {
    const guess = new Date(Date.UTC(y, m - 1, d, offsetHours));
    const p = localParts(guess);
    if (p.hh === 0 && p.mm === 0 && p.d === d) return guess;
  }
  // Unreachable for America/Chicago (midnight always exists there).
  return new Date(Date.UTC(y, m - 1, d, 6));
}

/** "YYYY-MM-DD" + n days. */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

function weekday(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export interface Period {
  start: string; // ISO instant
  end: string; // ISO instant (exclusive)
  label: string;
  /** Chicago dates, end exclusive. */
  startDate: string;
  endDate: string;
}

function period(startDate: string, endDate: string, label: string): Period {
  return {
    start: chicagoMidnight(startDate).toISOString(),
    end: chicagoMidnight(endDate).toISOString(),
    label,
    startDate,
    endDate,
  };
}

const SHORT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
function shortDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return SHORT.format(new Date(Date.UTC(y, m - 1, d)));
}

/** The pay period containing `at`: payday 00:00 to the next payday 00:00 (Chicago). Matches biz_pay_period(). */
export function payPeriodOf(at: Date, paydayWeekday: number): Period {
  const today = localDate(at);
  const back = (weekday(today) - paydayWeekday + 7) % 7;
  const startDate = addDays(today, -back);
  const endDate = addDays(startDate, 7);
  return period(startDate, endDate, `${shortDate(startDate)} – ${shortDate(addDays(endDate, -1))}`);
}

export function dayOf(at: Date): Period {
  const d = localDate(at);
  return period(d, addDays(d, 1), shortDate(d));
}

export function monthOf(at: Date): Period {
  const [y, m] = localDate(at).split("-").map(Number);
  const start = `${y}-${String(m).padStart(2, "0")}-01`;
  const end = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  return period(start, end, new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1))));
}

export function quarterOf(at: Date): Period {
  const [y, m] = localDate(at).split("-").map(Number);
  const q = Math.floor((m - 1) / 3);
  const sm = q * 3 + 1;
  const start = `${y}-${String(sm).padStart(2, "0")}-01`;
  const end = sm + 3 > 12 ? `${y + 1}-01-01` : `${y}-${String(sm + 3).padStart(2, "0")}-01`;
  return period(start, end, `Q${q + 1} ${y}`);
}

export function yearOf(at: Date): Period {
  const y = Number(localDate(at).slice(0, 4));
  return period(`${y}-01-01`, `${y + 1}-01-01`, String(y));
}

/** The period of the same kind just before `p`. */
export function previousPeriod(p: Period, kind: "day" | "week" | "month" | "quarter" | "year"): Period {
  const before = new Date(new Date(p.start).getTime() - 60 * 60 * 1000);
  switch (kind) {
    case "day":
      return dayOf(before);
    case "week": {
      const startDate = addDays(p.startDate, -7);
      return period(startDate, p.startDate, `${shortDate(startDate)} – ${shortDate(addDays(p.startDate, -1))}`);
    }
    case "month":
      return monthOf(before);
    case "quarter":
      return quarterOf(before);
    case "year":
      return yearOf(before);
  }
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

export interface BizSettings {
  hourlyTargetCents: number;
  paydayWeekday: number;
  taxReserveBps: number;
  protectedCapitalCents: number;
  minCashReserveCents: number;
  purchaseFundTargetCents: number;
  obligationsHorizonDays: number;
  weeklyHouseholdGoalCents: number;
  monthlyHouseholdGoalCents: number;
  inactivityMinutes: number;
  autoTrack: boolean;
  maxOfflineHours: number;
  pageCategories: Record<string, string>;
  allocRevenuePct: number;
  allocDevelopmentPct: number;
  allocAdminPct: number;
  minMarginBps: number;
  minHourlyProfitCents: number;
  estFeeBps: number;
  estFeeFixedCents: number;
  balanceStaleDays: number;
}

const SETTINGS_COLUMNS: Record<keyof BizSettings, string> = {
  hourlyTargetCents: "hourly_target_cents",
  paydayWeekday: "payday_weekday",
  taxReserveBps: "tax_reserve_bps",
  protectedCapitalCents: "protected_capital_cents",
  minCashReserveCents: "min_cash_reserve_cents",
  purchaseFundTargetCents: "purchase_fund_target_cents",
  obligationsHorizonDays: "obligations_horizon_days",
  weeklyHouseholdGoalCents: "weekly_household_goal_cents",
  monthlyHouseholdGoalCents: "monthly_household_goal_cents",
  inactivityMinutes: "inactivity_minutes",
  autoTrack: "auto_track",
  maxOfflineHours: "max_offline_hours",
  pageCategories: "page_categories",
  allocRevenuePct: "alloc_revenue_pct",
  allocDevelopmentPct: "alloc_development_pct",
  allocAdminPct: "alloc_admin_pct",
  minMarginBps: "min_margin_bps",
  minHourlyProfitCents: "min_hourly_profit_cents",
  estFeeBps: "est_fee_bps",
  estFeeFixedCents: "est_fee_fixed_cents",
  balanceStaleDays: "balance_stale_days",
};

export const DEFAULT_SETTINGS: BizSettings = {
  hourlyTargetCents: 2000,
  paydayWeekday: 5,
  taxReserveBps: 2500,
  protectedCapitalCents: 200000,
  minCashReserveCents: 50000,
  purchaseFundTargetCents: 0,
  obligationsHorizonDays: 30,
  weeklyHouseholdGoalCents: 25000,
  monthlyHouseholdGoalCents: 108300,
  inactivityMinutes: 30,
  autoTrack: true,
  maxOfflineHours: 6,
  pageCategories: {},
  allocRevenuePct: 70,
  allocDevelopmentPct: 20,
  allocAdminPct: 10,
  minMarginBps: 3000,
  minHourlyProfitCents: 2000,
  estFeeBps: 290,
  estFeeFixedCents: 30,
  balanceStaleDays: 7,
};

export function settingsFromRow(row: Record<string, unknown> | null | undefined): BizSettings {
  const out = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
  if (!row) return out as unknown as BizSettings;
  for (const [key, col] of Object.entries(SETTINGS_COLUMNS)) {
    const v = row[col];
    if (v === undefined || v === null) continue;
    if (key === "autoTrack") out[key] = Boolean(v);
    else if (key === "pageCategories") out[key] = typeof v === "object" ? v : {};
    else out[key] = Number(v);
  }
  return out as unknown as BizSettings;
}

export function settingsToRow(s: BizSettings): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  for (const [key, col] of Object.entries(SETTINGS_COLUMNS)) row[col] = s[key as keyof BizSettings];
  return row;
}

type IntRule = [keyof BizSettings, number, number, string];
const INT_RULES: IntRule[] = [
  ["hourlyTargetCents", 0, 100000, "Hourly target must be between $0 and $1,000."],
  ["paydayWeekday", 0, 6, "Choose a payday."],
  ["taxReserveBps", 0, 6000, "Tax reserve must be between 0% and 60%."],
  ["protectedCapitalCents", 0, 100000000, "Protected operating capital is out of range."],
  ["minCashReserveCents", 0, 100000000, "Minimum cash reserve is out of range."],
  ["purchaseFundTargetCents", 0, 100000000, "Purchase fund target is out of range."],
  ["obligationsHorizonDays", 7, 120, "Look ahead between 7 and 120 days for upcoming bills."],
  ["weeklyHouseholdGoalCents", 0, 10000000, "Weekly household goal is out of range."],
  ["monthlyHouseholdGoalCents", 0, 50000000, "Monthly household goal is out of range."],
  ["inactivityMinutes", 1, 60, "Stop the packing timer after 1 to 60 quiet minutes."],
  ["maxOfflineHours", 1, 16, "The longest timer session must be between 1 and 16 hours."],
  ["allocRevenuePct", 0, 100, "Allocation targets must be 0–100%."],
  ["allocDevelopmentPct", 0, 100, "Allocation targets must be 0–100%."],
  ["allocAdminPct", 0, 100, "Allocation targets must be 0–100%."],
  ["minMarginBps", 0, 9000, "Minimum margin must be between 0% and 90%."],
  ["minHourlyProfitCents", 0, 100000, "Minimum hourly profit is out of range."],
  ["estFeeBps", 0, 2000, "Estimated fee rate must be between 0% and 20%."],
  ["estFeeFixedCents", 0, 500, "Estimated fixed fee must be between $0 and $5."],
  ["balanceStaleDays", 1, 60, "Balance freshness must be between 1 and 60 days."],
];

export function validateSettings(raw: unknown): { ok: true; settings: BizSettings } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Send the settings to save." };
  const r = raw as Record<string, unknown>;
  const out = { ...DEFAULT_SETTINGS };
  for (const [key, min, max, error] of INT_RULES) {
    const v = r[key];
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) return { ok: false, error };
    (out as Record<string, unknown>)[key] = v;
  }
  if (typeof r.autoTrack !== "boolean") return { ok: false, error: "Say whether packing is tracked automatically." };
  out.autoTrack = r.autoTrack;
  if (out.allocRevenuePct + out.allocDevelopmentPct + out.allocAdminPct !== 100) {
    return { ok: false, error: "Time allocation targets must add up to 100%." };
  }
  const pc = r.pageCategories ?? {};
  if (typeof pc !== "object" || Array.isArray(pc)) return { ok: false, error: "Invalid page categories." };
  const pages: Record<string, string> = {};
  for (const [page, cat] of Object.entries(pc as Record<string, unknown>)) {
    if (!/^[a-z0-9-]{1,40}$/.test(page) || typeof cat !== "string" || !/^[a-z0-9_]{2,40}$/.test(cat)) {
      return { ok: false, error: "Invalid page categories." };
    }
    pages[page] = cat;
  }
  if (Object.keys(pages).length > 60) return { ok: false, error: "Too many page categories." };
  out.pageCategories = pages;
  return { ok: true, settings: out };
}

/* ------------------------------------------------------------------ *
 * Automatic categorization of dashboard work
 * ------------------------------------------------------------------ */

/** Admin section → the category its work usually is. The owner can override any of these in Settings. */
export const PAGE_CATEGORIES: Record<string, string> = {
  overview: "business_management",
  inventory: "inventory_processing",
  orders: "order_fulfillment",
  pos: "direct_sales",
  "trade-evaluator": "direct_sales",
  trades: "direct_sales",
  consignments: "direct_sales",
  pickup: "order_fulfillment",
  scanning: "card_scanning",
  announcements: "marketing",
  "buying-leads": "collection_sourcing",
  acquisitions: "collection_sourcing",
  sorting: "direct_sales",
  "partner-leads": "collection_sourcing",
  partners: "collection_sourcing",
  marketing: "marketing",
  users: "business_management",
  trends: "performance_review",
  "market-insights": "research_development",
  "market-intel": "research_development",
  sale: "marketing",
  "yard-sale": "direct_sales",
  vacation: "business_management",
  "checkout-settings": "business_management",
  tournaments: "marketing",
  "cube-checklist": "customer_service",
  "audit-log": "business_management",
  business: "bookkeeping",
};

/** Business subsections are themselves work of different kinds. */
const BUSINESS_PAGE_CATEGORIES: Record<string, string> = {
  overview: "performance_review",
  time: "business_management",
  payday: "financial_planning",
  expenses: "bookkeeping",
  money: "bookkeeping",
  projects: "business_management",
  settings: "business_management",
};

export interface DetectedWork {
  page: string;
  categoryKey: string;
  collectionId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What the owner is working on, from the admin path. A buying lead that is
 * open becomes the collection (evaluating it); price alerts are pricing.
 */
export function detectWork(path: string, overrides: Record<string, string> = {}): DetectedWork {
  const [pathname, search = ""] = path.split("?");
  const clean = pathname.replace(/\/+$/, "");
  const rest = clean.startsWith("/admin_dashboard") ? clean.slice("/admin_dashboard".length + 1) : "";
  const parts = rest.split("/").filter(Boolean);
  const section = parts[0] || "overview";
  const query = new URLSearchParams(search);
  let page = section;
  let categoryKey = PAGE_CATEGORIES[section] ?? "business_management";
  let collectionId: string | null = null;

  if (section === "business") {
    const sub = parts[1] && BUSINESS_PAGE_CATEGORIES[parts[1]] ? parts[1] : "overview";
    page = `business-${sub}`;
    categoryKey = BUSINESS_PAGE_CATEGORIES[sub];
  } else if (section === "buying-leads") {
    const id = query.get("submission");
    if (id && UUID.test(id)) {
      collectionId = id;
      categoryKey = "collection_evaluation";
      page = "buying-lead";
    }
  } else if (section === "inventory" && query.get("tab") === "price-alerts") {
    categoryKey = "card_pricing";
    page = "price-alerts";
  }
  const override = overrides[page] ?? overrides[section];
  if (override) categoryKey = override;
  return { page, categoryKey, collectionId };
}

/* ------------------------------------------------------------------ *
 * Shapes returned by the database functions
 * ------------------------------------------------------------------ */

export interface PeriodTotals {
  start: string;
  end: string;
  orders: {
    count: number;
    merchandiseCents: number;
    consignedCents: number;
    shippingIncomeCents: number;
    salesTaxCents: number;
    postageCents: number;
    feesVerifiedCents: number;
    feesEstimatedCents: number;
    feesUnverifiedCount: number;
    cogsCents: number;
    cogsEstimatedCents: number;
    cogsMissingCount: number;
    byChannel: Record<string, number>;
  };
  refundsCents: number;
  consignmentCommissionCents: number;
  external: {
    salesCents: number;
    taxCents: number;
    feeCents: number;
    shippingCostCents: number;
    cogsCents: number;
    cogsEstimatedCents: number;
    cogsMissingCount: number;
    refundsCents: number;
    byChannel: Record<string, number>;
  };
  expenses: { totalCents: number; byCategory: Record<string, number> };
  purchases: { leadCount: number; leadCents: number; otherCount: number; otherCents: number };
  owner: { drawsHourlyCents: number; drawsDiscretionaryCents: number; contributionsCents: number; drawCount: number };
  taxes: { incomeTaxPaidCents: number; salesTaxRemittedCents: number };
  time: {
    seconds: number;
    targetCents: number;
    byBucket: Partial<Record<Bucket, number>>;
    byCategory: Record<string, number>;
    pendingCount: number;
    running: boolean;
  };
}

export interface AccountPosition {
  id: string;
  name: string;
  kind: "bank" | "processor" | "marketplace" | "cash" | "reserve" | "other";
  provider: string | null;
  countsAsCash: boolean;
  availableCents: number | null;
  pendingCents: number | null;
  asOf: string | null;
  source: string | null;
}

export interface RecurringExpense {
  id: string;
  name: string;
  amountCents: number;
  cadence: "weekly" | "monthly" | "quarterly" | "yearly";
  nextDueOn: string;
  expenseCategory: string;
}

export interface Position {
  asOf: string;
  accounts: AccountPosition[];
  inventory: {
    retailCents: number;
    costedCostCents: number;
    uncostedRetailCents: number;
    uncostedLines: number;
    lines: number;
    units: number;
  };
  reset: null | {
    id: string;
    resetAt: string;
    inventoryCostBasisCents: number;
    startingCashCents: number;
    startingCapitalCents: number;
    obligationsCents: number;
    taxReserveCents: number;
    liquidationPlanned: boolean;
    expectedLiquidationCents: number | null;
    purchasesSinceCents: number;
    cogsSinceCents: number;
    poolRemainingCents: number;
  };
  storeCreditOutstandingCents: number;
  payables: { openCents: number; dueSoonCents: number; count: number };
  receivablesCents: number;
  recurring: RecurringExpense[];
  salesTax: { collectedCents: number; remittedCents: number };
  review: { importLines: number; transactions: number; timeEntries: number };
}

/** Coerces numeric strings (bigint over the wire) to numbers, deeply. */
export function numberify<T>(value: unknown): T {
  if (Array.isArray(value)) return value.map((v) => numberify(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = numberify(v);
    return out as T;
  }
  return value as T;
}

/* ------------------------------------------------------------------ *
 * Profit
 * ------------------------------------------------------------------ */

export interface Profit {
  /** Sales revenue: merchandise + shipping charged + consignment commission + external sales − refunds. Sales tax excluded. */
  revenueCents: number;
  salesTaxCollectedCents: number;
  feesCents: number;
  feesEstimatedCents: number;
  postageCents: number;
  sellingCostsCents: number;
  cogsCents: number;
  cogsEstimatedCents: number;
  cogsMissingCount: number;
  grossProfitCents: number;
  expensesCents: number;
  netProfitCents: number;
  /** Net profit ÷ revenue (margin, not markup). null without revenue. */
  marginPct: number | null;
  purchasesCents: number;
  drawsCents: number;
  contributionsCents: number;
  hours: number;
  targetCents: number;
  /** Net profit per confirmed labor hour. */
  profitPerHourCents: number | null;
  /** Owner draws per confirmed labor hour. */
  compPerHourCents: number | null;
  complete: boolean;
  notes: string[];
}

export function profitOf(t: PeriodTotals): Profit {
  const o = t.orders;
  const x = t.external;
  const revenue =
    o.merchandiseCents + o.shippingIncomeCents + t.consignmentCommissionCents + x.salesCents - t.refundsCents - x.refundsCents;
  const fees = o.feesVerifiedCents + o.feesEstimatedCents + x.feeCents;
  const postage = o.postageCents + x.shippingCostCents;
  const selling = fees + postage;
  const cogs = o.cogsCents + x.cogsCents;
  const cogsMissing = o.cogsMissingCount + x.cogsMissingCount;
  const gross = revenue - cogs - selling;
  const net = gross - t.expenses.totalCents;
  const hours = t.time.seconds / 3600;
  const draws = t.owner.drawsHourlyCents + t.owner.drawsDiscretionaryCents;
  const notes: string[] = [];
  if (o.feesEstimatedCents > 0) {
    notes.push(`${o.feesUnverifiedCount} order fee${o.feesUnverifiedCount === 1 ? " is" : "s are"} estimated until verified with the processor.`);
  }
  if (cogsMissing > 0) {
    notes.push(
      `Cost of goods is unknown for ${cogsMissing} sale${cogsMissing === 1 ? "" : "s"}, so profit is overstated. A financial reset sets the inventory cost basis.`,
    );
  }
  if (o.cogsEstimatedCents + x.cogsEstimatedCents > 0) {
    notes.push("Some cost of goods is estimated from the inventory cost-to-retail ratio.");
  }
  return {
    revenueCents: revenue,
    salesTaxCollectedCents: o.salesTaxCents + x.taxCents,
    feesCents: fees,
    feesEstimatedCents: o.feesEstimatedCents,
    postageCents: postage,
    sellingCostsCents: selling,
    cogsCents: cogs,
    cogsEstimatedCents: o.cogsEstimatedCents + x.cogsEstimatedCents,
    cogsMissingCount: cogsMissing,
    grossProfitCents: gross,
    expensesCents: t.expenses.totalCents,
    netProfitCents: net,
    marginPct: revenue > 0 ? (net / revenue) * 100 : null,
    purchasesCents: t.purchases.leadCents + t.purchases.otherCents,
    drawsCents: draws,
    contributionsCents: t.owner.contributionsCents,
    hours,
    targetCents: t.time.targetCents,
    profitPerHourCents: hours > 0 ? Math.round(net / hours) : null,
    compPerHourCents: hours > 0 ? Math.round(draws / hours) : null,
    complete: cogsMissing === 0,
    notes,
  };
}

/* ------------------------------------------------------------------ *
 * Upcoming recurring expenses
 * ------------------------------------------------------------------ */

export function nextOccurrence(date: string, cadence: RecurringExpense["cadence"]): string {
  if (cadence === "weekly") return addDays(date, 7);
  const [y, m, d] = date.split("-").map(Number);
  const months = cadence === "monthly" ? 1 : cadence === "quarterly" ? 3 : 12;
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

/** Total of every occurrence due from `today` through `today + days` (overdue ones included once). */
export function recurringDueWithin(items: RecurringExpense[], today: string, days: number): { totalCents: number; count: number } {
  const until = addDays(today, days);
  let total = 0;
  let count = 0;
  for (const item of items) {
    let due = item.nextDueOn;
    let guard = 0;
    while (due <= until && guard < 120) {
      total += item.amountCents;
      count += 1;
      due = nextOccurrence(due, item.cadence);
      guard += 1;
    }
  }
  return { totalCents: total, count };
}

/* ------------------------------------------------------------------ *
 * Operating capital and the maximum safe owner draw
 * ------------------------------------------------------------------ */

export interface CapitalInput {
  position: Position;
  settings: BizSettings;
  /** Year-to-date (Chicago calendar year) profit. */
  ytd: Profit;
  ytdIncomeTaxPaidCents: number;
  now: Date;
}

export interface Capital {
  cashCents: number;
  pendingPayoutsCents: number;
  reserveAccountsCents: number;
  inventoryCostCents: number;
  inventoryCostMethod: "reset_pool" | "item_costs_only";
  inventoryRetailCents: number;
  receivablesCents: number;
  salesTaxLiabilityCents: number;
  incomeTaxReserveCents: number;
  incomeTaxUnfundedCents: number;
  storeCreditCents: number;
  payablesOpenCents: number;
  payablesDueSoonCents: number;
  recurringDueSoonCents: number;
  recurringDueSoonCount: number;
  /** Cash left after reserves, bills due soon and the cash floors — before any draw. */
  purchasingPowerCents: number;
  /** Cash + reserves + pending payouts + receivables + inventory at cost − liabilities. */
  netOperatingCapitalCents: number;
  protectedCapitalCents: number;
  capitalHeadroomCents: number;
  cashHeadroomCents: number;
  maxSafeDrawCents: number;
  /** A draw can't be recommended while any of these hold. */
  blockers: string[];
  warnings: string[];
  /** The rules, in words, with this business's numbers. */
  rules: string[];
}

function daysOld(asOf: string, now: Date): number {
  return (now.getTime() - new Date(asOf).getTime()) / 86400000;
}

/**
 * The conservative rules behind every payday number:
 *  1. Spendable cash = latest cleared balances of cash accounts. Pending
 *     payouts and inventory are never cash.
 *  2. From it come: sales tax collected but not yet remitted, the estimated
 *     income-tax reserve not already held in a reserve account, payables and
 *     recurring bills due within the look-ahead, the minimum cash reserve and
 *     the purchase fund target. What's left is purchasing power.
 *  3. Net operating capital = cash + reserve accounts + pending payouts +
 *     receivables + inventory at cost − (sales tax owed + income-tax reserve +
 *     all open payables + store credit owed). A draw may not take it below the
 *     protected operating capital target. Inventory market value never counts.
 *  4. Maximum safe draw = the smaller of (2) and (3)'s headroom, never below
 *     $0, rounded down to whole dollars. Each item is subtracted once per rule.
 */
export function computeCapital({ position, settings, ytd, ytdIncomeTaxPaidCents, now }: CapitalInput): Capital {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const cashAccounts = position.accounts.filter((a) => a.countsAsCash);
  const reserveAccounts = position.accounts.filter((a) => a.kind === "reserve");

  if (cashAccounts.length === 0) blockers.push("No cash account is set up. Add your business bank account under Money.");
  let cash = 0;
  let pending = 0;
  for (const a of cashAccounts) {
    if (a.availableCents == null || a.asOf == null) {
      blockers.push(`${a.name} has no balance recorded yet.`);
      continue;
    }
    const age = daysOld(a.asOf, now);
    if (age > settings.balanceStaleDays) {
      blockers.push(`${a.name}'s balance is ${Math.floor(age)} days old (limit ${settings.balanceStaleDays}). Update it under Money.`);
    }
    cash += a.availableCents;
    pending += a.pendingCents ?? 0;
  }
  // Pending money in non-cash accounts (e.g. a marketplace balance) is still capital.
  for (const a of position.accounts) {
    if (!a.countsAsCash && a.kind !== "reserve") pending += Math.max(a.availableCents ?? 0, 0) + (a.pendingCents ?? 0);
  }
  const reserveHeld = reserveAccounts.reduce((sum, a) => sum + Math.max(a.availableCents ?? 0, 0), 0);

  const salesTax = Math.max(position.salesTax.collectedCents - position.salesTax.remittedCents, 0);
  const incomeTaxReserve = Math.max(
    Math.round((Math.max(ytd.netProfitCents, 0) * settings.taxReserveBps) / 10000) - ytdIncomeTaxPaidCents,
    0,
  );
  const incomeTaxUnfunded = Math.max(incomeTaxReserve - reserveHeld, 0);
  if (!ytd.complete) {
    warnings.push("Year-to-date profit is missing some cost of goods, so the tax reserve is on the high side (conservative).");
  }

  let inventoryCost: number;
  let method: Capital["inventoryCostMethod"];
  if (position.reset) {
    inventoryCost = position.reset.poolRemainingCents;
    method = "reset_pool";
  } else {
    inventoryCost = position.inventory.costedCostCents;
    method = "item_costs_only";
    if (position.inventory.uncostedLines > 0) {
      warnings.push(
        `${position.inventory.uncostedLines} of ${position.inventory.lines} inventory lines have no cost, so inventory counts at ${moneyWhole(inventoryCost)} — operating capital is understated (conservative). A financial reset fixes this.`,
      );
    }
  }

  const today = localDate(now);
  const recurring = recurringDueWithin(position.recurring, today, settings.obligationsHorizonDays);
  const payablesDueSoon = position.payables.dueSoonCents;

  const purchasingPower =
    cash - salesTax - incomeTaxUnfunded - payablesDueSoon - recurring.totalCents - settings.minCashReserveCents - settings.purchaseFundTargetCents;

  const liabilities = salesTax + incomeTaxReserve + position.payables.openCents + Math.max(position.storeCreditOutstandingCents, 0);
  const netCapital = cash + reserveHeld + pending + position.receivablesCents + inventoryCost - liabilities;
  const capitalHeadroom = netCapital - settings.protectedCapitalCents;

  const rawMax = Math.max(Math.min(purchasingPower, capitalHeadroom), 0);
  const maxSafe = Math.floor(rawMax / 100) * 100;

  if (position.review.importLines > 0) {
    warnings.push(`${position.review.importLines} imported statement line${position.review.importLines === 1 ? "" : "s"} still need review.`);
  }

  const rules = [
    `Spendable cash ${money(cash)} (cleared balances only; ${money(pending)} pending and inventory never count as cash).`,
    `Set aside: sales tax owed ${money(salesTax)}, unfunded income-tax reserve ${money(incomeTaxUnfunded)} (${settings.taxReserveBps / 100}% of year-to-date profit, estimate), bills due in ${settings.obligationsHorizonDays} days ${money(payablesDueSoon + recurring.totalCents)}, minimum cash ${money(settings.minCashReserveCents)}${settings.purchaseFundTargetCents > 0 ? `, purchase fund ${money(settings.purchaseFundTargetCents)}` : ""}. Left: ${money(purchasingPower)}.`,
    `Net operating capital ${money(netCapital)} (inventory at cost ${money(inventoryCost)}, not market value) must stay at or above ${money(settings.protectedCapitalCents)}. Headroom: ${money(capitalHeadroom)}.`,
    `Maximum safe draw = the smaller of the two, rounded down: ${money(maxSafe)}.`,
  ];

  return {
    cashCents: cash,
    pendingPayoutsCents: pending,
    reserveAccountsCents: reserveHeld,
    inventoryCostCents: inventoryCost,
    inventoryCostMethod: method,
    inventoryRetailCents: position.inventory.retailCents,
    receivablesCents: position.receivablesCents,
    salesTaxLiabilityCents: salesTax,
    incomeTaxReserveCents: incomeTaxReserve,
    incomeTaxUnfundedCents: incomeTaxUnfunded,
    storeCreditCents: Math.max(position.storeCreditOutstandingCents, 0),
    payablesOpenCents: position.payables.openCents,
    payablesDueSoonCents: payablesDueSoon,
    recurringDueSoonCents: recurring.totalCents,
    recurringDueSoonCount: recurring.count,
    purchasingPowerCents: purchasingPower,
    netOperatingCapitalCents: netCapital,
    protectedCapitalCents: settings.protectedCapitalCents,
    capitalHeadroomCents: capitalHeadroom,
    cashHeadroomCents: purchasingPower,
    maxSafeDrawCents: maxSafe,
    blockers,
    warnings,
    rules,
  };
}

/* ------------------------------------------------------------------ *
 * Weekly payday
 * ------------------------------------------------------------------ */

export interface PaydayInput {
  period: Period;
  /** Totals for the pay period being reviewed. */
  periodTotals: PeriodTotals;
  capital: Capital;
  /** Target pay earned (confirmed hours × rate) since tracking began / the reset, through the period end. */
  cumulativeTargetCents: number;
  /** Hourly-target draws paid in the same span. */
  cumulativeHourlyDrawsCents: number;
  alreadyDecided: null | { status: "approved" | "paid" | "skipped"; approvedHourlyCents: number; approvedDiscretionaryCents: number };
}

export interface PaydayReview {
  period: Period;
  hours: number;
  targetCents: number;
  realizedProfitCents: number;
  profitComplete: boolean;
  availableCashCents: number;
  taxReservesCents: number;
  outstandingExpensesCents: number;
  operatingCapitalRequirementCents: number;
  maxSafeDrawCents: number;
  unpaidTargetCents: number;
  carriedOverCents: number;
  /** null when withheld (see blockers). */
  recommendedCents: number | null;
  /** How far the recommendation falls short of the unpaid target. */
  shortfallCents: number;
  retainedProfitCents: number | null;
  /** Room for a discretionary draw beyond the hourly target, if any. */
  discretionaryRoomCents: number;
  blockers: string[];
  warnings: string[];
  rules: string[];
  pendingTimeEntries: number;
  timerRunning: boolean;
  decided: PaydayInput["alreadyDecided"];
}

export function buildPayday(input: PaydayInput): PaydayReview {
  const { periodTotals, capital } = input;
  const profit = profitOf(periodTotals);
  const unpaid = Math.max(input.cumulativeTargetCents - input.cumulativeHourlyDrawsCents, 0);
  const carried = Math.max(unpaid - periodTotals.time.targetCents, 0);
  const blockers = [...capital.blockers];
  const warnings = [...capital.warnings];
  if (periodTotals.time.pendingCount > 0) {
    warnings.push(
      `${periodTotals.time.pendingCount} time entr${periodTotals.time.pendingCount === 1 ? "y" : "ies"} in this period ${periodTotals.time.pendingCount === 1 ? "is" : "are"} waiting for confirmation and not counted yet.`,
    );
  }
  if (periodTotals.time.running) warnings.push("A timer is still running in this period.");
  warnings.push(...profit.notes);

  const recommended = blockers.length > 0 ? null : Math.min(unpaid, capital.maxSafeDrawCents);
  const taxReserves = capital.salesTaxLiabilityCents + capital.incomeTaxUnfundedCents;
  return {
    period: input.period,
    hours: profit.hours,
    targetCents: periodTotals.time.targetCents,
    realizedProfitCents: profit.netProfitCents,
    profitComplete: profit.complete,
    availableCashCents: capital.cashCents,
    taxReservesCents: taxReserves,
    outstandingExpensesCents: capital.payablesDueSoonCents + capital.recurringDueSoonCents,
    operatingCapitalRequirementCents: capital.protectedCapitalCents,
    maxSafeDrawCents: capital.maxSafeDrawCents,
    unpaidTargetCents: unpaid,
    carriedOverCents: carried,
    recommendedCents: recommended,
    shortfallCents: recommended == null ? unpaid : unpaid - recommended,
    retainedProfitCents: recommended == null ? null : profit.netProfitCents - recommended,
    discretionaryRoomCents: recommended == null ? 0 : Math.max(capital.maxSafeDrawCents - recommended, 0),
    blockers,
    warnings,
    rules: capital.rules,
    pendingTimeEntries: periodTotals.time.pendingCount,
    timerRunning: periodTotals.time.running,
    decided: input.alreadyDecided,
  };
}

/* ------------------------------------------------------------------ *
 * Time allocation, goals and indicators
 * ------------------------------------------------------------------ */

export interface Allocation {
  bucket: Bucket;
  seconds: number;
  pct: number | null;
  targetPct: number;
}

export function allocationOf(byBucket: Partial<Record<Bucket, number>>, s: BizSettings): Allocation[] {
  const total = (byBucket.revenue ?? 0) + (byBucket.development ?? 0) + (byBucket.admin ?? 0);
  const targets: Record<Bucket, number> = {
    revenue: s.allocRevenuePct,
    development: s.allocDevelopmentPct,
    admin: s.allocAdminPct,
  };
  return (["revenue", "development", "admin"] as Bucket[]).map((bucket) => ({
    bucket,
    seconds: byBucket[bucket] ?? 0,
    pct: total > 0 ? ((byBucket[bucket] ?? 0) / total) * 100 : null,
    targetPct: targets[bucket],
  }));
}

/** One sentence per allocation that's meaningfully off target (10+ points), with at least 3 hours tracked. */
export function allocationAdvice(alloc: Allocation[]): string[] {
  const total = alloc.reduce((sum, a) => sum + a.seconds, 0);
  if (total < 3 * 3600) return [];
  const out: string[] = [];
  for (const a of alloc) {
    if (a.pct == null) continue;
    const diff = a.pct - a.targetPct;
    if (Math.abs(diff) < 10) continue;
    const label = BUCKET_LABELS[a.bucket].toLowerCase();
    if (a.bucket === "revenue" && diff < 0) {
      out.push(`Only ${a.pct.toFixed(0)}% of your time went to ${label} (target ${a.targetPct}%). Listing, pricing and fulfilling orders pay the bills — schedule a block for them first.`);
    } else if (a.bucket === "development" && diff > 0) {
      out.push(`${a.pct.toFixed(0)}% of your time went to ${label} (target ${a.targetPct}%). Check each project is showing measurable progress before adding more hours.`);
    } else if (a.bucket === "admin" && diff > 0) {
      out.push(`${a.pct.toFixed(0)}% of your time went to ${label} (target ${a.targetPct}%). Look for admin work that can be batched or automated.`);
    } else {
      out.push(`${BUCKET_LABELS[a.bucket]} took ${a.pct.toFixed(0)}% of your time (target ${a.targetPct}%).`);
    }
  }
  return out;
}

export interface Projection {
  sampleWeeks: number;
  conservativeCents: number | null;
  expectedCents: number | null;
  optimisticCents: number | null;
}

/** 25th / 50th / 75th percentile of weekly net profit. Needs 4+ weeks of history. */
export function projectWeekly(weeklyNetProfit: number[]): Projection {
  const sample = weeklyNetProfit.filter((n) => Number.isFinite(n));
  if (sample.length < 4) return { sampleWeeks: sample.length, conservativeCents: null, expectedCents: null, optimisticCents: null };
  const sorted = [...sample].sort((a, b) => a - b);
  const q = (p: number) => {
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo));
  };
  return { sampleWeeks: sample.length, conservativeCents: q(0.25), expectedCents: q(0.5), optimisticCents: q(0.75) };
}

export interface GoalProgress {
  goalCents: number;
  paidCents: number;
  pct: number | null;
  remainingCents: number;
  /** Sales needed at the current net margin to fund the rest (null without a positive margin). */
  salesNeededCents: number | null;
  /** Hours needed at the current profit per hour (null without positive profit per hour). */
  hoursNeeded: number | null;
}

export function goalProgress(goalCents: number, paidCents: number, profit: Pick<Profit, "marginPct" | "profitPerHourCents">): GoalProgress {
  const remaining = Math.max(goalCents - paidCents, 0);
  return {
    goalCents,
    paidCents,
    pct: goalCents > 0 ? Math.min((paidCents / goalCents) * 100, 999) : null,
    remainingCents: remaining,
    salesNeededCents: profit.marginPct != null && profit.marginPct > 0 ? Math.round(remaining / (profit.marginPct / 100)) : null,
    hoursNeeded:
      profit.profitPerHourCents != null && profit.profitPerHourCents > 0 ? remaining / profit.profitPerHourCents : null,
  };
}

export type IndicatorTone = "good" | "warn" | "bad" | "unknown";
export interface Indicator {
  key: string;
  label: string;
  tone: IndicatorTone;
  detail: string;
}

export function indicators(args: {
  capital: Capital;
  week: Profit;
  weekTargetCents: number;
  settings: BizSettings;
  position: Position;
  weekAllocation: Allocation[];
  weekDrawsCents: number;
}): Indicator[] {
  const { capital, week, settings, position, weekAllocation, weekDrawsCents } = args;
  const out: Indicator[] = [];

  if (capital.blockers.length > 0) {
    out.push({ key: "pay", label: "Can Geega Games pay you?", tone: "unknown", detail: capital.blockers[0] });
  } else if (capital.maxSafeDrawCents >= args.weekTargetCents && args.weekTargetCents > 0) {
    out.push({ key: "pay", label: "Can Geega Games pay you?", tone: "good", detail: `Yes — up to ${moneyWhole(capital.maxSafeDrawCents)} safely, covering this week's ${moneyWhole(args.weekTargetCents)} target.` });
  } else if (capital.maxSafeDrawCents > 0) {
    out.push({ key: "pay", label: "Can Geega Games pay you?", tone: "warn", detail: `Partly — ${moneyWhole(capital.maxSafeDrawCents)} is safe to draw right now.` });
  } else {
    out.push({ key: "pay", label: "Can Geega Games pay you?", tone: "bad", detail: "Not safely right now: cash or operating capital is at its floor." });
  }

  if (position.reset) {
    const change = capital.netOperatingCapitalCents - position.reset.startingCapitalCents;
    out.push({
      key: "capital",
      label: "Operating capital",
      tone: change >= 0 ? "good" : "bad",
      detail: `${change >= 0 ? "Up" : "Down"} ${moneyWhole(Math.abs(change))} since the reset (now ${moneyWhole(capital.netOperatingCapitalCents)}).`,
    });
  } else {
    out.push({ key: "capital", label: "Operating capital", tone: "unknown", detail: "Do a financial reset to set the starting point to measure growth from." });
  }

  if (week.profitPerHourCents == null) {
    out.push({ key: "hourly", label: "Hourly profitability", tone: "unknown", detail: "No confirmed hours this week yet." });
  } else {
    const ok = week.profitPerHourCents >= settings.hourlyTargetCents;
    out.push({
      key: "hourly",
      label: "Hourly profitability",
      tone: !week.complete ? "unknown" : ok ? "good" : "bad",
      detail: `${money(week.profitPerHourCents)} profit per hour this week vs ${money(settings.hourlyTargetCents)} target${week.complete ? "" : " (cost of goods incomplete)"}.`,
    });
  }

  const goal = settings.weeklyHouseholdGoalCents;
  out.push({
    key: "household",
    label: "Household contribution",
    tone: goal === 0 ? "unknown" : weekDrawsCents >= goal ? "good" : weekDrawsCents > 0 ? "warn" : "bad",
    detail: goal === 0 ? "No weekly goal set." : `${moneyWhole(weekDrawsCents)} of ${moneyWhole(goal)} this pay period.`,
  });

  const dev = weekAllocation.find((a) => a.bucket === "development");
  const rev = weekAllocation.find((a) => a.bucket === "revenue");
  if (dev?.pct == null) {
    out.push({ key: "focus", label: "Development vs revenue time", tone: "unknown", detail: "No confirmed hours this week yet." });
  } else {
    const over = dev.pct - dev.targetPct;
    out.push({
      key: "focus",
      label: "Development vs revenue time",
      tone: over >= 15 ? "bad" : over >= 5 ? "warn" : "good",
      detail: `${dev.pct.toFixed(0)}% development (target ${dev.targetPct}%), ${rev?.pct?.toFixed(0) ?? 0}% revenue (target ${rev?.targetPct ?? 0}%).`,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * CSV statements
 * ------------------------------------------------------------------ */

/** RFC 4180-ish CSV: quotes, escaped quotes, CRLF, a BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

/** "$1,234.56" / "(12.00)" / "-12" / "12.00 CR" → cents; null when not a number. */
export function parseMoney(raw: string | undefined | null): number | null {
  if (raw == null) return null;
  let s = String(raw).trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (/\bDR$/i.test(s)) {
    negative = true;
    s = s.replace(/\s*DR$/i, "");
  }
  s = s.replace(/\s*CR$/i, "");
  if (s.startsWith("-")) {
    negative = !negative;
    s = s.slice(1);
  }
  s = s.replace(/^\+/, "").replace(/[$,\s]/g, "").replace(/^USD/i, "");
  if (!/^\d+(\.\d{1,2})?$|^\.\d{1,2}$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  const cents = Number(whole || "0") * 100 + Number((frac + "00").slice(0, 2));
  return negative ? -cents : cents;
}

/** "12/31/2026", "2026-12-31", "12/31/26", "31 Dec 2026", "Dec 31, 2026" → "2026-12-31". */
export function parseDate(raw: string | undefined | null): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return ymd(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return ymd(y, Number(m[1]), Number(m[2]));
  }
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  m = /^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/.exec(s);
  if (m && months.includes(m[2].toLowerCase())) return ymd(Number(m[3]), months.indexOf(m[2].toLowerCase()) + 1, Number(m[1]));
  m = /^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(s);
  if (m && months.includes(m[1].toLowerCase())) return ymd(Number(m[3]), months.indexOf(m[1].toLowerCase()) + 1, Number(m[2]));
  return null;
}

function ymd(y: number, m: number, d: number): string | null {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1) return null;
  return t.toISOString().slice(0, 10);
}

export interface CsvMapping {
  date: number;
  description: number;
  /** One signed amount column… */
  amount?: number;
  /** …or separate money-out / money-in columns. */
  debit?: number;
  credit?: number;
  /** Running balance, if the statement has one (sets the account balance). */
  balance?: number;
  /** Treat positive amounts as money out (some card statements). */
  invertSign?: boolean;
}

export interface StatementLine {
  postedOn: string;
  amountCents: number;
  description: string;
  balanceCents: number | null;
  /** 1-based count of identical (date, amount, description) lines before it in the file. */
  occurrence: number;
}

/** Guesses columns from a header row. */
export function guessMapping(header: string[]): Partial<CsvMapping> {
  const h = header.map((x) => x.trim().toLowerCase());
  const find = (...names: RegExp[]) => {
    const i = h.findIndex((col) => names.some((n) => n.test(col)));
    return i >= 0 ? i : undefined;
  };
  return {
    date: find(/^(transaction |posted |posting )?date$/, /date/),
    description: find(/^description$/, /description|memo|payee|details|name|merchant/),
    amount: find(/^amount$/, /^net( amount)?$/, /amount/),
    debit: find(/^(debit|withdrawals?|money out|outflow)( amount)?$/),
    credit: find(/^(credit|deposits?|money in|inflow)( amount)?$/),
    balance: find(/^(running )?balance$/),
  };
}

export function statementLines(rows: string[][], mapping: CsvMapping, hasHeader: boolean): { lines: StatementLine[]; errors: string[] } {
  const errors: string[] = [];
  const lines: StatementLine[] = [];
  const seen = new Map<string, number>();
  rows.slice(hasHeader ? 1 : 0).forEach((row, i) => {
    const lineNo = i + (hasHeader ? 2 : 1);
    const postedOn = parseDate(row[mapping.date]);
    const description = (row[mapping.description] ?? "").trim().replace(/\s+/g, " ").slice(0, 500);
    let amount: number | null = null;
    if (mapping.amount != null) amount = parseMoney(row[mapping.amount]);
    else {
      const out = mapping.debit != null ? parseMoney(row[mapping.debit]) : null;
      const inn = mapping.credit != null ? parseMoney(row[mapping.credit]) : null;
      if (out != null || inn != null) amount = (inn ?? 0) - Math.abs(out ?? 0);
    }
    if (amount != null && mapping.invertSign) amount = -amount;
    if (!postedOn) return void errors.push(`Line ${lineNo}: unreadable date.`);
    if (amount == null) return void errors.push(`Line ${lineNo}: unreadable amount.`);
    if (amount === 0) return;
    if (!description) return void errors.push(`Line ${lineNo}: no description.`);
    const key = `${postedOn}|${amount}|${description.toLowerCase()}`;
    const occurrence = (seen.get(key) ?? 0) + 1;
    seen.set(key, occurrence);
    lines.push({
      postedOn,
      amountCents: amount,
      description,
      balanceCents: mapping.balance != null ? parseMoney(row[mapping.balance]) : null,
      occurrence,
    });
  });
  return { lines, errors };
}

/** What gets hashed to make an imported line duplicate-proof (sha256 on the server). */
export function lineHashInput(accountId: string, l: Pick<StatementLine, "postedOn" | "amountCents" | "description" | "occurrence">): string {
  return [accountId, l.postedOn, l.amountCents, l.description.toLowerCase().replace(/\s+/g, " ").trim(), l.occurrence].join("|");
}

export type TxnKind =
  | "expense"
  | "collection_purchase"
  | "external_sale"
  | "refund_issued"
  | "owner_draw"
  | "owner_contribution"
  | "income_tax_payment"
  | "sales_tax_remittance"
  | "transfer";

export const TXN_KIND_LABELS: Record<TxnKind, string> = {
  expense: "Expense",
  collection_purchase: "Collection purchase",
  external_sale: "Sale (other channel)",
  refund_issued: "Refund issued",
  owner_draw: "Owner draw",
  owner_contribution: "Owner contribution",
  income_tax_payment: "Income tax payment",
  sales_tax_remittance: "Sales tax remittance",
  transfer: "Transfer / payout",
};

/** Money-in kinds; everything else is money out (transfers either way). */
export const MONEY_IN_KINDS: TxnKind[] = ["external_sale", "owner_contribution"];

export const EXPENSE_CATEGORIES = [
  ["supplies", "Supplies"],
  ["shipping_supplies", "Shipping supplies"],
  ["postage", "Postage"],
  ["software", "Software and subscriptions"],
  ["advertising", "Advertising"],
  ["fuel", "Gas"],
  ["travel", "Travel (lodging, airfare, parking)"],
  ["equipment", "Equipment"],
  ["fees", "Bank and platform fees"],
  ["printing_materials", "3D printing materials"],
  ["event_fees", "Event and vendor fees"],
  ["professional_services", "Professional services"],
  ["other", "Other"],
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number][0];
export const EXPENSE_CATEGORY_KEYS = EXPENSE_CATEGORIES.map(([k]) => k) as ExpenseCategory[];
export const expenseCategoryLabel = (k: string | null | undefined) =>
  EXPENSE_CATEGORIES.find(([key]) => key === k)?.[1] ?? (k ? k : "—");

export const SALE_CHANNELS = [
  ["whatnot", "Whatnot"],
  ["tcgplayer", "TCGplayer"],
  ["ebay", "eBay"],
  ["facebook", "Facebook"],
  ["in_person", "In person"],
  ["liquidation", "Liquidation"],
  ["other", "Other"],
] as const;
export type SaleChannel = (typeof SALE_CHANNELS)[number][0];
export const SALE_CHANNEL_KEYS = SALE_CHANNELS.map(([k]) => k) as SaleChannel[];

export interface Suggestion {
  kind: TxnKind | "ignore";
  expenseCategory?: ExpenseCategory;
  channel?: SaleChannel;
  reason: string;
}

export interface Rule {
  pattern: string;
  kind: TxnKind | "ignore";
  expenseCategory: string | null;
  channel: string | null;
}

const BUILT_IN: { re: RegExp; out: (amount: number) => Suggestion | null }[] = [
  { re: /\b(stripe|paypal transfer|square inc|shopify payments)\b/i, out: (a) => (a > 0 ? { kind: "transfer", reason: "Processor payout (the sales are already in your orders)" } : null) },
  { re: /\bwhatnot\b/i, out: (a) => (a > 0 ? { kind: "external_sale", channel: "whatnot", reason: "Whatnot payout — or a transfer if you import Whatnot sales separately" } : { kind: "expense", expenseCategory: "fees", reason: "Whatnot charge" }) },
  { re: /\btcgplayer\b/i, out: (a) => (a > 0 ? { kind: "external_sale", channel: "tcgplayer", reason: "TCGplayer payout" } : null) },
  { re: /\bebay\b/i, out: (a) => (a > 0 ? { kind: "external_sale", channel: "ebay", reason: "eBay payout" } : { kind: "expense", expenseCategory: "fees", reason: "eBay fees" }) },
  { re: /\b(usps|pirate ?ship|easypost|shippo|stamps\.com|ups\b|fedex)/i, out: (a) => (a < 0 ? { kind: "expense", expenseCategory: "postage", reason: "Postage" } : null) },
  { re: /\b(uline|bcw|ultra ?pro|dragon ?shield|top ?loader)/i, out: (a) => (a < 0 ? { kind: "expense", expenseCategory: "shipping_supplies", reason: "Card / shipping supplies" } : null) },
  { re: /\b(adobe|github|vercel|supabase|anthropic|claude\.ai|openai|google \*?workspace|resend|canva|notion|figma)\b/i, out: (a) => (a < 0 ? { kind: "expense", expenseCategory: "software", reason: "Software subscription" } : null) },
  { re: /\b(facebk|facebook ads|meta ads|google ads|reddit ads)\b/i, out: (a) => (a < 0 ? { kind: "expense", expenseCategory: "advertising", reason: "Advertising" } : null) },
  { re: /\b(shell|exxon|mobil|chevron|casey'?s|quiktrip|qt \d|bp#?|phillips 66|conoco|valero|speedway|kwik ?trip)\b/i, out: (a) => (a < 0 ? { kind: "expense", expenseCategory: "fuel", reason: "Gas (for a business trip?)" } : null) },
  { re: /\b(bambu|polymaker|hatchbox|creality|elegoo|filament)\b/i, out: (a) => (a < 0 ? { kind: "expense", expenseCategory: "printing_materials", reason: "3D printing materials" } : null) },
  { re: /\b(irs|eftps|usataxpymt)\b/i, out: (a) => (a < 0 ? { kind: "income_tax_payment", reason: "Federal tax payment" } : null) },
  { re: /\b(dept\.? of revenue|department of revenue|sales tax)\b/i, out: (a) => (a < 0 ? { kind: "sales_tax_remittance", reason: "Sales tax payment" } : null) },
  { re: /\b(monthly service fee|overdraft|wire fee|atm fee)\b/i, out: (a) => (a < 0 ? { kind: "expense", expenseCategory: "fees", reason: "Bank fee" } : null) },
];

/** The owner's rules first (longest pattern wins), then built-in patterns. A suggestion only: the owner confirms. */
export function suggestFor(description: string, amountCents: number, rules: Rule[]): Suggestion | null {
  const d = description.toLowerCase();
  const rule = [...rules].sort((a, b) => b.pattern.length - a.pattern.length).find((r) => d.includes(r.pattern.toLowerCase()));
  if (rule) {
    return {
      kind: rule.kind,
      expenseCategory: (rule.expenseCategory ?? undefined) as ExpenseCategory | undefined,
      channel: (rule.channel ?? undefined) as SaleChannel | undefined,
      reason: `Your rule: “${rule.pattern}”`,
    };
  }
  for (const b of BUILT_IN) {
    if (b.re.test(description)) {
      const s = b.out(amountCents);
      if (s) return s;
    }
  }
  return null;
}

/** Does `kind` fit the line's direction? (money in vs out) */
export function kindFitsDirection(kind: TxnKind, amountCents: number): boolean {
  if (kind === "transfer") return true;
  return MONEY_IN_KINDS.includes(kind) ? amountCents > 0 : amountCents < 0;
}

/* ------------------------------------------------------------------ *
 * Mileage (IRS standard mileage deduction)
 * ------------------------------------------------------------------ */

export interface MileageRate {
  /** YYYY-MM-DD the rate took effect. */
  effectiveFrom: string;
  /** Cents per business mile, e.g. 72.5. */
  centsPerMile: number;
  source?: string | null;
}

export interface MileageTrip {
  id: string;
  tripOn: string;
  miles: number;
  purpose: string;
  destination: string | null;
}

/** The business rate in effect on `date` (YYYY-MM-DD): the latest one that took effect on or before it. */
export function mileageRateAt(rates: MileageRate[], date: string): number | null {
  let best: MileageRate | null = null;
  for (const r of rates) if (r.effectiveFrom <= date && (!best || r.effectiveFrom > best.effectiveFrom)) best = r;
  return best ? best.centsPerMile : null;
}

// Exact integer arithmetic: tenths of a mile × hundredths of a cent = thousandths of a cent.
const tenthsOf = (miles: number) => Math.round(miles * 10);
const hundredthsOf = (cents: number) => Math.round(cents * 100);

/** One trip's deduction in cents (miles × cents per mile, rounded to the cent). */
export function tripDeductionCents(miles: number, centsPerMile: number): number {
  return Math.round((tenthsOf(miles) * hundredthsOf(centsPerMile)) / 1000);
}

export interface MileageSummary {
  trips: number;
  miles: number;
  /** Each trip priced at the rate on its own date; rounded once, at the end. */
  deductionCents: number;
  /** Trips dated before the earliest rate on file (not priced). */
  unratedTrips: number;
  /** Miles at each rate (2026 has two). */
  byRate: { centsPerMile: number; miles: number }[];
}

export function mileageSummary(trips: Pick<MileageTrip, "tripOn" | "miles">[], rates: MileageRate[]): MileageSummary {
  let tenths = 0;
  let milliCents = 0;
  let unrated = 0;
  const byRate = new Map<number, number>();
  for (const t of trips) {
    const tripTenths = tenthsOf(t.miles);
    tenths += tripTenths;
    const rate = mileageRateAt(rates, t.tripOn);
    if (rate == null) {
      unrated += 1;
      continue;
    }
    milliCents += tripTenths * hundredthsOf(rate);
    byRate.set(rate, (byRate.get(rate) ?? 0) + tripTenths);
  }
  return {
    trips: trips.length,
    miles: tenths / 10,
    deductionCents: Math.round(milliCents / 1000),
    unratedTrips: unrated,
    byRate: [...byRate].map(([centsPerMile, t]) => ({ centsPerMile, miles: t / 10 })).sort((a, b) => a.centsPerMile - b.centsPerMile),
  };
}

/** Miles typed by a person ("12", "12.35", "1,204") → miles to a tenth, or null when it isn't a trip length. */
export function parseMiles(input: unknown): number | null {
  const n = typeof input === "number" ? input : typeof input === "string" ? Number(input.replace(/,/g, "").trim()) : NaN;
  if (!Number.isFinite(n)) return null;
  const miles = Math.round(n * 10) / 10;
  return miles > 0 && miles <= 2000 ? miles : null;
}

/** "42.5 mi" / "1,204 mi". */
export function milesLabel(miles: number): string {
  return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(miles)} mi`;
}

/** "72.5¢". */
export function centsPerMileLabel(cents: number | null): string {
  return cents == null ? "—" : `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(cents)}¢`;
}

/** Common business purposes, offered as one-tap suggestions (any text is fine). */
export const MILEAGE_PURPOSES = ["Buying a collection", "Show or event", "Post office", "Supplies run", "Bank deposit", "Meeting a customer"] as const;

/** A spreadsheet cell: quoted, and never read as a formula. */
function csvCell(value: string | number): string {
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** The mileage log as CSV for a tax preparer: one row per trip, oldest first, with the rate and deduction, then a total. */
export function mileageCsv(trips: MileageTrip[], rates: MileageRate[]): string {
  const rows: (string | number)[][] = [["Date", "Miles", "Business purpose", "Destination", "Rate (cents per mile)", "Deduction ($)"]];
  const sorted = [...trips].sort((a, b) => (a.tripOn < b.tripOn ? -1 : a.tripOn > b.tripOn ? 1 : 0));
  for (const t of sorted) {
    const rate = mileageRateAt(rates, t.tripOn);
    rows.push([t.tripOn, t.miles, t.purpose, t.destination ?? "", rate ?? "", rate == null ? "" : (tripDeductionCents(t.miles, rate) / 100).toFixed(2)]);
  }
  const total = mileageSummary(trips, rates);
  rows.push(["Total", total.miles, "", "", "", (total.deductionCents / 100).toFixed(2)]);
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/* ------------------------------------------------------------------ *
 * Timer (client side)
 * ------------------------------------------------------------------ */

export type TimerStateName = "idle" | "running" | "paused";

export interface TimerEntry {
  id: string;
  startedAt: string;
  categoryKey: string;
  collectionId: string | null;
  projectId: string | null;
  note: string | null;
  /** auto = the packing timer (started by Start packing on an order). */
  source: "timer" | "auto" | "manual" | "suggested";
  rateCents: number;
  /** Orders still being packed in this packing session. */
  packingOrders?: number;
}

export interface TimerView {
  state: TimerStateName;
  entry: TimerEntry | null;
  pausedContext: { category_key: string; collection_id: string | null; project_id: string | null; note: string | null } | null;
  pausedAt: string | null;
  lastActivityAt: string | null;
  /** Last activity on Orders (keeps a packing timer going). */
  packingActivityAt?: string | null;
  notice: "stale_timer" | "long_session" | "packing_idle" | null;
  serverNow: string;
  pendingCount: number;
  todaySeconds: number;
  todayTargetCents: number;
}

export type TimerAction = "state" | "start" | "switch" | "retag" | "pause" | "resume" | "stop" | "keep" | "heartbeat";

/** Seconds the running entry has covered at `now`, using the server's clock offset. */
export function runningSeconds(view: TimerView, now: number, clockOffsetMs: number): number {
  if (view.state !== "running" || !view.entry) return 0;
  return Math.max(0, (now + clockOffsetMs - new Date(view.entry.startedAt).getTime()) / 1000);
}

/** Built-in one-tap shortcuts for work done away from the dashboard. */
export const QUICK_TIMERS: { categoryKey: string; label: string }[] = [
  { categoryKey: "inventory_processing", label: "Sorting cards" },
  { categoryKey: "ai_development", label: "AI / Claude" },
  { categoryKey: "website_development", label: "Website / GitHub" },
  { categoryKey: "business_travel", label: "Driving" },
  { categoryKey: "whatnot_streaming", label: "Whatnot stream" },
  { categoryKey: "printing_3d", label: "3D printing" },
  { categoryKey: "order_fulfillment", label: "Packing orders" },
  { categoryKey: "research_development", label: "Research" },
];
