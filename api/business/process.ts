import type { VercelRequest, VercelResponse } from "@vercel/node";
import { allowCronRequest } from "../_lib/cronAuth.js";
import { bizDb } from "../_lib/businessData.js";
import { runBusinessJob } from "../_lib/businessSync.js";

// GET /api/business/process — daily Vercel cron (see "crons" in vercel.json;
// it runs early morning and late evening Chicago time). Verifies processing
// fees with Stripe / PayPal, snapshots the Stripe balance, records cost of
// goods sold, settles forgotten timers and prunes old records. Every step is
// idempotent and logged in biz_automation_runs (shown on the admin Money and
// Settings pages); nothing moves money. The owner can run the same job from
// Business → Money → Sync now.
//
// Only Vercel's scheduler can trigger it, and only on production
// (allowCronRequest): preview deployments share the production database.

export const config = { maxDuration: 60 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!allowCronRequest(req, res)) return;
  try {
    const results = await runBusinessJob(bizDb(), "schedule");
    console.log("[/api/business/process]", JSON.stringify(results.map((r) => ({ a: r.automation, s: r.status, n: r.records }))));
    return res.status(200).json({ ok: true, results: results.map((r) => ({ automation: r.automation, status: r.status, records: r.records })) });
  } catch (err) {
    console.error("[/api/business/process] failed:", err);
    return res.status(500).json({ ok: false, message: "Business job failed." });
  }
}
