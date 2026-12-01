import type { VercelRequest, VercelResponse } from "@vercel/node";
import { allowCronRequest } from "../_lib/cronAuth.js";
import { runPriceWatch } from "../_lib/priceWatch.js";

// GET /api/price-alerts/process — daily Vercel cron (see "crons" in
// vercel.json). Checks today's Scryfall market prices against an earlier day
// and alerts staff about inventory cards (and Magic cards in general) whose
// price jumped. The work is in _lib/priceWatch.ts; staff can also start the
// same check from the admin Price Alerts tab.
//
// Only Vercel's scheduler can trigger it, and only on the production
// deployment (allowCronRequest). Safe to run twice: each Scryfall price day
// is checked once.

// Streaming and comparing ~100k printings takes well under this.
export const config = { maxDuration: 60 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!allowCronRequest(req, res)) return;
  try {
    const outcome = await runPriceWatch({ trigger: "schedule" });
    // Counts only.
    console.log("[/api/price-alerts/process]", JSON.stringify(outcome));
    return res.status(200).json({ ok: true, ...outcome });
  } catch (err) {
    console.error("[/api/price-alerts/process] failed:", err);
    return res.status(500).json({ ok: false, message: "Price check failed." });
  }
}
