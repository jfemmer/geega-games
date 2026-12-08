import type { VercelRequest, VercelResponse } from "@vercel/node";
import { HttpError, methodNotAllowed, readJsonBody, sendJson } from "../_lib/http.js";
import { requireStaff } from "../_lib/adminAuth.js";
import { getSupabaseAdmin } from "../_lib/supabaseAdmin.js";
import { logAdminAction } from "../_lib/auditLog.js";
import { MAX_BULK_RATE_CENTS, isBulkCategory } from "../../src/store/lib/bulkBuying.js";

// PUT /api/admin/bulk-rates — the owner's bulk buying rates.
//
//   { rates: [{ category, ratePerThousandCents: number | null, active }],
//     estimatorEnabled, minimumCards: number | null, shippingNote: string | null }
//
// These become public prices, so only the store owner (app role "admin") may
// change them. Nothing is shown to shoppers until a rate is set and
// estimatorEnabled is on (bulk_buy_public()). Every change is audited.

interface RateInput {
  category: string;
  rate_per_thousand_cents: number | null;
  active: boolean;
}

function cleanRates(raw: unknown): RateInput[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20) throw new HttpError(400, "Send the bulk rates to save.");
  return raw.map((entry) => {
    const e = (entry ?? {}) as Record<string, unknown>;
    if (!isBulkCategory(e.category)) throw new HttpError(400, "Unknown kind of bulk.");
    const cents = e.ratePerThousandCents ?? null;
    if (
      cents !== null &&
      (typeof cents !== "number" || !Number.isInteger(cents) || cents < 1 || cents > MAX_BULK_RATE_CENTS)
    ) {
      throw new HttpError(400, "Enter each rate as dollars per 1,000 cards, more than $0.");
    }
    if (typeof e.active !== "boolean") throw new HttpError(400, "Invalid shown/hidden value.");
    if (e.active && cents === null) throw new HttpError(400, "Set a rate before showing it.");
    return { category: e.category, rate_per_thousand_cents: cents as number | null, active: e.active };
  });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "PUT") return methodNotAllowed(res, ["PUT"]);
  try {
    const staff = await requireStaff(req);
    if (staff.role !== "admin") throw new HttpError(403, "Only the store owner can change bulk rates.");

    const body = (await readJsonBody(req, 8 * 1024)) as Record<string, unknown>;
    const rates = cleanRates(body.rates);
    if (typeof body.estimatorEnabled !== "boolean") throw new HttpError(400, "Say whether the estimate is on or off.");
    if (body.estimatorEnabled && !rates.some((r) => r.active)) {
      throw new HttpError(400, "Show at least one rate before turning the estimate on.");
    }
    const minimum = body.minimumCards ?? null;
    if (
      minimum !== null &&
      (typeof minimum !== "number" || !Number.isInteger(minimum) || minimum < 1 || minimum > 1_000_000)
    ) {
      throw new HttpError(400, "The minimum must be a whole number of cards.");
    }
    const note = typeof body.shippingNote === "string" ? body.shippingNote.trim() : "";
    if (note.length > 400) throw new HttpError(400, "Keep the shipping note to 400 characters.");

    const admin = getSupabaseAdmin();
    const settings = {
      estimator_enabled: body.estimatorEnabled,
      minimum_cards: minimum as number | null,
      shipping_note: note || null,
    };
    // Turning it off happens first and on happens last, so shoppers never see
    // a half-saved set of rates.
    const saveSettings = async () => {
      const { error } = await admin.from("bulk_buy_settings").upsert({ id: true, ...settings, updated_by: staff.userId }, { onConflict: "id" });
      if (error) throw new HttpError(500, "Could not save the bulk settings.");
    };
    if (!settings.estimator_enabled) await saveSettings();
    const { error } = await admin
      .from("bulk_buy_rates")
      .upsert(rates.map((r) => ({ ...r, updated_by: staff.userId })), { onConflict: "category" });
    if (error) throw new HttpError(500, "Could not save the bulk rates.");
    if (settings.estimator_enabled) await saveSettings();

    await logAdminAction(admin, staff, {
      action: "bulk.rates_changed",
      resourceType: "bulk_buy_settings",
      resourceId: "bulk",
      after: { ...settings, rates },
    });
    return sendJson(res, 200, { ok: true });
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const message = err instanceof HttpError ? err.message : "Unexpected server error.";
    if (!(err instanceof HttpError)) console.error("[admin/bulk-rates] error:", err);
    return sendJson(res, status, { ok: false, message });
  }
}
