import type { VercelRequest, VercelResponse } from "@vercel/node";
import { requireStaff } from "../_lib/adminAuth.js";
import { getSupabaseAdmin } from "../_lib/supabaseAdmin.js";
import { logAdminAction } from "../_lib/auditLog.js";
import { HttpError, methodNotAllowed, readJsonBody, sendJson } from "../_lib/http.js";
import {
  MAX_ORDER_LINES_CEILING,
  MIN_ORDER_LINES,
  isValidOrderLineLimit,
} from "../../src/store/lib/orderLimits.js";

// GET/PUT /api/admin/checkout-settings — the admin Checkout Settings page.
//
//   GET                                                   -> { settings, carts }
//   PUT { maxOrderLines?, localPickup?: { enabled, note } } -> { settings, carts }
//
// maxOrderLines is the most different cards one online order may have
// (store_settings.max_order_lines). checkout_place_order_core enforces it and
// the storefront reads it through store_ordering_status(); see
// supabase/migrations/20261123210000_max_order_lines_setting.sql.
//
// localPickup lets signed-in customers choose local pickup (pay in person)
// at checkout, and the note tells them how to pay and where to pick up
// (store_settings.local_pickup_enabled / local_pickup_note). Checkout enforces
// the switch in the database; see
// supabase/migrations/20261211050000_local_pickup_checkout.sql.
//
// A PUT changes only the settings it names.
//
// `carts` sizes up signed-in customers' carts against the limit, so staff can
// see whether anyone is stuck over it right now. Guests' carts live in their
// browsers and aren't counted.

export type CheckoutSettingsResponse = {
  settings: {
    maxOrderLines: number;
    updatedAt: string;
    localPickup: { enabled: boolean; note: string };
  };
  carts: { largestLines: number; overLimit: number } | null;
};

type SettingsRow = {
  max_order_lines: number;
  updated_at: string;
  local_pickup_enabled?: boolean | null;
  local_pickup_note?: string | null;
};

const SETTINGS_COLUMNS = "max_order_lines, updated_at, local_pickup_enabled, local_pickup_note";
/** The longest pickup note (store_settings_local_pickup_note_length). */
export const LOCAL_PICKUP_NOTE_MAX = 500;

const pickupOf = (row: SettingsRow) => ({
  enabled: row.local_pickup_enabled === true,
  note: row.local_pickup_note ?? "",
});

async function cartSummary(
  admin: ReturnType<typeof getSupabaseAdmin>,
  limit: number,
): Promise<CheckoutSettingsResponse["carts"]> {
  // Extra: the page still works if this can't be read.
  const { data, error } = await admin.rpc("admin_cart_size_summary", { p_limit: limit });
  if (error) {
    console.warn("[checkout-settings] cart summary failed", error.message);
    return null;
  }
  const row = (Array.isArray(data) ? data[0] : data) as { largest_lines: number; carts_over_limit: number } | null;
  return row ? { largestLines: row.largest_lines, overLimit: row.carts_over_limit } : null;
}

async function respond(res: VercelResponse, admin: ReturnType<typeof getSupabaseAdmin>, row: SettingsRow) {
  const body: CheckoutSettingsResponse = {
    settings: { maxOrderLines: row.max_order_lines, updatedAt: row.updated_at, localPickup: pickupOf(row) },
    carts: await cartSummary(admin, row.max_order_lines),
  };
  return sendJson(res, 200, body);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!["GET", "PUT"].includes(req.method ?? "")) {
    return methodNotAllowed(res, ["GET", "PUT"]);
  }

  try {
    const staff = await requireStaff(req);
    const admin = getSupabaseAdmin();

    const { data: currentRow, error: loadError } = await admin
      .from("store_settings")
      .select(SETTINGS_COLUMNS)
      .eq("id", true)
      .single();
    if (loadError || !currentRow) throw new HttpError(500, "Could not load checkout settings.");
    const current = currentRow as SettingsRow;

    if (req.method === "GET") return respond(res, admin, current);

    const body = (await readJsonBody(req)) as { maxOrderLines?: unknown; localPickup?: unknown };
    const patch: Record<string, unknown> = {};

    if ("maxOrderLines" in body) {
      if (!isValidOrderLineLimit(body.maxOrderLines)) {
        throw new HttpError(
          400,
          `Enter a whole number from ${MIN_ORDER_LINES} to ${MAX_ORDER_LINES_CEILING.toLocaleString("en-US")}.`,
        );
      }
      patch.max_order_lines = body.maxOrderLines;
    }

    if ("localPickup" in body) {
      const pickup = body.localPickup as { enabled?: unknown; note?: unknown } | null;
      if (!pickup || typeof pickup.enabled !== "boolean" || (pickup.note !== undefined && typeof pickup.note !== "string")) {
        throw new HttpError(400, "Local pickup needs an on/off choice and an optional note.");
      }
      const note = typeof pickup.note === "string" ? pickup.note.trim() : (current.local_pickup_note ?? "");
      if (note.length > LOCAL_PICKUP_NOTE_MAX) {
        throw new HttpError(400, `Keep the pickup note to ${LOCAL_PICKUP_NOTE_MAX} characters.`);
      }
      patch.local_pickup_enabled = pickup.enabled;
      patch.local_pickup_note = note;
    }

    if (Object.keys(patch).length === 0) throw new HttpError(400, "Nothing to save.");

    const { data: updatedRow, error } = await admin
      .from("store_settings")
      .update({ ...patch, updated_at: new Date().toISOString(), updated_by: staff.userId })
      .eq("id", true)
      .select(SETTINGS_COLUMNS)
      .single();
    if (error || !updatedRow) throw new HttpError(500, "Could not save checkout settings.");
    const updated = updatedRow as SettingsRow;

    if (updated.max_order_lines !== current.max_order_lines) {
      await logAdminAction(admin, staff, {
        action: "store.max_order_lines_changed",
        resourceType: "store_settings",
        resourceId: "store",
        before: { max_order_lines: current.max_order_lines },
        after: { max_order_lines: updated.max_order_lines },
      });
    }
    const before = pickupOf(current);
    const after = pickupOf(updated);
    if (before.enabled !== after.enabled || before.note !== after.note) {
      await logAdminAction(admin, staff, {
        action: "store.local_pickup_changed",
        resourceType: "store_settings",
        resourceId: "store",
        before: { local_pickup_enabled: before.enabled, local_pickup_note: before.note },
        after: { local_pickup_enabled: after.enabled, local_pickup_note: after.note },
      });
    }

    return respond(res, admin, updated);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const message = err instanceof HttpError ? err.message : "Unexpected server error.";
    return sendJson(res, status, { ok: false, message });
  }
}
