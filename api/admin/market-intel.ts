import type { VercelRequest, VercelResponse } from "@vercel/node";
import { requireStaff } from "../_lib/adminAuth.js";
import { getSupabaseAdmin } from "../_lib/supabaseAdmin.js";
import { logAdminAction } from "../_lib/auditLog.js";
import { HttpError, methodNotAllowed, readJsonBody, sendJson } from "../_lib/http.js";
import { runMarketIntel, supabaseBlob, supabaseMiDb, type MiRunOutcome } from "../_lib/marketIntel.js";
import {
  accuracyView,
  inventoryView,
  overviewView,
  portfolioView,
  predictionDetailView,
  predictionsView,
  resultsView,
  settingsView,
  trendsView,
  type MiCtx,
} from "../_lib/marketIntelViews.js";
import { miSettingsFromRow, miSettingsToRow, modelTermsChanged, validateMiSettings } from "../../src/admin/utils/marketIntel.js";

// /api/admin/market-intel — the admin Market Intelligence pages. OWNER ONLY
// (role "admin"): other staff get 403, like the other owner-only actions.
//
//   GET  ?view=overview|predictions|trends|results|inventory|portfolio|accuracy|settings
//        ?view=prediction&id=<id>   one prediction's full record
//   PUT  { settings }              -> settings view (model terms apply from the next run)
//   POST { action: "run" }         -> runs today's job now (a finished day is not re-run)
//
// All of it is read through service-role-only database functions and the
// private report file; nothing here is reachable by customers or the public
// API, and nothing changes prices, listings, inventory or purchases.

// "Run now" runs the whole daily job inside this request.
export const config = { maxDuration: 120 };

const VIEWS = ["overview", "predictions", "trends", "results", "inventory", "portfolio", "accuracy", "settings", "prediction"] as const;
type View = (typeof VIEWS)[number];

export function miContext(): MiCtx {
  const admin = getSupabaseAdmin();
  return { db: supabaseMiDb(admin), blob: supabaseBlob(admin) };
}

function outcomeMessage(o: MiRunOutcome): string {
  switch (o.status) {
    case "completed":
      return o.predictions.existing > 0
        ? "Done. Today's predictions were already recorded, so they were left as they were."
        : `Done. ${o.predictions.model} predictions recorded, ${o.evaluations} checkpoints checked.`;
    case "sourcing_retried":
      return "Today's run was already done; purchase prices were looked up again.";
    default:
      if (o.reason === "disabled") return "Market Intelligence is turned off in Settings.";
      if (o.reason === "in_progress") return "A run is already in progress. Give it a minute.";
      return "Today's prices were already processed. Scryfall updates once a day.";
  }
}

async function readView(ctx: MiCtx, view: View, query: VercelRequest["query"]): Promise<object> {
  const q = Object.fromEntries(Object.entries(query).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  switch (view) {
    case "overview":
      return overviewView(ctx);
    case "predictions":
      return predictionsView(ctx);
    case "trends":
      return trendsView(ctx);
    case "results":
      return resultsView(ctx, q);
    case "inventory":
      return inventoryView(ctx);
    case "portfolio":
      return portfolioView(ctx, q);
    case "accuracy":
      return accuracyView(ctx);
    case "settings":
      return settingsView(ctx);
    case "prediction": {
      const id = Number(q.id);
      if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Which prediction?");
      const detail = await predictionDetailView(ctx, id);
      if (!detail) throw new HttpError(404, "Prediction not found.");
      return detail;
    }
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!["GET", "PUT", "POST"].includes(req.method ?? "")) {
    return methodNotAllowed(res, ["GET", "PUT", "POST"]);
  }
  try {
    const staff = await requireStaff(req);
    if (staff.role !== "admin") throw new HttpError(403, "Market Intelligence is only available to the store owner.");
    const ctx = miContext();

    if (req.method === "GET") {
      const view = typeof req.query.view === "string" ? req.query.view : "overview";
      if (!(VIEWS as readonly string[]).includes(view)) throw new HttpError(400, "Unknown view.");
      res.setHeader("Cache-Control", "private, no-store");
      return sendJson(res, 200, (await readView(ctx, view as View, req.query)) as Record<string, unknown>);
    }

    const body = await readJsonBody(req, 8 * 1024);

    if (req.method === "PUT") {
      const parsed = validateMiSettings(body.settings);
      if (!parsed.ok) throw new HttpError(400, parsed.error);
      const before = miSettingsFromRow(await ctx.db.rpc<Record<string, unknown>>("mi_get_settings", {}));
      await ctx.db.rpc("mi_save_settings", { settings: miSettingsToRow(parsed.settings), updated_by: staff.userId });
      await logAdminAction(getSupabaseAdmin(), staff, {
        action: "market_intel.settings_changed",
        resourceType: "mi_settings",
        resourceId: "store",
        before: { ...before },
        after: { ...parsed.settings, newModelVersion: modelTermsChanged(before, parsed.settings) },
      });
      return sendJson(res, 200, await settingsView(ctx));
    }

    // POST
    if (body.action !== "run") throw new HttpError(400, "Unknown action.");
    let outcome: MiRunOutcome;
    try {
      outcome = await runMarketIntel({ trigger: "manual", db: ctx.db, blob: ctx.blob });
    } catch (err) {
      console.error("[/api/admin/market-intel] manual run failed", err);
      const reason = err instanceof Error ? err.message : "Unexpected error.";
      throw new HttpError(502, `The run failed: ${reason}`);
    }
    if (outcome.status === "completed" || outcome.status === "sourcing_retried") {
      await logAdminAction(getSupabaseAdmin(), staff, {
        action: "market_intel.run",
        resourceType: "mi_run",
        resourceId: String(outcome.runId),
        after: { price_date: outcome.priceDate, status: outcome.status },
      });
    }
    return sendJson(res, 200, {
      outcome: { status: outcome.status, message: outcomeMessage(outcome) },
      ...(await settingsView(ctx)),
    });
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const message = err instanceof HttpError ? err.message : "Unexpected server error.";
    if (status === 500) console.error("[/api/admin/market-intel]", err);
    return sendJson(res, status, { ok: false, message });
  }
}
