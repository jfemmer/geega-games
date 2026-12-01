import type { VercelRequest, VercelResponse } from "@vercel/node";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../src/types/database.js";
import { requireStaff } from "../_lib/adminAuth.js";
import { getSupabaseAdmin } from "../_lib/supabaseAdmin.js";
import { logAdminAction } from "../_lib/auditLog.js";
import { HttpError, methodNotAllowed, readJsonBody, sendJson } from "../_lib/http.js";
import { loadPriceWatchSettings, runFromRow, runPriceWatch, type PriceWatchOutcome } from "../_lib/priceWatch.js";
import {
  settingsFromRow,
  settingsToRow,
  validatePriceWatchSettings,
  type PriceAlert,
  type PriceAlertScope,
  type PriceWatchRun,
  type PriceWatchSettings,
} from "../../src/admin/utils/priceWatch.js";

// /api/admin/price-alerts — the admin Market Insights → Price Alerts tab.
//
//   GET  [?run=<id>]          -> PriceAlertsResponse (that check's alerts,
//                                or the newest completed check's)
//   PUT  { settings }         -> PriceAlertsResponse (thresholds saved; used
//                                from the next check)
//   POST { action: "run" }    -> PriceAlertsResponse + { outcome }: runs the
//                                daily check now. A day already checked is
//                                not checked again (Scryfall's prices change
//                                once a day).
//
// Staff only. The tables have no write grant to `authenticated` (see
// supabase/migrations/20261201220000_price_alerts.sql), so every write is
// here or in the job, with the service-role key.

// "Check now" runs the whole daily check inside this request.
export const config = { maxDuration: 60 };

type Admin = SupabaseClient<Database>;
type AlertRow = Database["public"]["Tables"]["price_alerts"]["Row"];

export type PriceAlertsResponse = {
  settings: PriceWatchSettings;
  settingsUpdatedAt: string;
  /** The newest check of any status (running, completed or failed). */
  latestRun: PriceWatchRun | null;
  /** Recent completed checks, newest first, for the date picker. */
  runs: PriceWatchRun[];
  selectedRunId: string | null;
  /** The selected check's alerts, both scopes, biggest rise first. */
  alerts: PriceAlert[];
};

const RECENT_RUNS = 14;
const PAGE_SIZE = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function alertFromRow(row: AlertRow): PriceAlert {
  return {
    id: row.id,
    runId: row.run_id,
    scope: row.scope as PriceAlertScope,
    priceDate: row.price_date,
    baselineDate: row.baseline_date,
    scryfallId: row.scryfall_id,
    finish: row.finish,
    cardName: row.card_name,
    setCode: row.set_code,
    setName: row.set_name,
    collectorNumber: row.collector_number,
    rarity: row.rarity,
    imageUrl: row.image_url,
    baselineCents: row.baseline_cents,
    currentCents: row.current_cents,
    changePct: Number(row.change_pct),
    inStockQuantity: row.in_stock_quantity,
    listedMinCents: row.listed_min_cents,
    listedMaxCents: row.listed_max_cents,
  };
}

async function alertsForRun(admin: Admin, runId: string): Promise<PriceAlert[]> {
  const alerts: PriceAlert[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await admin
      .from("price_alerts")
      .select("*")
      .eq("run_id", runId)
      .order("change_pct", { ascending: false })
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new HttpError(500, "Could not load price alerts.");
    alerts.push(...(data ?? []).map(alertFromRow));
    if (!data || data.length < PAGE_SIZE) return alerts;
  }
}

async function buildResponse(admin: Admin, requestedRunId: string | null): Promise<PriceAlertsResponse> {
  const [settingsRes, latestRes, runsRes] = await Promise.all([
    admin.from("price_watch_settings").select("*").eq("id", true).maybeSingle(),
    admin.from("price_watch_runs").select("*").order("started_at", { ascending: false }).limit(1),
    admin
      .from("price_watch_runs")
      .select("*")
      .eq("status", "completed")
      .order("price_date", { ascending: false })
      .limit(RECENT_RUNS),
  ]);
  if (settingsRes.error || latestRes.error || runsRes.error) {
    throw new HttpError(500, "Could not load price alerts.");
  }
  if (!settingsRes.data) throw new HttpError(500, "Price alert settings are missing.");

  const runs = (runsRes.data ?? []).map(runFromRow);
  let selected = runs.find((r) => r.id === requestedRunId) ?? runs[0] ?? null;
  // An older check that's dropped out of the picker can still be opened by id.
  if (requestedRunId && selected?.id !== requestedRunId) {
    const { data } = await admin
      .from("price_watch_runs")
      .select("*")
      .eq("id", requestedRunId)
      .eq("status", "completed")
      .maybeSingle();
    if (data) selected = runFromRow(data);
  }

  return {
    settings: settingsFromRow(settingsRes.data),
    settingsUpdatedAt: settingsRes.data.updated_at,
    latestRun: latestRes.data?.[0] ? runFromRow(latestRes.data[0]) : null,
    runs,
    selectedRunId: selected?.id ?? null,
    alerts: selected ? await alertsForRun(admin, selected.id) : [],
  };
}

function outcomeMessage(outcome: PriceWatchOutcome): string {
  if (outcome.status === "completed") {
    const r = outcome.run;
    if (!r.baselineDate) return "Today's prices are saved. Alerts start with the next check, once there's an earlier day to compare.";
    const total = r.inventoryAlerts + r.marketAlerts;
    return total === 0 ? "Checked. No cards rose past your alert levels." : "Checked. New price alerts are below.";
  }
  if (outcome.reason === "disabled") return "Both alerts are turned off, so there was nothing to check.";
  if (outcome.reason === "in_progress") return "A price check is already running. Give it a minute.";
  return "Today's prices were already checked. Scryfall updates prices once a day.";
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!["GET", "PUT", "POST"].includes(req.method ?? "")) {
    return methodNotAllowed(res, ["GET", "PUT", "POST"]);
  }

  try {
    const staff = await requireStaff(req);
    const admin = getSupabaseAdmin();

    if (req.method === "GET") {
      const run = typeof req.query.run === "string" && UUID.test(req.query.run) ? req.query.run : null;
      return sendJson(res, 200, await buildResponse(admin, run));
    }

    const body = await readJsonBody(req);

    if (req.method === "PUT") {
      const parsed = validatePriceWatchSettings(body.settings);
      if (!parsed.ok) throw new HttpError(400, parsed.error);
      const before = await loadPriceWatchSettings(admin).catch(() => null);
      const { error } = await admin
        .from("price_watch_settings")
        .update({ ...settingsToRow(parsed.settings), updated_at: new Date().toISOString(), updated_by: staff.userId })
        .eq("id", true);
      if (error) throw new HttpError(500, "Could not save price alert settings.");
      await logAdminAction(admin, staff, {
        action: "price_alerts.settings_changed",
        resourceType: "price_watch_settings",
        resourceId: "store",
        before: before ? { ...before } : null,
        after: { ...parsed.settings },
      });
      return sendJson(res, 200, await buildResponse(admin, null));
    }

    // POST
    if (body.action !== "run") throw new HttpError(400, "Unknown action.");
    let outcome: PriceWatchOutcome;
    try {
      outcome = await runPriceWatch({ trigger: "manual" });
    } catch (err) {
      console.error("[/api/admin/price-alerts] manual check failed", err);
      const reason = err instanceof Error ? err.message : "Unexpected error.";
      throw new HttpError(502, `The price check failed: ${reason}`);
    }
    if (outcome.status === "completed") {
      await logAdminAction(admin, staff, {
        action: "price_alerts.checked",
        resourceType: "price_watch_run",
        resourceId: outcome.run.id,
        after: {
          price_date: outcome.run.priceDate,
          inventory_alerts: outcome.run.inventoryAlerts,
          market_alerts: outcome.run.marketAlerts,
        },
      });
    }
    return sendJson(res, 200, {
      ...(await buildResponse(admin, null)),
      outcome: { status: outcome.status, reason: outcome.status === "skipped" ? outcome.reason : null, message: outcomeMessage(outcome) },
    });
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const message = err instanceof HttpError ? err.message : "Unexpected server error.";
    return sendJson(res, status, { ok: false, message });
  }
}
