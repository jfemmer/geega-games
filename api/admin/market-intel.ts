import type { VercelRequest, VercelResponse } from "@vercel/node";
import { requireStaff } from "../_lib/adminAuth.js";
import { getSupabaseAdmin } from "../_lib/supabaseAdmin.js";
import { logAdminAction } from "../_lib/auditLog.js";
import { HttpError, methodNotAllowed, readJsonBody, sendJson } from "../_lib/http.js";
import { runMarketIntel, supabaseBlob, supabaseMiDb, type MiRunOutcome } from "../_lib/marketIntel.js";
import { ORIGINAL_LABEL, readReview, recordChange, reviewDates } from "../_lib/marketIntelReview.js";
import { diffTuning } from "../../src/admin/utils/marketIntelReview.js";
import {
  accuracyView,
  inventoryView,
  overviewView,
  portfolioView,
  predictionDetailView,
  predictionsView,
  resultsView,
  reviewView,
  settingsView,
  trendsView,
  type MiCtx,
} from "../_lib/marketIntelViews.js";
import {
  DEFAULT_TUNING,
  isDefaultTuning,
  miSettingsFromRow,
  miSettingsToRow,
  modelTermsChanged,
  normalizeTuning,
  parseAdoptedTuning,
  tuningKey,
  validateMiSettings,
  type AdoptedTuning,
} from "../../src/admin/utils/marketIntel.js";

// /api/admin/market-intel — the admin Market Intelligence pages. OWNER ONLY
// (role "admin"): other staff get 403, like the other owner-only actions.
//
//   GET  ?view=overview|predictions|trends|results|inventory|portfolio|accuracy|review|settings
//        ?view=prediction&id=<id>   one prediction's full record
//        ?view=review&date=<day>    a past Daily Review
//   PUT  { settings }              -> settings view (model terms apply from the next run)
//   POST { action: "run" }         -> runs today's job now (a finished day is not re-run)
//   POST { action: "adopt", variant, date }
//                                  -> starts using the latest Daily Review's proven
//                                     suggestion (only that one) from the next run
//   POST { action: "reset_model" } -> back to the original weights from the next run
//
// With self-tuning on (Settings), the daily job also adopts proven changes and
// undoes worse ones by itself (marketIntelReview.ts). Changes made here are
// logged to the same change history, and self-tuning won't redo a change the
// owner reset for 60 days.
//
// All of it is read through service-role-only database functions and the
// private report file; nothing here is reachable by customers or the public
// API, and nothing changes prices, listings, inventory or purchases.

// "Run now" runs the whole daily job inside this request.
export const config = { maxDuration: 120 };

const VIEWS = ["overview", "predictions", "trends", "results", "inventory", "portfolio", "accuracy", "review", "settings", "prediction"] as const;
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
    case "review":
      return reviewView(ctx, q);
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
      // A form from before self-tuning existed (an open, older tab) doesn't send it: keep what's saved.
      const sent = body.settings as Record<string, unknown>;
      const settings = typeof sent.autoTune === "boolean" ? parsed.settings : { ...parsed.settings, autoTune: before.autoTune };
      const saved = await ctx.db.rpc<Record<string, unknown>>("mi_save_settings", { settings: miSettingsToRow(settings), updated_by: staff.userId });
      if (saved && typeof saved === "object" && saved.auto_tune === undefined && settings.autoTune !== before.autoTune) {
        throw new HttpError(503, "The database needs an update before self-tuning can be turned on or off. Your other settings were saved.");
      }
      await logAdminAction(getSupabaseAdmin(), staff, {
        action: "market_intel.settings_changed",
        resourceType: "mi_settings",
        resourceId: "store",
        before: { ...before },
        // The form never changes the model's weights.
        after: { ...settings, modelTuning: before.modelTuning, newModelVersion: modelTermsChanged(before, settings) },
      });
      return sendJson(res, 200, await settingsView(ctx));
    }

    // POST
    if (body.action === "adopt" || body.action === "reset_model") {
      const before = miSettingsFromRow(await ctx.db.rpc<Record<string, unknown>>("mi_get_settings", {}));
      let next: AdoptedTuning | null = null;
      if (body.action === "adopt") {
        // Only the latest review's proven suggestion, exactly as the review worked it out.
        const latest = (await reviewDates(ctx.blob)).at(-1);
        if (!latest || body.date !== latest) throw new HttpError(409, "There's a newer Daily Review. Reload the page and check it first.");
        const report = await readReview(ctx.blob, latest);
        const s = report?.suggestion;
        if (!s || s.variant !== body.variant) throw new HttpError(409, "That change isn't a proven suggestion in the latest Daily Review.");
        const was = before.modelTuning && !isDefaultTuning(before.modelTuning.tuning) ? before.modelTuning : null;
        next = {
          tuning: normalizeTuning(s.tuning),
          variant: s.variant,
          label: s.variant === "previous" ? (isDefaultTuning(s.tuning) ? ORIGINAL_LABEL : (before.modelTuning?.previousLabel ?? s.label)) : s.label,
          adoptedAt: new Date().toISOString(),
          reviewDate: latest,
          evidence: { horizon: s.horizon, days: s.days, picks: s.picks, hits: s.hits, currentPicks: s.currentPicks, currentHits: s.currentHits, pValue: s.pValue },
          previous: was?.tuning ?? null,
          previousLabel: was?.label ?? ORIGINAL_LABEL,
          changes: diffTuning(before.modelTuning?.tuning ?? DEFAULT_TUNING, s.tuning),
        };
      } else if (!before.modelTuning || isDefaultTuning(before.modelTuning.tuning)) {
        throw new HttpError(409, "The model already uses its original weights.");
      }
      const saved = await ctx.db.rpc<Record<string, unknown>>("mi_save_settings", { model_weights: next, updated_by: staff.userId });
      const savedTuning = parseAdoptedTuning(saved?.model_weights);
      const ok = next ? savedTuning != null && tuningKey(savedTuning.tuning) === tuningKey(next.tuning) : savedTuning == null;
      if (!ok) throw new HttpError(503, "The database needs an update before the model can be changed. Nothing was changed.");
      // The change history (the review shows it; self-tuning won't redo a reset for 60 days). Never blocks the change.
      try {
        const fromKey = tuningKey(before.modelTuning?.tuning ?? DEFAULT_TUNING);
        const report = await readReview(ctx.blob, (await reviewDates(ctx.blob)).at(-1) ?? "");
        const s = next ? report?.suggestion : null;
        await recordChange(ctx.blob, {
          date: next?.reviewDate ?? report?.date ?? new Date().toISOString().slice(0, 10),
          kind: next ? (next.variant === "previous" ? "reverted" : "adopted") : "reset",
          auto: false,
          variant: next?.variant ?? "original",
          label: next?.label ?? ORIGINAL_LABEL,
          fromKey,
          toKey: tuningKey(next?.tuning ?? DEFAULT_TUNING),
          horizon: s?.horizon ?? null,
          rate: s && s.picks > 0 ? s.hits / s.picks : null,
          currentRate: s && s.currentPicks > 0 ? s.currentHits / s.currentPicks : null,
          details: diffTuning(before.modelTuning?.tuning ?? DEFAULT_TUNING, next?.tuning ?? DEFAULT_TUNING),
        });
      } catch (err) {
        console.warn("[/api/admin/market-intel] couldn't log the model change", err instanceof Error ? err.message : err);
      }
      await logAdminAction(getSupabaseAdmin(), staff, {
        action: next ? "market_intel.model_adopted" : "market_intel.model_reset",
        resourceType: "mi_settings",
        resourceId: "store",
        before: { modelTuning: before.modelTuning },
        after: { modelTuning: next },
      });
      return sendJson(res, 200, {
        outcome: {
          status: "completed",
          message: next
            ? `From the next run, the model uses: ${next.label.toLowerCase()}. Predictions already recorded keep their version.`
            : "From the next run, the model uses its original weights. Predictions already recorded keep their version.",
        },
        ...(await settingsView(ctx)),
      });
    }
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
