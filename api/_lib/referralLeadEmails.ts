import * as React from "react";
import crypto from "node:crypto";
import { getSupabaseAdmin } from "./supabaseAdmin.js";
import { guestTokensAvailable, signGuestToken } from "./guestAccess.js";
import { notifyStaff, shortName } from "./staffPush.js";
import { sendTrackedEmail, type SendEmailResult } from "./emailService.js";
import { SELL_PHOTOS_BUCKET } from "./sell.js";
import { ServerEnv } from "./env.js";
import { logoUrl, siteUrl } from "./assets.js";
import {
  ReferralLeadAdminNotification,
  referralLeadAdminSubject,
  referralLeadAdminText,
  type ReferralLeadAdminEmailData,
} from "./emails/ReferralLeadAdminNotification.js";
import {
  ReferralLeadConfirmation,
  referralLeadConfirmationSubject,
  referralLeadConfirmationText,
  type ReferralLeadConfirmationData,
} from "./emails/ReferralLeadConfirmation.js";
import {
  ReferralLeadPhotosAdded,
  referralLeadPhotosAddedSubject,
  referralLeadPhotosAddedText,
  type ReferralLeadPhotosAddedData,
} from "./emails/ReferralLeadPhotosAdded.js";
import {
  ReferralLeadPhotosRequest,
  referralLeadPhotosRequestSubject,
  referralLeadPhotosRequestText,
  type ReferralLeadPhotosRequestData,
} from "./emails/ReferralLeadPhotosRequest.js";
import {
  ADD_PHOTOS_PATH,
  REFERRAL_CONTACT_METHODS,
  REFERRAL_HANDOFF_OPTIONS,
  REFERRAL_SIZE_OPTIONS,
  REFERRAL_LEAD_STATUSES,
  isReferralCategory,
  optionLabel,
  referralCategoryLabel,
  referralPhotoTips,
  type ReferralLeadStatus,
} from "../../src/store/lib/referralTypes.js";

// Emails for /api/referral-leads and /api/referral-lead-photos. Same trust
// model as sellSubmissionEmails: every function takes only ids and loads
// everything from the database server-side, and sendTrackedEmail's
// idempotency key means a retried request can never send an email twice.
// Callers treat failures as best-effort.

/** Photo links in the staff email are signed (the bucket is private) and expire. */
export const REFERRAL_PHOTO_LINK_DAYS = 7;

type Result = SendEmailResult | { status: "skipped"; reason: string };

/**
 * "/add-photos?r=<lead id>&t=<token>": the seller's link for adding photos to
 * this request. Handed out only to the seller (the submit response and the
 * confirmation email). Null when guest tokens aren't configured.
 */
export function addPhotosPath(leadId: string): string | null {
  if (!guestTokensAvailable()) return null;
  const params = new URLSearchParams({ r: leadId, t: signGuestToken("partner_lead", leadId) });
  return `${ADD_PHOTOS_PATH}?${params.toString()}`;
}

async function signedPhotoUrls(paths: string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  const { data: signed } = await getSupabaseAdmin()
    .storage.from(SELL_PHOTOS_BUCKET)
    .createSignedUrls(paths, REFERRAL_PHOTO_LINK_DAYS * 24 * 60 * 60);
  return (signed ?? []).map((s) => s.signedUrl).filter((u): u is string => Boolean(u));
}

function photosLabel(n: number): string {
  return `${n} photo${n === 1 ? "" : "s"}`;
}

/** "Pokémon cards and video games & consoles" */
function categoriesLabel(categories: string[]): string {
  const labels = categories.map(referralCategoryLabel);
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

async function loadLead(leadId: string) {
  const { data, error } = await getSupabaseAdmin()
    .from("referral_leads")
    .select(
      "id, reference_number, categories, description, collection_size, handoff, first_name, last_name, email, phone, preferred_contact_method, location, photo_paths",
    )
    .eq("id", leadId)
    .single();
  return error ? null : data;
}

export async function sendReferralLeadAdminNotification(leadId: string): Promise<Result> {
  const lead = await loadLead(leadId);
  if (!lead) return { status: "skipped", reason: "lead-not-found" };

  const photoUrls = await signedPhotoUrls(lead.photo_paths);

  const data: ReferralLeadAdminEmailData = {
    referenceNumber: lead.reference_number,
    categoriesLabel: categoriesLabel(lead.categories),
    sellerName: [lead.first_name, lead.last_name].filter(Boolean).join(" "),
    email: lead.email,
    phone: lead.phone,
    preferredContact: optionLabel(REFERRAL_CONTACT_METHODS, lead.preferred_contact_method) ?? "Email",
    location: lead.location,
    sizeLabel: optionLabel(REFERRAL_SIZE_OPTIONS, lead.collection_size),
    handoffLabel: optionLabel(REFERRAL_HANDOFF_OPTIONS, lead.handoff === "not_sure" ? null : lead.handoff),
    description: lead.description,
    photoUrls,
    photoLinkDays: REFERRAL_PHOTO_LINK_DAYS,
    siteUrl: siteUrl(),
    logoUrl: logoUrl(),
    supportEmail: ServerEnv.replyTo(),
  };

  const photoCount = lead.photo_paths.length;
  await notifyStaff({
    key: `partner_lead:${lead.id}`,
    kind: "partner_lead",
    title: `New partner lead · ${data.categoriesLabel}`,
    body: [
      shortName(lead.first_name, lead.last_name),
      data.handoffLabel,
      photoCount ? photosLabel(photoCount) : "no photos yet",
      lead.location,
    ]
      .filter(Boolean)
      .join(" · "),
    url: `/admin_dashboard/partner-leads?lead=${lead.id}`,
    tag: `partner_lead:${lead.id}`,
  });

  return sendTrackedEmail({
    emailType: "referral_lead_admin_notification",
    idempotencyKey: `referral-lead-admin-notification-${lead.id}`,
    to: ServerEnv.sellLeadsNotificationEmail(),
    from: ServerEnv.fromOrders(),
    // Reply goes straight to the seller; forwarding goes to the partner.
    replyTo: lead.email,
    subject: referralLeadAdminSubject(data),
    react: React.createElement(ReferralLeadAdminNotification, data),
    text: referralLeadAdminText(data),
  });
}

export async function sendReferralLeadConfirmation(leadId: string): Promise<Result> {
  const lead = await loadLead(leadId);
  if (!lead) return { status: "skipped", reason: "lead-not-found" };

  const data: ReferralLeadConfirmationData = {
    firstName: lead.first_name,
    referenceNumber: lead.reference_number,
    categoriesLabel: categoriesLabel(lead.categories),
    preferredContact: optionLabel(REFERRAL_CONTACT_METHODS, lead.preferred_contact_method) ?? "Email",
    photoCount: lead.photo_paths.length,
    addPhotosUrl: absoluteAddPhotosUrl(lead.id),
    siteUrl: siteUrl(),
    logoUrl: logoUrl(),
    supportEmail: ServerEnv.replyTo(),
  };

  return sendTrackedEmail({
    emailType: "referral_lead_confirmation",
    idempotencyKey: `referral-lead-confirmation-${lead.id}`,
    to: lead.email,
    from: ServerEnv.fromOrders(),
    replyTo: ServerEnv.replyTo(),
    subject: referralLeadConfirmationSubject(data),
    react: React.createElement(ReferralLeadConfirmation, data),
    text: referralLeadConfirmationText(data),
  });
}

function absoluteAddPhotosUrl(leadId: string): string | null {
  const path = addPhotosPath(leadId);
  return path ? `${siteUrl()}${path}` : null;
}

/**
 * Asks the seller for more photos, with their add-photos link: sent when
 * staff mark a partner lead "Needs more photos". The idempotency key holds
 * the lead's photo count, so asking again only emails once they've added
 * photos since the last ask (re-picking the status by mistake doesn't).
 */
export async function sendReferralLeadPhotosRequest(leadId: string): Promise<Result> {
  const lead = await loadLead(leadId);
  if (!lead) return { status: "skipped", reason: "lead-not-found" };

  const data: ReferralLeadPhotosRequestData = {
    firstName: lead.first_name,
    referenceNumber: lead.reference_number,
    categoriesLabel: categoriesLabel(lead.categories),
    tips: referralPhotoTips(lead.categories.filter(isReferralCategory)),
    addPhotosUrl: absoluteAddPhotosUrl(lead.id),
    siteUrl: siteUrl(),
    logoUrl: logoUrl(),
    supportEmail: ServerEnv.replyTo(),
  };

  return sendTrackedEmail({
    emailType: "referral_lead_photos_request",
    idempotencyKey: `referral-lead-photos-request-${lead.id}-${lead.photo_paths.length}`,
    to: lead.email,
    from: ServerEnv.fromOrders(),
    replyTo: ServerEnv.replyTo(),
    subject: referralLeadPhotosRequestSubject(data),
    react: React.createElement(ReferralLeadPhotosRequest, data),
    text: referralLeadPhotosRequestText(data),
  });
}

/**
 * Tells staff a seller added photos to their request after sending it (push
 * + email with links to the new photos). If the lead is already with a
 * partner store, says so: the store doesn't have the new photos, and staff
 * decide what goes to stores. If the lead was waiting on photos ("Needs more
 * photos"), `returnedTo` is the status it went back to. One email per batch.
 */
export async function sendReferralLeadPhotosAdded(
  leadId: string,
  addedPaths: string[],
  opts: { returnedTo?: ReferralLeadStatus | null } = {},
): Promise<Result> {
  if (addedPaths.length === 0) return { status: "skipped", reason: "no-photos" };
  const lead = await loadLead(leadId);
  if (!lead) return { status: "skipped", reason: "lead-not-found" };

  const db = getSupabaseAdmin();
  let storeName: string | null = null;
  const { data: referral } = await db
    .from("partner_referrals")
    .select("partner_id, outcome")
    .eq("referral_lead_id", lead.id)
    .order("sent_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (referral && referral.outcome === "pending") {
    const { data: partner } = await db
      .from("partners")
      .select("business_name")
      .eq("id", referral.partner_id)
      .maybeSingle();
    storeName = partner?.business_name ?? null;
  }

  const batch = crypto.createHash("sha256").update([...addedPaths].sort().join("\n")).digest("hex").slice(0, 16);
  const leadUrl = `${siteUrl()}/admin_dashboard/partner-leads?lead=${lead.id}`;
  const data: ReferralLeadPhotosAddedData = {
    referenceNumber: lead.reference_number,
    categoriesLabel: categoriesLabel(lead.categories),
    sellerName: [lead.first_name, lead.last_name].filter(Boolean).join(" "),
    addedCount: addedPaths.length,
    totalCount: lead.photo_paths.length,
    storeName,
    returnedTo: opts.returnedTo ? (optionLabel(REFERRAL_LEAD_STATUSES, opts.returnedTo) ?? opts.returnedTo) : null,
    photoUrls: await signedPhotoUrls(addedPaths),
    photoLinkDays: REFERRAL_PHOTO_LINK_DAYS,
    leadUrl,
    siteUrl: siteUrl(),
    logoUrl: logoUrl(),
    supportEmail: ServerEnv.replyTo(),
  };

  await notifyStaff({
    key: `partner_lead_photos:${lead.id}:${batch}`,
    kind: "partner_lead",
    title: referralLeadPhotosAddedSubject(data),
    body: [
      shortName(lead.first_name, lead.last_name),
      `${photosLabel(data.totalCount)} in all`,
      data.returnedTo ? `back to ${data.returnedTo}` : null,
      storeName ? `already with ${storeName} — send them on` : null,
    ]
      .filter(Boolean)
      .join(" · "),
    url: `/admin_dashboard/partner-leads?lead=${lead.id}`,
    tag: `partner_lead:${lead.id}`,
  });

  return sendTrackedEmail({
    emailType: "referral_lead_photos_added",
    idempotencyKey: `referral-lead-photos-added-${lead.id}-${batch}`,
    to: ServerEnv.sellLeadsNotificationEmail(),
    from: ServerEnv.fromOrders(),
    replyTo: lead.email,
    subject: referralLeadPhotosAddedSubject(data),
    react: React.createElement(ReferralLeadPhotosAdded, data),
    text: referralLeadPhotosAddedText(data),
  });
}
