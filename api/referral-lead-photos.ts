import type { VercelRequest, VercelResponse } from "@vercel/node";
import { HttpError, methodNotAllowed, readJsonBody, sendJson } from "./_lib/http.js";
import { getSupabaseAdmin } from "./_lib/supabaseAdmin.js";
import { checkRateLimit, getClientIp } from "./_lib/rateLimit.js";
import { verifyGuestToken } from "./_lib/guestAccess.js";
import { isValidDraftId, listDraftPhotos } from "./_lib/sell.js";
import { sendReferralLeadPhotosAdded } from "./_lib/referralLeadEmails.js";
import { ServerEnv } from "./_lib/env.js";
import { REFERRAL_MAX_PHOTOS, type ReferralLeadStatus } from "../src/store/lib/referralTypes.js";

// GET  /api/referral-lead-photos?r=<lead id>&t=<token>
//      What the add-photos page (/add-photos) shows: the request's reference
//      number, the seller's first name, what they're selling, and how many
//      photos it has and can still take. Nothing else about the lead.
//
// POST /api/referral-lead-photos  { r, t, draftId, photos: [{ path }] }
//      Adds photos the seller uploaded (to /api/sell/photo-uploads under a
//      random draft id, as the form does) to that partner lead, then tells
//      staff (push + email with the new photos).
//
// Trust boundaries:
//   - the token (guestAccess "partner_lead") is the key: only the seller has
//     it (the thank-you message and their confirmation email), and it opens
//     this one lead and nothing else;
//   - only paths Storage confirms exist under the submitted draft are kept —
//     the same rule as /api/referral-leads — and photos already on the lead,
//     or past REFERRAL_MAX_PHOTOS, are dropped;
//   - a closed lead takes no more photos;
//   - the append is a compare-and-swap on photo_paths (the row must still
//     hold exactly what was read), so two uploads at once can't drop each
//     other's photos.
//
// A lead staff marked "Needs more photos" goes back to "sent_to_partner" when
// a store has it (a pending partner referral), otherwise to "new", in the
// same update — and the page says the store asked (`photosRequested`).
//
// New photos stay with Geega Games until staff pass them on. If the lead is
// already with a partner store, the staff notice says the store doesn't have
// them yet (api/_lib/referralLeadEmails.ts).

const MAX_BODY_BYTES = 16 * 1024;
const RATE_WINDOW_MS = 10 * 60_000;
const READS_PER_WINDOW = 30;
const WRITES_PER_WINDOW = 10;
const SAVE_ATTEMPTS = 3;

const BAD_LINK =
  "This link doesn't work. Please use the “Add photos” link in your confirmation email, or contact us.";

interface Body {
  r?: unknown;
  t?: unknown;
  draftId?: unknown;
  photos?: unknown;
}

type Admin = ReturnType<typeof getSupabaseAdmin>;

interface LeadRow {
  id: string;
  reference_number: string;
  first_name: string;
  categories: string[];
  photo_paths: string[];
  status: string;
}

async function loadLead(admin: Admin, id: string): Promise<LeadRow> {
  const { data, error } = await admin
    .from("referral_leads")
    .select("id, reference_number, first_name, categories, photo_paths, status")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new HttpError(500, "We couldn't load your request. Please try again.");
  if (!data) throw new HttpError(404, "We couldn't find that request. It may have been removed.");
  return data as LeadRow;
}

function view(lead: LeadRow) {
  return {
    referenceNumber: lead.reference_number,
    firstName: lead.first_name,
    categories: lead.categories,
    photoCount: lead.photo_paths.length,
    maxPhotos: REFERRAL_MAX_PHOTOS,
    closed: lead.status === "closed",
    photosRequested: lead.status === "needs_more_photos",
  };
}

/** Where a "Needs more photos" lead goes once photos come in. */
async function statusAfterPhotos(admin: Admin, leadId: string): Promise<ReferralLeadStatus> {
  const { data, error } = await admin
    .from("partner_referrals")
    .select("id")
    .eq("referral_lead_id", leadId)
    .eq("outcome", "pending")
    .limit(1);
  if (error) throw new HttpError(500, "We couldn't save your photos. Please try again.");
  return data && data.length > 0 ? "sent_to_partner" : "new";
}

function closedMessage(): string {
  return `This request is closed, so it can't take more photos. Questions? Email ${ServerEnv.replyTo()}.`;
}

/** A Postgres array literal for PostgREST's cs./cd. filters, each element quoted. */
export function pgArrayLiteral(values: readonly string[]): string {
  return `{${values.map((v) => `"${v.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
}

function limit(req: VercelRequest, res: VercelResponse, bucket: string, max: number) {
  const rl = checkRateLimit(bucket, getClientIp(req), max, RATE_WINDOW_MS);
  if (!rl.allowed) {
    res.setHeader("Retry-After", String(Math.ceil((rl.retryAfterMs ?? 1000) / 1000)));
    throw new HttpError(429, "Too many requests. Please wait a bit and try again.");
  }
}

async function addPhotos(admin: Admin, leadId: string, body: Body) {
  if (!isValidDraftId(body.draftId) || !Array.isArray(body.photos)) {
    throw new HttpError(400, "Please add at least one photo.");
  }
  const draftId = body.draftId;
  const requested = [
    ...new Set(
      body.photos
        .map((p) => (p && typeof p === "object" ? (p as { path?: unknown }).path : null))
        .filter((path): path is string => typeof path === "string" && path.startsWith(`${draftId}/`)),
    ),
  ];
  if (requested.length === 0) throw new HttpError(400, "Please add at least one photo.");

  const confirmed = new Set((await listDraftPhotos(admin, draftId)).map((f) => f.name));
  const uploaded = requested.filter((path) => confirmed.has(path.slice(draftId.length + 1)));
  if (uploaded.length === 0) {
    throw new HttpError(400, "We couldn't find your uploaded photos. Please add them again.");
  }

  for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt++) {
    const lead = await loadLead(admin, leadId);
    if (lead.status === "closed") throw new HttpError(409, closedMessage());
    const existing = lead.photo_paths;
    const fresh = uploaded.filter((path) => !existing.includes(path));
    // A retried send: everything is already on the lead.
    if (fresh.length === 0) return { added: 0, skipped: 0, photoCount: existing.length };
    const room = REFERRAL_MAX_PHOTOS - existing.length;
    if (room <= 0) {
      throw new HttpError(409, `This request already has ${REFERRAL_MAX_PHOTOS} photos, the most it can hold.`);
    }
    const added = fresh.slice(0, room);
    const next = [...existing, ...added];
    const returnedTo = lead.status === "needs_more_photos" ? await statusAfterPhotos(admin, lead.id) : null;

    const current = pgArrayLiteral(existing);
    let update = admin
      .from("referral_leads")
      .update(returnedTo ? { photo_paths: next, status: returnedTo } : { photo_paths: next })
      .eq("id", lead.id)
      .contains("photo_paths", current)
      .containedBy("photo_paths", current);
    // Changing the status too: only if staff haven't changed it meanwhile.
    if (returnedTo) update = update.eq("status", lead.status);
    const { data, error } = await update.select("id");
    if (error) {
      console.error("[/api/referral-lead-photos] update failed:", error.message, "lead:", lead.id);
      throw new HttpError(500, "We couldn't save your photos. Please try again.");
    }
    if (data && data.length > 0) {
      // Best-effort: the photos are saved either way.
      try {
        await sendReferralLeadPhotosAdded(lead.id, added, { returnedTo });
      } catch (err) {
        console.error("[/api/referral-lead-photos] staff notice failed:", err, "lead:", lead.id);
      }
      return { added: added.length, skipped: fresh.length - added.length, photoCount: next.length };
    }
    // photo_paths (or the status) changed since it was read: read again.
  }
  throw new HttpError(409, "Your photos couldn't be saved just now. Please try again.");
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET" && req.method !== "POST") return methodNotAllowed(res, ["GET", "POST"]);
  res.setHeader("Cache-Control", "no-store");
  try {
    const admin = getSupabaseAdmin();

    if (req.method === "GET") {
      limit(req, res, "referral-lead-photos-read", READS_PER_WINDOW);
      const leadId = req.query.r;
      if (!verifyGuestToken("partner_lead", leadId, req.query.t)) throw new HttpError(403, BAD_LINK);
      const lead = await loadLead(admin, leadId as string);
      return sendJson(res, 200, { ok: true, lead: view(lead) });
    }

    limit(req, res, "referral-lead-photos-write", WRITES_PER_WINDOW);
    const body = (await readJsonBody(req, MAX_BODY_BYTES)) as Body;
    if (!verifyGuestToken("partner_lead", body.r, body.t)) throw new HttpError(403, BAD_LINK);
    const result = await addPhotos(admin, body.r as string, body);
    return sendJson(res, 200, { ok: true, ...result, maxPhotos: REFERRAL_MAX_PHOTOS });
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    const message = err instanceof HttpError ? err.message : "Unexpected server error.";
    if (!(err instanceof HttpError)) console.error("[/api/referral-lead-photos] error:", err);
    return sendJson(res, status, { ok: false, message });
  }
}
