import crypto from "node:crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { requireStaff, type StaffContext } from "../_lib/adminAuth.js";
import { getSupabaseAdmin } from "../_lib/supabaseAdmin.js";
import { logAdminAction } from "../_lib/auditLog.js";
import { HttpError, methodNotAllowed, readJsonBody, sendJson } from "../_lib/http.js";
import {
  DbError,
  bizDb,
  expensesView,
  loadSettings,
  lookups,
  mileageView,
  moneyView,
  overviewView,
  paydayView,
  projectsView,
  rows,
  rpc,
  settingsView,
  timeView,
  timerOp,
  type Db,
} from "../_lib/businessData.js";
import { runBusinessJob } from "../_lib/businessSync.js";
import {
  EXPENSE_CATEGORY_KEYS,
  SALE_CHANNEL_KEYS,
  addDays,
  chicagoMidnight,
  kindFitsDirection,
  lineHashInput,
  localDate,
  nextOccurrence,
  parseMiles,
  payPeriodOf,
  settingsToRow,
  suggestFor,
  validateSettings,
  type Rule,
  type TxnKind,
} from "../../src/admin/utils/business.js";

// /api/admin/business — the admin Business pages and the timer. OWNER ONLY
// (app role "admin"): other staff get 403, like Market Intelligence.
//
//   GET  ?view=timer | lookups | overview | payday | expenses | money | projects | settings
//        ?view=time&start=<iso>&end=<iso>
//        ?view=mileage[&year=YYYY]
//   POST { action, ... }   (see ACTIONS below)
//
// Everything is read and written with the service-role key through the
// biz_* tables and functions; nothing is reachable by customers. Money is
// never moved: an owner draw is recorded only once the owner confirms the
// transfer happened. Every change to time or money records is audited
// (admin_audit_log), except the timer's own start/stop/heartbeat actions.

export const config = { maxDuration: 60 };

const VIEWS = ["timer", "lookups", "overview", "time", "payday", "expenses", "mileage", "money", "projects", "settings"] as const;
type View = (typeof VIEWS)[number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TXN_KINDS: TxnKind[] = [
  "expense",
  "collection_purchase",
  "external_sale",
  "refund_issued",
  "owner_draw",
  "owner_contribution",
  "income_tax_payment",
  "sales_tax_remittance",
  "transfer",
];
const MAX_CENTS = 100_000_000;

/* ------------------------------------------------------------------ *
 * Validation helpers
 * ------------------------------------------------------------------ */

function uuidOrNull(v: unknown, what: string): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !UUID_RE.test(v)) throw new HttpError(400, `Invalid ${what}.`);
  return v;
}
function uuid(v: unknown, what: string): string {
  const id = uuidOrNull(v, what);
  if (!id) throw new HttpError(400, `Missing ${what}.`);
  return id;
}
function cents(v: unknown, what: string, opts: { min?: number; max?: number; optional?: boolean } = {}): number {
  if ((v === null || v === undefined || v === "") && opts.optional) return 0;
  const min = opts.min ?? 0;
  const max = opts.max ?? MAX_CENTS;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new HttpError(400, `Enter a valid ${what}.`);
  return v;
}
function centsOrNull(v: unknown, what: string): number | null {
  if (v === null || v === undefined || v === "") return null;
  return cents(v, what);
}
function text(v: unknown, max: number, what: string, required = false): string | null {
  if (v === null || v === undefined) {
    if (required) throw new HttpError(400, `Enter ${what}.`);
    return null;
  }
  if (typeof v !== "string") throw new HttpError(400, `Invalid ${what}.`);
  const t = v.trim();
  if (!t) {
    if (required) throw new HttpError(400, `Enter ${what}.`);
    return null;
  }
  if (t.length > max) throw new HttpError(400, `Keep ${what} under ${max} characters.`);
  return t;
}
function date(v: unknown, what: string): string {
  if (typeof v !== "string" || !DATE_RE.test(v) || Number.isNaN(Date.parse(`${v}T12:00:00Z`))) throw new HttpError(400, `Choose ${what}.`);
  return v;
}
function instant(v: unknown, what: string): string {
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) throw new HttpError(400, `Invalid ${what}.`);
  return new Date(v).toISOString();
}
function oneOf<T extends string>(v: unknown, list: readonly T[], what: string): T {
  if (typeof v !== "string" || !(list as readonly string[]).includes(v)) throw new HttpError(400, `Choose ${what}.`);
  return v as T;
}
function bool(v: unknown, what: string): boolean {
  if (typeof v !== "boolean") throw new HttpError(400, `Invalid ${what}.`);
  return v;
}
function ids(v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > 200) throw new HttpError(400, "Choose at least one entry.");
  return v.map((x) => uuid(x, "entry"));
}

async function must<T>(q: PromiseLike<{ data: T; error: { message: string; code?: string } | null }>, what: string): Promise<T> {
  const { data, error } = await q;
  if (error) {
    if (error.code === "23P01") throw new HttpError(409, "That overlaps time already logged. Adjust the times or edit the other entry.");
    if (error.code === "23505") throw new HttpError(409, `That ${what} already exists.`);
    if (error.code === "23514" || error.code === "23502") throw new HttpError(400, `That ${what} isn't valid.`);
    if (error.code === "23503") throw new HttpError(400, `That ${what} refers to something that doesn't exist.`);
    throw new Error(`${what}: ${error.message}`);
  }
  return data;
}

function audit(staff: StaffContext, action: string, resourceType: string, resourceId: string, before?: unknown, after?: unknown) {
  return logAdminAction(getSupabaseAdmin(), staff, {
    action: `business.${action}`,
    resourceType,
    resourceId,
    before: (before ?? null) as Record<string, unknown> | null,
    after: (after ?? null) as Record<string, unknown> | null,
  });
}

/* ------------------------------------------------------------------ *
 * Views
 * ------------------------------------------------------------------ */

async function readView(db: Db, staff: StaffContext, view: View, q: Record<string, string | undefined>): Promise<object> {
  switch (view) {
    case "timer":
      return { timer: await timerOp(db, staff.userId, "state"), settings: (await loadSettings(db)).settings };
    case "lookups":
      return lookups(db);
    case "overview":
      return overviewView(db, staff.userId);
    case "payday":
      return paydayView(db);
    case "expenses":
      return expensesView(db);
    case "mileage":
      return mileageView(db, viewYear(q.year));
    case "money":
      return moneyView(db);
    case "projects":
      return projectsView(db);
    case "settings":
      return settingsView(db);
    case "time": {
      const { settings } = await loadSettings(db);
      const current = payPeriodOf(new Date(), settings.paydayWeekday);
      const start = q.start ? instant(q.start, "start") : current.start;
      const end = q.end ? instant(q.end, "end") : current.end;
      if (new Date(end).getTime() <= new Date(start).getTime() || new Date(end).getTime() - new Date(start).getTime() > 400 * 86400000) {
        throw new HttpError(400, "Choose a date range of up to 400 days.");
      }
      return timeView(db, staff.userId, { start, end });
    }
  }
}

/* ------------------------------------------------------------------ *
 * Actions
 * ------------------------------------------------------------------ */

const TIMER_OPS = ["start", "switch", "retag", "pause", "resume", "stop", "keep", "heartbeat", "state"] as const;

function timerArgs(raw: unknown): Record<string, unknown> {
  const a = (raw ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (a.categoryKey !== undefined) {
    if (typeof a.categoryKey !== "string" || !/^[a-z0-9_]{2,40}$/.test(a.categoryKey)) throw new HttpError(400, "Choose a work category.");
    out.categoryKey = a.categoryKey;
  }
  if (a.collectionId !== undefined) out.collectionId = uuidOrNull(a.collectionId, "collection");
  if (a.projectId !== undefined) out.projectId = uuidOrNull(a.projectId, "project");
  if (a.note !== undefined) out.note = text(a.note, 500, "the note");
  if (a.opId !== undefined) out.opId = uuid(a.opId, "action id");
  for (const k of ["at", "firstAt", "lastAt"]) if (a[k] !== undefined && a[k] !== null) out[k] = instant(a[k], k);
  if (a.actions !== undefined) {
    if (typeof a.actions !== "number" || !Number.isInteger(a.actions) || a.actions < 0 || a.actions > 100000) throw new HttpError(400, "Invalid activity count.");
    out.actions = a.actions;
  }
  if (a.page !== undefined) {
    if (typeof a.page !== "string" || !/^[a-z0-9-]{1,40}$/.test(a.page)) throw new HttpError(400, "Invalid page.");
    out.page = a.page;
  }
  return out;
}

interface TxnInput {
  occurred_on: string;
  kind: TxnKind;
  amount_cents: number;
  tax_cents: number;
  fee_cents: number;
  shipping_cost_cents: number;
  cogs_cents: number | null;
  cogs_estimated: boolean;
  expense_category: string | null;
  channel: string | null;
  draw_kind: string | null;
  account_id: string | null;
  collection_id: string | null;
  project_id: string | null;
  counterparty: string | null;
  description: string | null;
  status: string;
}

function txnInput(b: Record<string, unknown>): TxnInput {
  const kind = oneOf(b.kind, TXN_KINDS, "what kind of money this is");
  const sale = kind === "external_sale";
  const t: TxnInput = {
    occurred_on: date(b.occurredOn, "the date"),
    kind,
    amount_cents: cents(b.amountCents, "amount", { min: 1 }),
    tax_cents: sale ? cents(b.taxCents, "sales tax", { optional: true }) : 0,
    fee_cents: sale ? cents(b.feeCents, "fees", { optional: true }) : 0,
    shipping_cost_cents: sale ? cents(b.shippingCostCents, "shipping cost", { optional: true }) : 0,
    cogs_cents: sale ? centsOrNull(b.cogsCents, "cost of the cards") : null,
    cogs_estimated: false,
    expense_category: kind === "expense" ? oneOf(b.expenseCategory, EXPENSE_CATEGORY_KEYS, "an expense category") : null,
    channel: sale ? oneOf(b.channel ?? "other", SALE_CHANNEL_KEYS, "a sales channel") : null,
    draw_kind: kind === "owner_draw" ? oneOf(b.drawKind ?? "hourly", ["hourly", "discretionary"] as const, "the kind of draw") : null,
    account_id: uuidOrNull(b.accountId, "account"),
    collection_id: uuidOrNull(b.collectionId, "collection"),
    project_id: uuidOrNull(b.projectId, "project"),
    counterparty: text(b.counterparty, 120, "the counterparty"),
    description: text(b.description, 500, "the description"),
    status: oneOf(b.status ?? "manual", ["verified", "pending", "estimated", "manual"] as const, "a status"),
  };
  if (t.occurred_on > addDays(localDate(), 1)) throw new HttpError(400, "The date can't be in the future.");
  return t;
}

/** An external sale without a known card cost gets one estimated at today's cost-to-retail ratio, if there is one. */
async function estimateCogs(db: Db, t: TxnInput): Promise<void> {
  if (t.kind !== "external_sale" || t.cogs_cents != null) return;
  const ratio = await rpc<number | null>(db, "biz_current_cost_ratio_bps", {});
  if (ratio != null) {
    t.cogs_cents = Math.round((t.amount_cents * ratio) / 10000);
    t.cogs_estimated = true;
  }
}

function sha256(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

async function handleAction(db: Db, staff: StaffContext, b: Record<string, unknown>): Promise<object> {
  const action = typeof b.action === "string" ? b.action : "";
  const me = staff.userId;

  switch (action) {
    /* ------------------------------ timer ------------------------------ */
    case "timer": {
      const op = oneOf(b.op, TIMER_OPS, "a timer action");
      return { timer: await timerOp(db, me, op, timerArgs(b.args)) };
    }

    /* ------------------------------ time entries ------------------------------ */
    case "entry.create": {
      const startedAt = instant(b.startedAt, "start time");
      const endedAt = instant(b.endedAt, "end time");
      const len = new Date(endedAt).getTime() - new Date(startedAt).getTime();
      if (len <= 0) throw new HttpError(400, "The end must be after the start.");
      if (len > 24 * 3600000) throw new HttpError(400, "One entry can be at most 24 hours. Split longer work into days.");
      if (new Date(endedAt).getTime() > Date.now() + 60000) throw new HttpError(400, "Time can't be logged in the future.");
      const row = await must(
        db
          .from("biz_time_entries")
          .insert({
            user_id: me,
            started_at: startedAt,
            ended_at: endedAt,
            category_key: oneOfCategory(b.categoryKey),
            collection_id: uuidOrNull(b.collectionId, "collection"),
            project_id: uuidOrNull(b.projectId, "project"),
            note: text(b.note, 500, "the note"),
            source: "manual",
            status: "confirmed",
            created_by: me,
          })
          .select("*")
          .single(),
        "time entry",
      );
      await audit(staff, "time_entry_created", "biz_time_entries", (row as { id: string }).id, null, row);
      return { entry: row };
    }

    case "entry.update": {
      const id = uuid(b.id, "entry");
      const before = await must(db.from("biz_time_entries").select("*").eq("id", id).eq("user_id", me).maybeSingle(), "time entry");
      if (!before) throw new HttpError(404, "That entry no longer exists.");
      const prev = before as Record<string, unknown> & { ended_at: string | null; started_at: string; category_key: string };
      const patch: Record<string, unknown> = {};
      if (b.categoryKey !== undefined) patch.category_key = oneOfCategory(b.categoryKey);
      if (b.collectionId !== undefined) patch.collection_id = uuidOrNull(b.collectionId, "collection");
      if (b.projectId !== undefined) patch.project_id = uuidOrNull(b.projectId, "project");
      if (b.note !== undefined) patch.note = text(b.note, 500, "the note");
      if (b.startedAt !== undefined || b.endedAt !== undefined) {
        if (prev.ended_at == null) throw new HttpError(400, "Stop the timer before changing its times.");
        const s = b.startedAt !== undefined ? instant(b.startedAt, "start time") : prev.started_at;
        const e = b.endedAt !== undefined ? instant(b.endedAt, "end time") : prev.ended_at;
        const len = new Date(e).getTime() - new Date(s).getTime();
        if (len <= 0) throw new HttpError(400, "The end must be after the start.");
        if (len > 24 * 3600000) throw new HttpError(400, "One entry can be at most 24 hours.");
        if (new Date(e).getTime() > Date.now() + 60000) throw new HttpError(400, "Time can't be logged in the future.");
        patch.started_at = s;
        patch.ended_at = e;
      }
      if (Object.keys(patch).length === 0) throw new HttpError(400, "Nothing to change.");
      // Moving an entry to another job re-prices it at that job's rate (database trigger).
      const after = await must(db.from("biz_time_entries").update(patch).eq("id", id).eq("user_id", me).select("*").single(), "time entry");
      await audit(staff, "time_entry_edited", "biz_time_entries", id, before, after);
      return { entry: after };
    }

    case "entry.confirm": {
      const list = ids(b.ids);
      const result = await rpc<{ confirmed: string[]; conflicts: string[] }>(db, "biz_confirm_entries", { p_user: me, p_ids: list });
      if (result.confirmed.length) await audit(staff, "time_entries_confirmed", "biz_time_entries", result.confirmed.join(",").slice(0, 200), null, result);
      return result;
    }

    case "entry.reject": {
      const list = ids(b.ids);
      const before = await rows<Record<string, unknown>>(db.from("biz_time_entries").select("*").in("id", list).eq("user_id", me).not("ended_at", "is", null));
      await must(
        db.from("biz_time_entries").update({ status: "rejected", pending_reason: null }).in("id", before.map((r) => r.id as string)).eq("user_id", me),
        "time entry",
      );
      await audit(staff, "time_entries_rejected", "biz_time_entries", list.join(",").slice(0, 200), { entries: before }, null);
      return { rejected: before.length };
    }

    /* ------------------------------ settings ------------------------------ */
    case "settings.save": {
      const parsed = validateSettings(b.settings);
      if (!parsed.ok) throw new HttpError(400, parsed.error);
      const { settings: before } = await loadSettings(db);
      await must(db.from("biz_settings").update({ ...settingsToRow(parsed.settings), updated_by: me }).eq("id", true), "settings");
      await audit(staff, "settings_changed", "biz_settings", "store", { ...before }, { ...parsed.settings });
      return settingsView(db);
    }

    case "category.save": {
      const label = text(b.label, 60, "a name", true)!;
      const bucket = oneOf(b.bucket, ["revenue", "development", "admin"] as const, "a group");
      const active = b.active === undefined ? true : bool(b.active, "active");
      // A job's own hourly rate; empty = the default rate. Applies to time logged from now on.
      const rate_cents = b.rateCents === null || b.rateCents === undefined || b.rateCents === "" ? null : cents(b.rateCents, "hourly rate", { max: 100000 });
      let key = typeof b.key === "string" && b.key ? b.key : "";
      if (key) {
        if (!/^[a-z0-9_]{2,40}$/.test(key)) throw new HttpError(400, "Invalid category.");
        const before = await must(db.from("biz_categories").select("*").eq("key", key).maybeSingle(), "category");
        if (!before) throw new HttpError(404, "That category no longer exists.");
        await must(db.from("biz_categories").update({ label, bucket, active, rate_cents }).eq("key", key), "category");
        await audit(staff, "category_changed", "biz_categories", key, before, { label, bucket, active, rate_cents });
      } else {
        key = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 36) || "custom";
        if (key.length < 2) key = `${key}_c`;
        await must(db.from("biz_categories").insert({ key, label, bucket, tracking: "offline", active, rate_cents, sort: 200 }), "category");
        await audit(staff, "category_created", "biz_categories", key, null, { label, bucket, rate_cents });
      }
      return settingsView(db);
    }

    /* ------------------------------ projects ------------------------------ */
    case "project.save": {
      const id = uuidOrNull(b.id, "project");
      const status = oneOf(b.status ?? "active", ["active", "paused", "completed", "archived"] as const, "a status");
      const row = {
        name: text(b.name, 120, "a project name", true),
        kind: oneOf(b.kind ?? "other", ["website", "ai_development", "automation", "seo", "whatnot", "printing_3d", "product", "marketing", "other"] as const, "a project type"),
        status,
        category_key: b.categoryKey ? oneOfCategory(b.categoryKey) : null,
        description: text(b.description, 2000, "the description"),
        success_measure: text(b.successMeasure, 500, "how success is measured"),
        planned_hours: b.plannedHours == null || b.plannedHours === "" ? null : numberIn(b.plannedHours, 0, 10000, "planned hours"),
        planned_budget_cents: centsOrNull(b.plannedBudgetCents, "budget"),
        estimated_monthly_benefit_cents: centsOrNull(b.estimatedMonthlyBenefitCents, "estimated monthly benefit"),
        completed_at: status === "completed" ? new Date().toISOString() : null,
      };
      if (id) {
        const before = await must(db.from("biz_projects").select("*").eq("id", id).maybeSingle(), "project");
        if (!before) throw new HttpError(404, "That project no longer exists.");
        const prevCompleted = (before as { completed_at: string | null }).completed_at;
        await must(db.from("biz_projects").update({ ...row, completed_at: status === "completed" ? (prevCompleted ?? row.completed_at) : null }).eq("id", id), "project");
        await audit(staff, "project_changed", "biz_projects", id, before, row);
      } else {
        const created = await must(db.from("biz_projects").insert({ ...row, created_by: me }).select("id").single(), "project");
        await audit(staff, "project_created", "biz_projects", (created as { id: string }).id, null, row);
      }
      return projectsView(db);
    }

    case "benefit.add": {
      const kind = oneOf(b.kind, ["revenue", "cost_saved", "time_saved"] as const, "a kind of benefit");
      const row = {
        project_id: uuid(b.projectId, "project"),
        kind,
        amount_cents: kind === "time_saved" ? null : cents(b.amountCents, "amount", { min: 1 }),
        minutes_saved: kind === "time_saved" ? numberIn(b.minutesSaved, 1, 1000000, "minutes saved", true) : null,
        verified: bool(b.verified ?? false, "verified"),
        evidence: text(b.evidence, 1000, "the evidence (how you know)", true),
        occurred_on: date(b.occurredOn, "the date"),
        created_by: me,
      };
      const created = await must(db.from("biz_project_benefits").insert(row).select("id").single(), "benefit");
      await audit(staff, "project_benefit_added", "biz_project_benefits", (created as { id: string }).id, null, row);
      return projectsView(db);
    }

    case "benefit.verify": {
      const id = uuid(b.id, "benefit");
      const verified = bool(b.verified, "verified");
      await must(db.from("biz_project_benefits").update({ verified }).eq("id", id), "benefit");
      await audit(staff, verified ? "project_benefit_verified" : "project_benefit_unverified", "biz_project_benefits", id);
      return projectsView(db);
    }

    /* ------------------------------ accounts and balances ------------------------------ */
    case "account.save": {
      const id = uuidOrNull(b.id, "account");
      const kind = oneOf(b.kind, ["bank", "processor", "marketplace", "cash", "reserve", "other"] as const, "an account type");
      const row = {
        name: text(b.name, 80, "an account name", true),
        kind,
        provider: b.provider ? oneOf(b.provider, ["stripe", "paypal", "whatnot", "tcgplayer", "ebay", "manual"] as const, "a provider") : null,
        counts_as_cash: kind === "reserve" ? false : bool(b.countsAsCash ?? true, "counts as cash"),
        active: bool(b.active ?? true, "active"),
      };
      if (id) {
        const before = await must(db.from("biz_accounts").select("*").eq("id", id).maybeSingle(), "account");
        if (!before) throw new HttpError(404, "That account no longer exists.");
        await must(db.from("biz_accounts").update(row).eq("id", id), "account");
        await audit(staff, "account_changed", "biz_accounts", id, before, row);
      } else {
        const created = await must(db.from("biz_accounts").insert(row).select("id").single(), "account");
        await audit(staff, "account_created", "biz_accounts", (created as { id: string }).id, null, row);
      }
      return moneyView(db);
    }

    case "balance.add": {
      const accountId = uuid(b.accountId, "account");
      const asOf = b.asOf ? instant(b.asOf, "date") : new Date().toISOString();
      if (new Date(asOf).getTime() > Date.now() + 60000) throw new HttpError(400, "A balance can't be dated in the future.");
      const row = {
        account_id: accountId,
        as_of: asOf,
        available_cents: cents(b.availableCents, "balance", { min: -MAX_CENTS }),
        pending_cents: cents(b.pendingCents, "pending amount", { optional: true }),
        source: "manual",
        note: text(b.note, 300, "the note"),
        created_by: me,
      };
      await must(db.from("biz_balance_snapshots").insert(row), "balance");
      await audit(staff, "balance_recorded", "biz_accounts", accountId, null, row);
      return moneyView(db);
    }

    /* ------------------------------ transactions ------------------------------ */
    // Saved from Money (answers with the Money view) or Expenses (view: "expenses").
    case "txn.save": {
      const id = uuidOrNull(b.id, "transaction");
      const t = txnInput(b);
      await estimateCogs(db, t);
      if (id) {
        const before = await must(db.from("biz_transactions").select("*").eq("id", id).is("voided_at", null).maybeSingle(), "transaction");
        if (!before) throw new HttpError(404, "That transaction no longer exists.");
        const after = await must(db.from("biz_transactions").update({ ...t, needs_review: false, review_reason: null }).eq("id", id).select("*").single(), "transaction");
        await audit(staff, "transaction_edited", "biz_transactions", id, before, after);
      } else {
        const created = await must(db.from("biz_transactions").insert({ ...t, source: "manual", created_by: me }).select("*").single(), "transaction");
        await audit(staff, "transaction_created", "biz_transactions", (created as { id: string }).id, null, created);
      }
      return b.view === "expenses" ? expensesView(db) : moneyView(db);
    }

    case "txn.void": {
      const id = uuid(b.id, "transaction");
      const reason = text(b.reason, 300, "why it's being voided", true);
      const before = await must(db.from("biz_transactions").select("*").eq("id", id).is("voided_at", null).maybeSingle(), "transaction");
      if (!before) throw new HttpError(404, "That transaction no longer exists.");
      await must(db.from("biz_transactions").update({ voided_at: new Date().toISOString(), void_reason: reason }).eq("id", id), "transaction");
      const prev = before as { payday_id: string | null; kind: string };
      if (prev.payday_id && prev.kind === "owner_draw") {
        const remaining = await rows(db.from("biz_transactions").select("id").eq("payday_id", prev.payday_id).is("voided_at", null));
        if (remaining.length === 0) await must(db.from("biz_paydays").update({ status: "approved", paid_at: null }).eq("id", prev.payday_id), "payday");
      }
      await audit(staff, "transaction_voided", "biz_transactions", id, before, { void_reason: reason });
      return b.view === "expenses" ? expensesView(db) : moneyView(db);
    }

    /* ------------------------------ mileage ------------------------------ */
    // Each answers with the mileage log for the year being shown (year), else the trip's year.
    case "trip.save": {
      const id = uuidOrNull(b.id, "trip");
      const tripOn = date(b.tripOn, "the date of the trip");
      if (tripOn > localDate()) throw new HttpError(400, "A trip can't be in the future.");
      if (tripOn < "2000-01-01") throw new HttpError(400, "Choose the date of the trip.");
      const miles = parseMiles(b.miles);
      if (miles == null) throw new HttpError(400, "Enter the miles driven (more than 0, up to 2,000).");
      const row = {
        trip_on: tripOn,
        miles,
        purpose: text(b.purpose, 300, "the business purpose", true),
        destination: text(b.destination, 200, "where you went"),
      };
      if (id) {
        const before = await must(db.from("biz_mileage_trips").select("*").eq("id", id).is("voided_at", null).maybeSingle(), "trip");
        if (!before) throw new HttpError(404, "That trip no longer exists.");
        await must(db.from("biz_mileage_trips").update(row).eq("id", id), "trip");
        await audit(staff, "mileage_trip_edited", "biz_mileage_trips", id, before, row);
      } else {
        const created = (await must(db.from("biz_mileage_trips").insert({ ...row, created_by: me }).select("id").single(), "trip")) as { id: string };
        await audit(staff, "mileage_trip_added", "biz_mileage_trips", created.id, null, row);
      }
      return mileageView(db, viewYear(b.year) ?? Number(tripOn.slice(0, 4)));
    }

    case "trip.void": {
      const id = uuid(b.id, "trip");
      const reason = text(b.reason, 300, "why it's being removed", true);
      const before = await must(db.from("biz_mileage_trips").select("*").eq("id", id).is("voided_at", null).maybeSingle(), "trip");
      if (!before) throw new HttpError(404, "That trip no longer exists.");
      await must(db.from("biz_mileage_trips").update({ voided_at: new Date().toISOString(), void_reason: reason }).eq("id", id), "trip");
      await audit(staff, "mileage_trip_removed", "biz_mileage_trips", id, before, { void_reason: reason });
      return mileageView(db, viewYear(b.year));
    }

    case "mileageRate.save": {
      // The IRS publishes the business rate each December, occasionally changing it mid-year.
      const effectiveFrom = date(b.effectiveFrom, "the date the rate takes effect");
      const rate = typeof b.centsPerMile === "string" ? Number(b.centsPerMile) : b.centsPerMile;
      // Up to two decimals (72.55¢); compared with a tolerance so 72.55 × 100 isn't refused for floating point.
      if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0 || rate > 300 || Math.abs(Math.round(rate * 100) - rate * 100) > 1e-6) {
        throw new HttpError(400, "Enter the rate in cents per mile, like 72.5.");
      }
      const row = { effective_from: effectiveFrom, cents_per_mile: Math.round(rate * 100) / 100, source: text(b.source, 200, "the source"), created_by: me };
      await must(db.from("biz_mileage_rates").upsert(row, { onConflict: "effective_from" }), "mileage rate");
      await audit(staff, "mileage_rate_saved", "biz_mileage_rates", effectiveFrom, null, row);
      return mileageView(db, viewYear(b.year));
    }

    case "mileageRate.delete": {
      const effectiveFrom = date(b.effectiveFrom, "the rate");
      const all = await rows<{ effective_from: string }>(db.from("biz_mileage_rates").select("effective_from"));
      if (!all.some((r) => r.effective_from === effectiveFrom)) throw new HttpError(404, "That rate no longer exists.");
      if (all.length <= 1) throw new HttpError(400, "Keep at least one mileage rate.");
      await must(db.from("biz_mileage_rates").delete().eq("effective_from", effectiveFrom), "mileage rate");
      await audit(staff, "mileage_rate_deleted", "biz_mileage_rates", effectiveFrom);
      return mileageView(db, viewYear(b.year));
    }

    /* ------------------------------ imports ------------------------------ */
    case "import.statement": {
      const accountId = uuid(b.accountId, "account");
      const source = oneOf(b.source ?? "bank_csv", ["bank_csv", "paypal_csv", "other_csv"] as const, "a statement type");
      if (!Array.isArray(b.lines) || b.lines.length === 0) throw new HttpError(400, "No statement lines to import.");
      if (b.lines.length > 3000) throw new HttpError(400, "Import at most 3,000 lines at a time.");
      const lines = b.lines.map((raw, i) => {
        const l = (raw ?? {}) as Record<string, unknown>;
        const postedOn = date(l.postedOn, `a date on line ${i + 1}`);
        const amount = cents(l.amountCents, `amount on line ${i + 1}`, { min: -MAX_CENTS });
        if (amount === 0) throw new HttpError(400, `Line ${i + 1} has no amount.`);
        const description = text(l.description, 500, `the description on line ${i + 1}`, true)!;
        const occurrence = numberIn(l.occurrence ?? 1, 1, 10000, "occurrence", true);
        return { postedOn, amountCents: amount, description, occurrence, balanceCents: l.balanceCents == null ? null : cents(l.balanceCents, "balance", { min: -MAX_CENTS }) };
      });
      const rules = await rows<{ pattern: string; kind: string; expense_category: string | null; channel: string | null }>(db.from("biz_rules").select("pattern, kind, expense_category, channel"));
      const ruleList: Rule[] = rules.map((r) => ({ pattern: r.pattern, kind: r.kind as Rule["kind"], expenseCategory: r.expense_category, channel: r.channel }));
      const dates = lines.map((l) => l.postedOn).sort();
      const batch = await must(
        db
          .from("biz_import_batches")
          .insert({ account_id: accountId, source, filename: text(b.filename, 200, "file name"), rows_received: lines.length, first_posted_on: dates[0], last_posted_on: dates[dates.length - 1], created_by: me })
          .select("id")
          .single(),
        "import",
      );
      const batchId = (batch as { id: string }).id;
      const payload = lines.map((l) => {
        const s = suggestFor(l.description, l.amountCents, ruleList);
        return {
          batch_id: batchId,
          account_id: accountId,
          line_hash: sha256(lineHashInput(accountId, l)),
          posted_on: l.postedOn,
          amount_cents: l.amountCents,
          description: l.description,
          raw: { balanceCents: l.balanceCents },
          status: "unreviewed",
          suggested_kind: s?.kind ?? null,
          suggested_category: s?.expenseCategory ?? s?.channel ?? null,
          suggestion_reason: s?.reason?.slice(0, 200) ?? null,
        };
      });
      let imported = 0;
      for (let i = 0; i < payload.length; i += 500) {
        const inserted = await must(
          db.from("biz_import_lines").upsert(payload.slice(i, i + 500), { onConflict: "line_hash", ignoreDuplicates: true }).select("id"),
          "statement line",
        );
        imported += (inserted as unknown[]).length;
      }
      await must(db.from("biz_import_batches").update({ rows_imported: imported, rows_duplicate: lines.length - imported }).eq("id", batchId), "import");
      // The statement's own running balance, at the end of its last day, becomes the account balance.
      const ascending = lines[0].postedOn <= lines[lines.length - 1].postedOn;
      const lastDate = dates[dates.length - 1];
      const sameDay = lines.filter((l) => l.postedOn === lastDate && l.balanceCents != null);
      const closing = ascending ? sameDay[sameDay.length - 1] : sameDay[0];
      if (closing && closing.balanceCents != null) {
        const asOf = new Date(Math.min(chicagoMidnight(addDays(lastDate, 1)).getTime() - 60000, Date.now())).toISOString();
        await db
          .from("biz_balance_snapshots")
          .upsert({ account_id: accountId, as_of: asOf, available_cents: closing.balanceCents, source: "csv", note: "From statement import", created_by: me }, { onConflict: "account_id,as_of" });
      }
      await audit(staff, "statement_imported", "biz_import_batches", batchId, null, { accountId, source, received: lines.length, imported });
      return { imported, duplicates: lines.length - imported, batchId, money: await moneyView(db) };
    }

    case "import.sales": {
      const channel = oneOf(b.channel, SALE_CHANNEL_KEYS, "the sales channel");
      if (!Array.isArray(b.rows) || b.rows.length === 0) throw new HttpError(400, "No sales to import.");
      if (b.rows.length > 3000) throw new HttpError(400, "Import at most 3,000 sales at a time.");
      const accountId = uuidOrNull(b.accountId, "account");
      const ratio = await rpc<number | null>(db, "biz_current_cost_ratio_bps", {});
      const sales = b.rows.map((raw, i) => {
        const r = (raw ?? {}) as Record<string, unknown>;
        const occurredOn = date(r.date, `a date on row ${i + 1}`);
        const gross = cents(r.grossCents, `the sale amount on row ${i + 1}`, { min: 1 });
        const ref = text(r.ref, 150, `the order number on row ${i + 1}`);
        const description = text(r.description, 500, "description");
        const fee = cents(r.feeCents, "fees", { optional: true });
        const ship = cents(r.shippingCostCents, "shipping", { optional: true });
        const tax = cents(r.taxCents, "tax", { optional: true });
        return {
          occurred_on: occurredOn,
          kind: "external_sale",
          amount_cents: gross,
          tax_cents: tax,
          fee_cents: fee,
          shipping_cost_cents: ship,
          cogs_cents: ratio != null ? Math.round((gross * ratio) / 10000) : null,
          cogs_estimated: ratio != null,
          channel,
          account_id: accountId,
          description,
          status: "verified",
          source: "csv",
          external_ref: `${channel}:${ref ?? sha256([occurredOn, gross, fee, ship, tax, description ?? "", i].join("|")).slice(0, 32)}`,
          created_by: me,
        };
      });
      const batch = await must(
        db
          .from("biz_import_batches")
          .insert({ account_id: accountId, source: channel === "whatnot" ? "whatnot_csv" : "other_csv", filename: text(b.filename, 200, "file name"), rows_received: sales.length, created_by: me })
          .select("id")
          .single(),
        "import",
      );
      let imported = 0;
      for (let i = 0; i < sales.length; i += 500) {
        const inserted = await must(
          db.from("biz_transactions").upsert(sales.slice(i, i + 500), { onConflict: "source,external_ref", ignoreDuplicates: true }).select("id"),
          "sale",
        );
        imported += (inserted as unknown[]).length;
      }
      const dates = sales.map((s) => s.occurred_on).sort();
      await must(
        db.from("biz_import_batches").update({ rows_imported: imported, rows_duplicate: sales.length - imported, first_posted_on: dates[0], last_posted_on: dates[dates.length - 1] }).eq("id", (batch as { id: string }).id),
        "import",
      );
      await audit(staff, "sales_imported", "biz_import_batches", (batch as { id: string }).id, null, { channel, received: sales.length, imported });
      return { imported, duplicates: sales.length - imported, money: await moneyView(db) };
    }

    case "line.resolve": {
      const id = uuid(b.id, "statement line");
      const line = (await must(db.from("biz_import_lines").select("*").eq("id", id).maybeSingle(), "statement line")) as
        | { id: string; status: string; amount_cents: number; posted_on: string; description: string; account_id: string | null; line_hash: string }
        | null;
      if (!line) throw new HttpError(404, "That line no longer exists.");
      if (line.status !== "unreviewed") throw new HttpError(409, "That line has already been reviewed.");
      const resolution = oneOf(b.resolution, ["create", "match", "ignore"] as const, "what to do with the line");
      const resolved = { resolved_at: new Date().toISOString(), resolved_by: me };

      if (resolution === "ignore") {
        await must(db.from("biz_import_lines").update({ status: "ignored", ...resolved }).eq("id", id).eq("status", "unreviewed"), "statement line");
      } else if (resolution === "match") {
        const matchType = oneOf(b.matchType, ["transaction", "collection", "order", "payday"] as const, "what it matches");
        const matchId = uuid(b.matchId, "match");
        if (matchType === "transaction") {
          const txn = (await must(db.from("biz_transactions").select("id, amount_cents, account_id").eq("id", matchId).is("voided_at", null).maybeSingle(), "transaction")) as
            | { id: string; amount_cents: number; account_id: string | null }
            | null;
          if (!txn) throw new HttpError(404, "That transaction no longer exists.");
          if (txn.amount_cents !== Math.abs(line.amount_cents)) throw new HttpError(400, "The amounts don't match.");
          await must(db.from("biz_transactions").update({ status: "verified", account_id: txn.account_id ?? line.account_id, needs_review: false }).eq("id", matchId), "transaction");
        }
        await must(
          db.from("biz_import_lines").update({ status: "matched", matched_type: matchType, matched_id: matchId, transaction_id: matchType === "transaction" ? matchId : null, ...resolved }).eq("id", id),
          "statement line",
        );
      } else {
        const kind = oneOf(b.kind, TXN_KINDS, "what kind of money this is");
        if (!kindFitsDirection(kind, line.amount_cents)) {
          throw new HttpError(400, line.amount_cents > 0 ? "That's money in — choose a sale or an owner contribution." : "That's money out — choose an expense, purchase, draw or tax payment.");
        }
        if (kind === "transfer") {
          await must(db.from("biz_import_lines").update({ status: "ignored", matched_type: null, ...resolved }).eq("id", id), "statement line");
        } else {
          const t = txnInput({
            ...b,
            kind,
            occurredOn: line.posted_on,
            amountCents: Math.abs(line.amount_cents),
            accountId: line.account_id,
            description: b.description ?? line.description,
            status: "verified",
          });
          await estimateCogs(db, t);
          const created = (await must(
            db.from("biz_transactions").insert({ ...t, source: "csv", external_ref: `line:${line.line_hash}`, created_by: me }).select("id").single(),
            "transaction",
          )) as { id: string };
          await must(db.from("biz_import_lines").update({ status: "created", transaction_id: created.id, matched_type: "transaction", matched_id: created.id, ...resolved }).eq("id", id), "statement line");
          await audit(staff, "transaction_created", "biz_transactions", created.id, null, { ...t, fromLine: id });
        }
      }
      // Remember: next time a description containing this pattern gets the same suggestion.
      if (b.remember === true) {
        const pattern = text(b.pattern, 80, "the matching text", true)!.toLowerCase();
        if (pattern.length < 2) throw new HttpError(400, "The matching text needs at least 2 characters.");
        const kind = resolution === "ignore" ? "ignore" : resolution === "create" ? (b.kind as string) : null;
        if (kind) {
          await must(
            db.from("biz_rules").upsert(
              { pattern, kind, expense_category: kind === "expense" ? (b.expenseCategory as string) : null, channel: kind === "external_sale" ? ((b.channel as string) ?? null) : null, created_by: me },
              { onConflict: "pattern" },
            ),
            "rule",
          );
        }
      }
      await audit(staff, "statement_line_resolved", "biz_import_lines", id, null, { resolution, kind: b.kind ?? null, matchType: b.matchType ?? null });
      return moneyView(db);
    }

    case "rule.delete": {
      const id = uuid(b.id, "rule");
      await must(db.from("biz_rules").delete().eq("id", id), "rule");
      await audit(staff, "rule_deleted", "biz_rules", id);
      return moneyView(db);
    }

    /* ------------------------------ recurring and obligations ------------------------------ */
    case "recurring.save": {
      const id = uuidOrNull(b.id, "recurring expense");
      const row = {
        name: text(b.name, 120, "a name", true),
        amount_cents: cents(b.amountCents, "amount", { min: 1, max: 10_000_000 }),
        cadence: oneOf(b.cadence, ["weekly", "monthly", "quarterly", "yearly"] as const, "how often"),
        next_due_on: date(b.nextDueOn, "the next due date"),
        expense_category: oneOf(b.expenseCategory ?? "software", EXPENSE_CATEGORY_KEYS, "an expense category"),
        account_id: uuidOrNull(b.accountId, "account"),
        active: bool(b.active ?? true, "active"),
      };
      if (id) {
        const before = await must(db.from("biz_recurring_expenses").select("*").eq("id", id).maybeSingle(), "recurring expense");
        await must(db.from("biz_recurring_expenses").update(row).eq("id", id), "recurring expense");
        await audit(staff, "recurring_changed", "biz_recurring_expenses", id, before, row);
      } else {
        const created = await must(db.from("biz_recurring_expenses").insert(row).select("id").single(), "recurring expense");
        await audit(staff, "recurring_created", "biz_recurring_expenses", (created as { id: string }).id, null, row);
      }
      return moneyView(db);
    }

    case "recurring.paid": {
      // Records this occurrence as an expense and moves the due date on.
      const id = uuid(b.id, "recurring expense");
      const r = (await must(db.from("biz_recurring_expenses").select("*").eq("id", id).maybeSingle(), "recurring expense")) as
        | { id: string; name: string; amount_cents: number; cadence: "weekly" | "monthly" | "quarterly" | "yearly"; next_due_on: string; expense_category: string; account_id: string | null }
        | null;
      if (!r) throw new HttpError(404, "That recurring expense no longer exists.");
      const paidOn = b.paidOn ? date(b.paidOn, "the date paid") : localDate();
      const amount = b.amountCents == null ? r.amount_cents : cents(b.amountCents, "amount", { min: 1 });
      const created = (await must(
        db
          .from("biz_transactions")
          .insert({ occurred_on: paidOn, kind: "expense", amount_cents: amount, expense_category: r.expense_category, account_id: r.account_id, description: r.name, status: "manual", source: "manual", created_by: me })
          .select("id")
          .single(),
        "transaction",
      )) as { id: string };
      await must(db.from("biz_recurring_expenses").update({ next_due_on: nextOccurrence(r.next_due_on, r.cadence) }).eq("id", id), "recurring expense");
      await audit(staff, "recurring_paid", "biz_recurring_expenses", id, null, { transactionId: created.id, amount, paidOn });
      return moneyView(db);
    }

    case "obligation.save": {
      const id = uuidOrNull(b.id, "obligation");
      const status = oneOf(b.status ?? "open", ["open", "settled", "cancelled"] as const, "a status");
      const row = {
        direction: oneOf(b.direction, ["payable", "receivable"] as const, "owed by or to the business"),
        description: text(b.description, 300, "a description", true),
        amount_cents: cents(b.amountCents, "amount", { min: 1 }),
        due_on: b.dueOn ? date(b.dueOn, "the due date") : null,
        status,
        settled_at: status === "open" ? null : new Date().toISOString(),
      };
      if (id) {
        const before = await must(db.from("biz_obligations").select("*").eq("id", id).maybeSingle(), "obligation");
        await must(db.from("biz_obligations").update(row).eq("id", id), "obligation");
        await audit(staff, "obligation_changed", "biz_obligations", id, before, row);
      } else {
        const created = await must(db.from("biz_obligations").insert(row).select("id").single(), "obligation");
        await audit(staff, "obligation_created", "biz_obligations", (created as { id: string }).id, null, row);
      }
      return moneyView(db);
    }

    /* ------------------------------ payday ------------------------------ */
    // payday.record: "I paid myself $X" — the decision and the owner draw in one
    // step, only once the owner says the money has moved. payday.approve /
    // payday.paid are the same in two steps (kept for weeks already approved).
    case "payday.record":
    case "payday.approve":
    case "payday.skip": {
      const view = await paydayView(db);
      const review = view.review;
      if (b.periodEnd !== review.period.end) throw new HttpError(409, "The pay period changed. Reload and review again.");
      if (review.decided) throw new HttpError(409, "This pay period has already been decided.");
      const skip = action === "payday.skip";
      const record = action === "payday.record";
      let hourly = 0;
      let discretionary = 0;
      if (record) {
        // One amount: earned pay first, anything beyond it is a discretionary draw.
        const amount = cents(b.amountCents, "amount you paid yourself", { min: 1 });
        hourly = Math.min(amount, review.unpaidTargetCents);
        discretionary = amount - hourly;
      } else if (!skip) {
        hourly = cents(b.hourlyCents, "hourly-target draw", { optional: true });
        discretionary = cents(b.discretionaryCents, "discretionary draw", { optional: true });
        if (hourly + discretionary <= 0) throw new HttpError(400, "Enter an amount to approve, or skip this payday.");
        if (hourly > review.unpaidTargetCents) throw new HttpError(400, `The hourly-target part can be at most the unpaid target (${(review.unpaidTargetCents / 100).toFixed(2)}). Put anything more under discretionary.`);
      }
      const paidOn = record ? paidOnDate(b.paidOn) : null;
      const risky = !skip && (review.recommendedCents == null || hourly + discretionary > review.maxSafeDrawCents);
      if (risky && b.acknowledgeRisk !== true) {
        throw new HttpError(409, review.recommendedCents == null
          ? "There's no safe recommendation (see what's missing). Confirm you understand the risk to approve anyway."
          : "That's more than the maximum safe draw. Confirm you understand the risk to approve anyway.");
      }
      const row = {
        period_start: review.period.start,
        period_end: review.period.end,
        status: skip ? "skipped" : "approved",
        snapshot: { review, capital: view.capital, profit: view.reviewProfit, approvedOverSafe: risky },
        hours: Math.round(review.hours * 100) / 100,
        target_cents: review.targetCents,
        recommended_cents: review.recommendedCents,
        approved_hourly_cents: hourly,
        approved_discretionary_cents: discretionary,
        note: text(b.note, 500, "the note"),
        approved_by: me,
      };
      const created = (await must(db.from("biz_paydays").insert(row).select("id").single(), "payday")) as { id: string };
      await audit(staff, skip ? "payday_skipped" : "payday_approved", "biz_paydays", created.id, null, { ...row, snapshot: undefined });
      // Recorded as approved first: if the draw can't be saved, the week shows "approved, not paid" and can be retried.
      if (record) await recordDraws(db, staff, created.id, paidOn!, uuidOrNull(b.accountId, "account"));
      return paydayView(db);
    }

    case "payday.paid": {
      const id = uuid(b.paydayId, "payday");
      await recordDraws(db, staff, id, paidOnDate(b.paidOn), uuidOrNull(b.accountId, "account"));
      return paydayView(db);
    }

    case "payday.reopen": {
      const id = uuid(b.paydayId, "payday");
      const p = await must(db.from("biz_paydays").select("*").eq("id", id).maybeSingle(), "payday");
      if (!p) throw new HttpError(404, "That payday no longer exists.");
      if ((p as { status: string }).status === "paid") throw new HttpError(409, "A paid payday can't be reopened. Void its owner draw first.");
      await must(db.from("biz_paydays").delete().eq("id", id), "payday");
      await audit(staff, "payday_reopened", "biz_paydays", id, p as Record<string, unknown>, null);
      return paydayView(db);
    }

    /* ------------------------------ reset ------------------------------ */
    case "reset.apply": {
      const payload = {
        resetOn: date(b.resetOn, "the reset date"),
        cashAccountId: uuid(b.cashAccountId, "cash account"),
        startingCashCents: cents(b.startingCashCents, "starting cash"),
        startingCapitalCents: cents(b.startingCapitalCents, "starting operating capital"),
        inventoryCostBasisCents: cents(b.inventoryCostBasisCents, "inventory cost basis"),
        obligationsCents: cents(b.obligationsCents, "outstanding obligations", { optional: true }),
        taxReserveCents: cents(b.taxReserveCents, "existing tax reserve", { optional: true }),
        taxReserveAccountId: uuidOrNull(b.taxReserveAccountId, "tax reserve account"),
        hourlyTargetCents: cents(b.hourlyTargetCents, "hourly target", { max: 100000 }),
        weeklyGoalCents: cents(b.weeklyGoalCents, "weekly household goal", { max: 10_000_000 }),
        monthlyGoalCents: cents(b.monthlyGoalCents, "monthly household goal", { max: 50_000_000 }),
        protectedCapitalCents: cents(b.protectedCapitalCents, "protected operating capital"),
        liquidationPlanned: bool(b.liquidationPlanned ?? false, "liquidation planned"),
        expectedLiquidationCents: centsOrNull(b.expectedLiquidationCents, "expected liquidation proceeds"),
        note: text(b.note, 1000, "the note"),
      };
      if (payload.taxReserveCents > 0 && !payload.taxReserveAccountId) {
        throw new HttpError(400, "An existing tax reserve only counts if it's in a separate tax-reserve account. Choose that account, or leave it at $0.");
      }
      const result = await rpc<{ id: string; resetAt: string }>(db, "biz_apply_reset", { p_user: me, p: payload });
      await audit(staff, "financial_reset", "biz_resets", result.id, null, payload);
      return { reset: result, settings: await settingsView(db) };
    }

    /* ------------------------------ automations ------------------------------ */
    case "sync.run": {
      const results = await runBusinessJob(db, "manual");
      return { results };
    }

    default:
      throw new HttpError(400, "Unknown action.");
  }
}

function oneOfCategory(v: unknown): string {
  if (typeof v !== "string" || !/^[a-z0-9_]{2,40}$/.test(v)) throw new HttpError(400, "Choose a work category.");
  return v;
}

/** A year to show (2000 through next year), or undefined for the current one. */
function viewYear(v: unknown): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const y = typeof v === "string" ? Number(v) : v;
  const max = Number(localDate().slice(0, 4)) + 1;
  if (typeof y !== "number" || !Number.isInteger(y) || y < 2000 || y > max) throw new HttpError(400, "Choose a year.");
  return y;
}

/** The day a payment to the owner happened: a real date, and never in the future. */
function paidOnDate(v: unknown): string {
  const d = date(v, "the date the money moved");
  if (d > localDate()) throw new HttpError(400, "Record the payment once the money has moved — the date can't be in the future.");
  return d;
}

/** Turns an approved payday into owner draws (hourly, then discretionary) and marks it paid. */
async function recordDraws(db: Db, staff: StaffContext, paydayId: string, paidOn: string, accountId: string | null): Promise<void> {
  const p = (await must(db.from("biz_paydays").select("*").eq("id", paydayId).maybeSingle(), "payday")) as
    | { id: string; status: string; approved_hourly_cents: number; approved_discretionary_cents: number }
    | null;
  if (!p) throw new HttpError(404, "That payday no longer exists.");
  if (p.status !== "approved") throw new HttpError(409, p.status === "paid" ? "That payday is already marked paid." : "Only an approved payday can be paid.");
  const base = { occurred_on: paidOn, kind: "owner_draw", account_id: accountId, payday_id: paydayId, status: "manual", source: "manual", created_by: staff.userId };
  const draws = [
    p.approved_hourly_cents > 0 ? { ...base, amount_cents: p.approved_hourly_cents, draw_kind: "hourly", description: "Pay — earned hours" } : null,
    p.approved_discretionary_cents > 0 ? { ...base, amount_cents: p.approved_discretionary_cents, draw_kind: "discretionary", description: "Pay — extra (discretionary)" } : null,
  ].filter((d): d is NonNullable<typeof d> => d !== null);
  await must(db.from("biz_transactions").insert(draws), "owner draw");
  await must(db.from("biz_paydays").update({ status: "paid", paid_at: new Date().toISOString() }).eq("id", paydayId).eq("status", "approved"), "payday");
  await audit(staff, "payday_paid", "biz_paydays", paydayId, null, { paidOn, accountId, draws });
}

function numberIn(v: unknown, min: number, max: number, what: string, integer = false): number {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) throw new HttpError(400, `Enter a valid ${what}.`);
  return n;
}

/* ------------------------------------------------------------------ *
 * Handler
 * ------------------------------------------------------------------ */

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET" && req.method !== "POST") return methodNotAllowed(res, ["GET", "POST"]);
  try {
    const staff = await requireStaff(req);
    if (staff.role !== "admin") throw new HttpError(403, "Business management is only available to the store owner.");
    const db = bizDb();
    res.setHeader("Cache-Control", "private, no-store");

    if (req.method === "GET") {
      const view = typeof req.query.view === "string" ? req.query.view : "overview";
      if (!(VIEWS as readonly string[]).includes(view)) throw new HttpError(400, "Unknown view.");
      const q = Object.fromEntries(Object.entries(req.query).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
      return sendJson(res, 200, (await readView(db, staff, view as View, q)) as Record<string, unknown>);
    }

    const body = await readJsonBody(req, 768 * 1024);
    return sendJson(res, 200, (await handleAction(db, staff, body)) as Record<string, unknown>);
  } catch (err) {
    if (err instanceof DbError) {
      // Messages raised on purpose by the biz_* functions are written for people.
      if (err.code === "22023" || err.code === "P0001") return sendJson(res, err.hint === "already_running" ? 409 : 400, { ok: false, message: err.message, reason: err.hint ?? null });
      if (err.code === "23P01") return sendJson(res, 409, { ok: false, message: "That overlaps time already logged." });
    }
    const status = err instanceof HttpError ? err.status : 500;
    const message = err instanceof HttpError ? err.message : "Unexpected server error.";
    if (!(err instanceof HttpError)) console.error("[admin/business] error:", err);
    return sendJson(res, status, { ok: false, message });
  }
}
