import * as React from "react";
import { createHash, randomBytes } from "node:crypto";
import type { VercelRequest } from "@vercel/node";
import { getSupabaseAdmin } from "./supabaseAdmin.js";
import { HttpError } from "./http.js";
import { ServerEnv } from "./env.js";
import { logoUrl, siteUrl } from "./assets.js";
import { sendTrackedEmail } from "./emailService.js";
import { buildSignedAgreementPdf } from "./consignmentPdf.js";
import {
  ConsignmentInsuranceChanged,
  ConsignmentInvite,
  ConsignmentSigned,
  consignmentInsuranceChangedText,
  consignmentInviteText,
  consignmentSignedText,
  type ConsignmentInsuranceChangedData,
  type ConsignmentInviteData,
} from "./emails/ConsignmentEmails.js";
import { DECLINE_INSURANCE_ACK, consignmentLabel, renderAgreement, type AgreementTerms } from "../../src/store/lib/consignmentAgreement.js";
import { formatCents } from "../../src/store/lib/money.js";
import { parseEstimatorConfig } from "../../src/store/lib/consignmentConfig.js";
import type { ConsignmentChannel } from "../../src/store/lib/consignmentMath.js";

// Server side of consignment agreements: rendering an invitation from the
// rates in force, the invitation link's secret, the signed PDF (made once,
// stored privately, emailed), and short-lived download links.

type Admin = ReturnType<typeof getSupabaseAdmin>;

export const AGREEMENT_BUCKET = "consignment-agreements";
export const INVITE_DAYS = 14;
const PDF_LINK_SECONDS = 5 * 60;

/** Database error codes from the consignment functions, as HTTP statuses. */
export function consignmentDbError(error: { code?: string; message?: string } | null, fallback: string): HttpError {
  const code = error?.code ?? "";
  const message = error?.message ?? fallback;
  if (/^GC0(3[0-9]|2[0-9])$/.test(code)) {
    const status = code === "GC030" ? 404 : code === "GC036" ? 403 : code === "GC038" || code === "GC039" ? 400 : 409;
    return new HttpError(status, message);
  }
  return new HttpError(500, fallback);
}

// ---------------------------------------------------------------- the link's secret

/** A fresh invitation secret and its hash. Only the hash is stored. */
export function newInviteToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashInviteToken(token) };
}

export function hashInviteToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isWellFormedToken(token: unknown): token is string {
  return typeof token === "string" && /^[A-Za-z0-9_-]{40,60}$/.test(token);
}

export const signUrl = (token: string) => `${siteUrl()}/consign/sign?t=${encodeURIComponent(token)}`;

// ---------------------------------------------------------------- the signed-in customer

export interface Customer {
  userId: string;
  email: string;
}

/** The signed-in customer with a confirmed email, or 401. */
export async function requireConsignmentCustomer(req: VercelRequest, admin: Admin = getSupabaseAdmin()): Promise<Customer> {
  const header = String(req.headers.authorization ?? "");
  const token = header.replace(/^Bearer\s+/i, "").trim();
  if (!token || token === header) throw new HttpError(401, "Sign in to open your consignment agreement.");
  const { data, error } = await admin.auth.getUser(token);
  const user = data?.user;
  if (error || !user) throw new HttpError(401, "Your session ended. Sign in again.");
  if ((user as { is_anonymous?: boolean }).is_anonymous || !user.email) throw new HttpError(401, "Sign in to your account to continue.");
  return { userId: user.id, email: user.email.toLowerCase() };
}

/** "p***@example.com", so a wrong account sees where the invite went without the full address. */
export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  return `${local.slice(0, 1)}***@${domain}`;
}

// ---------------------------------------------------------------- terms

/** The rates and terms in force now, as recorded with a new agreement. */
export async function currentAgreementTerms(admin: Admin): Promise<AgreementTerms> {
  const { data, error } = await admin.rpc("consignment_estimator_settings");
  if (error) throw new HttpError(500, "Could not load the consignment rates.");
  const config = parseEstimatorConfig(data);
  if (!config || Object.keys(config.channels).length === 0) {
    throw new HttpError(409, "Set up the consignment rates (Admin > Consignments > Settings) before sending an agreement.");
  }
  const raw = data as { channels?: Record<string, { effectiveFrom?: string; sourceNote?: string | null }>; settings?: { payoutMethods?: unknown } };
  const channels: AgreementTerms["channels"] = {};
  for (const [c, s] of Object.entries(config.channels) as [ConsignmentChannel, NonNullable<(typeof config.channels)[ConsignmentChannel]>][]) {
    channels[c] = { ...s, effectiveFrom: raw.channels?.[c]?.effectiveFrom ?? null, sourceNote: raw.channels?.[c]?.sourceNote ?? null };
  }
  const payoutMethods = Array.isArray(raw.settings?.payoutMethods) ? (raw.settings!.payoutMethods as unknown[]).filter((m): m is string => typeof m === "string") : [];
  return {
    capturedAt: new Date().toISOString(),
    channels,
    commissionTiers: [...config.commissionTiers],
    insurance: {
      service: config.insuranceService,
      includedCoverageCents: config.insurance.includedCoverageCents,
      effectiveFrom: config.effectiveFrom.insurance,
    },
    minCardValueCents: (data as { settings?: { minCardValueCents?: number } }).settings?.minCardValueCents ?? 0,
    initialTermDays: config.initialTermDays,
    inspectionDays: config.inspectionDays,
    payoutMethods: payoutMethods.length ? payoutMethods : ["check"],
    supportEmail: ServerEnv.replyTo(),
  };
}

// ---------------------------------------------------------------- inviting

export interface InvitationResult {
  agreementId: string;
  emailed: boolean;
  /** The link, for staff to copy when the email didn't go out. */
  signUrl: string;
  /** An updated agreement for a consignor who already signed. */
  revision: boolean;
}

/** JSON with object keys sorted, so two term snapshots compare by content. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Whether two term snapshots are the same rates and terms (when they were captured aside). */
export function sameTerms(a: unknown, b: unknown): boolean {
  const strip = (t: unknown) => {
    const { capturedAt: _ignored, ...rest } = (t ?? {}) as Record<string, unknown>;
    return rest;
  };
  return canonical(strip(a)) === canonical(strip(b));
}

/**
 * Send the published agreement to a consignment's consignor: render it with
 * today's rates, freeze it (consignment_create_invitation voids any earlier
 * open invitation) and email the link. A consignor who already signed gets
 * it as an updated agreement (Section 8.5): only when the version or the
 * rates differ from what they signed, and their agreement stays in force
 * until they sign the new one.
 */
export async function sendInvitation(admin: Admin, consignmentId: string, actor: string | null): Promise<InvitationResult> {
  const { data: c, error: cErr } = await admin
    .from("consignments")
    .select("id, consignment_number, status, consignor_id")
    .eq("id", consignmentId)
    .maybeSingle();
  if (cErr) throw new HttpError(500, "Could not load that consignment.");
  if (!c) throw new HttpError(404, "That consignment isn't there.");
  const { data: p, error: pErr } = await admin.from("consignors").select("legal_name, email").eq("id", c.consignor_id).single();
  if (pErr || !p) throw new HttpError(500, "Could not load the consignor.");
  const { data: v, error: vErr } = await admin
    .from("consignment_agreement_versions")
    .select("id, version_number, body_md, change_summary")
    .eq("status", "published")
    .maybeSingle();
  if (vErr) throw new HttpError(500, "Could not load the agreement.");
  if (!v) throw new HttpError(409, "Publish the consignment agreement (Admin > Consignments > Agreement) before sending it.");

  const terms = await currentAgreementTerms(admin);
  const { data: inForce, error: fErr } = await admin
    .from("consignment_agreements")
    .select("id, version_id, terms_snapshot")
    .eq("consignment_id", c.id)
    .eq("status", "signed")
    .is("superseded_at", null)
    .maybeSingle();
  if (fErr) throw new HttpError(500, "Could not load the signed agreement.");
  let revision: ConsignmentInviteData["revision"];
  if (inForce) {
    if (inForce.version_id === v.id && sameTerms(inForce.terms_snapshot, terms)) {
      throw new HttpError(409, "Nothing has changed since they signed: it's the same agreement version with the same rates, so there's nothing new to sign.");
    }
    const { data: signedVersion } = await admin.from("consignment_agreement_versions").select("version_number").eq("id", inForce.version_id).maybeSingle();
    revision = { changeSummary: v.change_summary ?? null, signedVersion: signedVersion?.version_number ?? null, newVersion: v.version_number };
  }
  let rendered: string;
  try {
    rendered = renderAgreement(v.body_md, {
      versionNumber: v.version_number,
      consignmentNumber: c.consignment_number,
      consignorName: p.legal_name,
      terms,
    });
  } catch (e) {
    throw new HttpError(409, e instanceof Error ? e.message : "The agreement couldn't be filled in.");
  }

  const { token, hash } = newInviteToken();
  const expires = new Date(Date.now() + INVITE_DAYS * 86_400_000);
  const { data: agreementId, error } = await admin.rpc("consignment_create_invitation", {
    p_consignment_id: c.id,
    p_version_id: v.id,
    p_rendered_md: rendered,
    p_terms_snapshot: terms as unknown as never,
    p_invited_email: p.email,
    p_token_hash: hash,
    p_expires_at: expires.toISOString(),
    p_actor: actor ?? "staff",
  });
  if (error || !agreementId) throw consignmentDbError(error, "Could not create the invitation.");

  const url = signUrl(token);
  const data = {
    siteUrl: siteUrl(),
    logoUrl: logoUrl(),
    supportEmail: ServerEnv.replyTo(),
    consignorName: p.legal_name,
    consignmentLabel: consignmentLabel(c.consignment_number),
    signUrl: url,
    expiresOn: expires.toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "long", day: "numeric", year: "numeric" }),
    revision,
  };
  const sent = await sendTrackedEmail({
    emailType: revision ? "consignment_invite_revision" : "consignment_invite",
    idempotencyKey: `consignment-invite-${agreementId as string}`,
    to: p.email,
    from: ServerEnv.fromOrders(),
    replyTo: ServerEnv.replyTo(),
    subject: revision
      ? `An updated consignment agreement for ${data.consignmentLabel} is ready to sign — Geega Games`
      : `Your consignment agreement ${data.consignmentLabel} is ready to sign — Geega Games`,
    react: React.createElement(ConsignmentInvite, data),
    text: consignmentInviteText(data),
  });
  const emailed = sent.status === "sent" || sent.status === "deduped";
  if (emailed) await admin.from("consignment_agreements").update({ last_emailed_at: new Date().toISOString() }).eq("id", agreementId as string);
  return { agreementId: agreementId as string, emailed, signUrl: url, revision: Boolean(revision) };
}

// ---------------------------------------------------------------- the signed copy

export interface SignedCopyResult {
  pdfSha256: string;
  emailed: boolean;
}

/**
 * Make (once), store and email the signed PDF for a signature. Safe to call
 * again: an existing PDF is reused, and the email is sent at most once.
 */
export async function finalizeSignedCopy(admin: Admin, signatureId: string, opts: { resendEmail?: boolean } = {}): Promise<SignedCopyResult> {
  const { data: s, error } = await admin.from("consignment_signatures").select("*").eq("id", signatureId).single();
  if (error || !s) throw new HttpError(404, "That signature isn't there.");
  const { data: a } = await admin.from("consignment_agreements").select("id, rendered_md, version_id").eq("id", s.agreement_id).single();
  const { data: v } = await admin.from("consignment_agreement_versions").select("version_number, title").eq("id", a!.version_id).single();
  const { data: c } = await admin.from("consignments").select("consignment_number").eq("id", s.consignment_id).single();
  if (!a || !v || !c) throw new HttpError(500, "Could not load the signed agreement.");

  let bytes: Uint8Array;
  let pdfSha256 = s.pdf_sha256 as string | null;
  if (s.pdf_path) {
    const { data: blob, error: dlErr } = await admin.storage.from(AGREEMENT_BUCKET).download(s.pdf_path);
    if (dlErr || !blob) throw new HttpError(500, "Could not load the signed PDF.");
    bytes = new Uint8Array(await blob.arrayBuffer());
  } else {
    bytes = await buildSignedAgreementPdf({
      consignmentNumber: c.consignment_number,
      versionNumber: v.version_number,
      title: v.title,
      renderedMd: a.rendered_md,
      agreementSha256: s.agreement_sha256,
      recordSha256: s.record_sha256,
      legalName: s.legal_name,
      typedSignature: s.typed_signature,
      email: s.signer_email,
      userId: s.user_id,
      signedAt: s.signed_at,
      ip: s.ip,
      userAgent: s.user_agent,
      channels: s.channels as Record<ConsignmentChannel, boolean>,
      additionalInsurance: s.additional_insurance,
      acknowledgments: (s.acknowledgments ?? {}) as Record<string, boolean>,
    });
    pdfSha256 = createHash("sha256").update(bytes).digest("hex");
    const path = `${s.consignment_id}/${s.agreement_id}.pdf`;
    const { error: upErr } = await admin.storage.from(AGREEMENT_BUCKET).upload(path, Buffer.from(bytes), {
      contentType: "application/pdf",
      upsert: false,
    });
    if (upErr && !/exists/i.test(upErr.message)) throw new HttpError(500, "Could not store the signed PDF.");
    const { error: saveErr } = await admin
      .from("consignment_signatures")
      .update({ pdf_path: path, pdf_sha256: pdfSha256, pdf_generated_at: new Date().toISOString() })
      .eq("id", s.id)
      .is("pdf_path", null);
    if (saveErr) throw new HttpError(500, "Could not record the signed PDF.");
  }

  if (s.emailed_at && !opts.resendEmail) return { pdfSha256: pdfSha256!, emailed: true };
  const label = consignmentLabel(c.consignment_number);
  // Signing this agreement replaced an earlier one: an updated agreement.
  const { count: replaced } = await admin
    .from("consignment_agreements")
    .select("id", { count: "exact", head: true })
    .eq("superseded_by", s.agreement_id);
  const data = {
    siteUrl: siteUrl(),
    logoUrl: logoUrl(),
    supportEmail: ServerEnv.replyTo(),
    consignorName: s.legal_name,
    consignmentLabel: label,
    signedAt: new Date(s.signed_at).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "long", timeStyle: "short" }),
    accountUrl: `${siteUrl()}/account/consignments`,
    pdfSha256: pdfSha256!,
    revision: (replaced ?? 0) > 0,
  };
  const sent = await sendTrackedEmail({
    emailType: "consignment_signed",
    idempotencyKey: opts.resendEmail ? `consignment-signed-${s.id}-${Date.now()}` : `consignment-signed-${s.id}`,
    to: s.signer_email,
    from: ServerEnv.fromOrders(),
    replyTo: ServerEnv.replyTo(),
    subject: `Your signed consignment agreement ${label} — Geega Games`,
    react: React.createElement(ConsignmentSigned, data),
    text: consignmentSignedText(data),
    attachments: [{ filename: `Geega-Games-Consignment-Agreement-${label}.pdf`, content: Buffer.from(bytes), contentType: "application/pdf" }],
  });
  const emailed = sent.status === "sent" || sent.status === "deduped";
  if (emailed && !s.emailed_at) await admin.from("consignment_signatures").update({ emailed_at: new Date().toISOString() }).eq("id", s.id);
  return { pdfSha256: pdfSha256!, emailed };
}

// ---------------------------------------------------------------- insurance changes

/**
 * Email the consignor a record of switching their insurance election in
 * their account. Returns whether it went out. The included coverage comes
 * from the terms they signed.
 */
export async function sendInsuranceChangeEmail(
  admin: Admin,
  change: { consignmentId: string; to: string; additionalInsurance: boolean; recordedAt: string },
): Promise<boolean> {
  const { data: c } = await admin.from("consignments").select("consignment_number, consignor_id").eq("id", change.consignmentId).single();
  if (!c) return false;
  const [{ data: p }, { data: a }] = await Promise.all([
    admin.from("consignors").select("legal_name").eq("id", c.consignor_id).single(),
    admin
      .from("consignment_agreements")
      .select("terms_snapshot")
      .eq("consignment_id", change.consignmentId)
      .eq("status", "signed")
      .is("superseded_at", null)
      .maybeSingle(),
  ]);
  const insurance = (a?.terms_snapshot as { insurance?: { service?: string; includedCoverageCents?: number } } | null)?.insurance;
  const label = consignmentLabel(c.consignment_number);
  const data: ConsignmentInsuranceChangedData = {
    siteUrl: siteUrl(),
    logoUrl: logoUrl(),
    supportEmail: ServerEnv.replyTo(),
    consignorName: p?.legal_name ?? "",
    consignmentLabel: label,
    additionalInsurance: change.additionalInsurance,
    changedAt: new Date(change.recordedAt).toLocaleString("en-US", { timeZone: "America/Chicago", dateStyle: "long", timeStyle: "short" }),
    service: insurance?.service || "the shipping service",
    includedCoverage: typeof insurance?.includedCoverageCents === "number" ? formatCents(insurance.includedCoverageCents) : "the included amount",
    riskAcknowledgment: DECLINE_INSURANCE_ACK.label,
    accountUrl: `${siteUrl()}/account/consignments`,
  };
  const sent = await sendTrackedEmail({
    emailType: "consignment_insurance_changed",
    idempotencyKey: `consignment-insurance-${change.consignmentId}-${change.recordedAt}`,
    to: change.to,
    from: ServerEnv.fromOrders(),
    replyTo: ServerEnv.replyTo(),
    subject: change.additionalInsurance
      ? `Shipping insurance is on for ${label} — Geega Games`
      : `You declined shipping insurance for ${label} — Geega Games`,
    react: React.createElement(ConsignmentInsuranceChanged, data),
    text: consignmentInsuranceChangedText(data),
  });
  return sent.status === "sent" || sent.status === "deduped";
}

/** A five-minute download link for a signed PDF. */
export async function signedPdfLink(admin: Admin, pdfPath: string, label: string): Promise<string> {
  const { data, error } = await admin.storage
    .from(AGREEMENT_BUCKET)
    .createSignedUrl(pdfPath, PDF_LINK_SECONDS, { download: `Geega-Games-Consignment-Agreement-${label}.pdf` });
  if (error || !data?.signedUrl) throw new HttpError(500, "Could not make a download link.");
  return data.signedUrl;
}
