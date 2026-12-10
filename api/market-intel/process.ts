import type { VercelRequest, VercelResponse } from "@vercel/node";
import { allowCronRequest } from "../_lib/cronAuth.js";
import { runMarketIntel, type MiRunOutcome } from "../_lib/marketIntel.js";

// GET /api/market-intel/process — daily Vercel cron (see "crons" in
// vercel.json; it runs twice a day, and the second run only retries what the
// first couldn't finish). Records the day's Market Intelligence predictions,
// checks earlier ones against today's prices and closes simulated positions.
// The work is in _lib/marketIntel.ts; the owner can also start it from the
// admin Market Intelligence → Settings page.
//
// Only Vercel's scheduler can trigger it, and only on the production
// deployment (allowCronRequest) — with one exception for testing a branch
// before it ships: a preview deployment whose MARKET_INTEL_PREVIEW_RUNS is
// "1" (set per branch in Vercel) runs it on ?preview=run. Preview
// deployments sit behind Vercel Authentication, the run is the same one the
// cron makes (idempotent per price day, informational only, no email), and
// the response is counts only — never cards or predictions.

export const config = { maxDuration: 120 };

function isPreviewRun(req: VercelRequest): boolean {
  return (
    req.method === "GET" &&
    process.env.VERCEL_ENV === "preview" &&
    process.env.MARKET_INTEL_PREVIEW_RUNS === "1" &&
    req.query.preview === "run"
  );
}

/** Counts and status only. */
export function summarize(outcome: MiRunOutcome): Record<string, unknown> {
  if (outcome.status === "completed") {
    return {
      status: outcome.status,
      priceDate: outcome.priceDate,
      historyDays: outcome.historyDays,
      predictions: outcome.predictions,
      evaluations: outcome.evaluations,
      exits: outcome.exits,
      sourcing: outcome.sourcing,
    };
  }
  return { ...outcome };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const preview = isPreviewRun(req);
  if (!preview && !allowCronRequest(req, res)) return;
  try {
    const outcome = await runMarketIntel({ trigger: preview ? "preview" : "schedule" });
    const summary = summarize(outcome);
    console.log("[/api/market-intel/process]", JSON.stringify(summary));
    return res.status(200).json({ ok: true, ...summary });
  } catch (err) {
    console.error("[/api/market-intel/process] failed:", err);
    return res.status(500).json({ ok: false, message: "Market Intelligence run failed." });
  }
}
