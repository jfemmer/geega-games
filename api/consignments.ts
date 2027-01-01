import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getSupabaseAdmin } from "./_lib/supabaseAdmin.js";
import { HttpError, methodNotAllowed, readJsonBody, sendJson } from "./_lib/http.js";
import { checkRateLimit, getClientIp } from "./_lib/rateLimit.js";
import {
  consignmentDbError,
  finalizeSignedCopy,
  hashInviteToken,
  isWellFormedToken,
  maskEmail,
  requireConsignmentCustomer,
  type Customer,
  sendInsuranceChangeEmail,
  signedPdfLink,
} from "./_lib/consignments.js";
import { notifyStaffOfMinimums, type MinimumsSet } from "./_lib/consignmentMinimums.js";
import { notifyStaffOfChannelChange, sendChannelChangeEmail, type ChannelChange } from "./_lib/consignmentChannels.js";
import { ACKNOWLEDGMENTS, DECLINE_INSURANCE_ACK, channelApprovalText, consignmentLabel } from "../src/store/lib/consignmentAgreement.js";
import { MAX_MINIMUM_CENTS } from "../src/store/lib/consignmentMinimums.js";
import { CONSIGNMENT_CHANNELS } from "../src/store/lib/consignmentMath.js";

// Consignors' side of consignment agreements. Every call needs a signed-in
// account.
//
//   GET  ?view=invite&t=<secret>      the agreement behind an invitation link,
//                                     for the invited email's account only
//   GET  ?view=invite&a=<id>          the same, opened from the consignor's
//                                     account (their own consignment only)
//   POST { action: "sign", t | agreementId, ... }
//                                     sign it (consignment_sign_agreement),
//                                     then make, store and email the PDF. An
//                                     updated agreement (they already signed)
//                                     says what changed and replaces the old
//                                     one when signed (Section 8.5)
//   POST { action: "insurance",       switch a signed consignment between
//          consignmentId,             Option A (insure) and Option B (decline,
//          additionalInsurance,       which needs acceptRisk: true), then
//          acceptRisk }               email a confirmation of the change
//   POST { action: "channel",         turn a sales channel off (never the
//          consignmentId, channel,    last one) or back on (approve: true),
//          on, approve }              then email a record and tell staff
//   POST { action: "minimums",        set or change minimum prices (per card,
//          consignmentId,             before fees) for graded cards, then
//          prices: [{ lotId,          tell staff they can list them
//          minPriceCents }] }
//   GET  ?view=pdf&agreement=<id>     a five-minute link to the consignor's
//                                     own signed PDF
//
// The consignor's list of consignments comes straight from my_consignments()
// in the browser (it only ever returns their own).

const MAX_BODY = 16 * 1024;

type Admin = ReturnType<typeof getSupabaseAdmin>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AGREEMENT_COLUMNS = "id, consignment_id, version_id, status, rendered_md, rendered_sha256, terms_snapshot, invited_email, invite_expires_at, signed_at";

async function agreementForToken(admin: Admin, token: unknown) {
  if (!isWellFormedToken(token)) throw new HttpError(404, "That link isn't valid. Use the newest link in your email from Geega Games.");
  const { data, error } = await admin.from("consignment_agreements").select(AGREEMENT_COLUMNS).eq("invite_token_hash", hashInviteToken(token)).maybeSingle();
  if (error) throw new HttpError(500, "Could not open the agreement.");
  if (!data) throw new HttpError(404, "That link isn't valid. Use the newest link in your email from Geega Games.");
  return data;
}

/**
 * An agreement opened from the consignor's account rather than the emailed
 * link: only for a consignment already tied to this account (so, someone who
 * has signed before), and someone else's looks the same as none.
 */
async function agreementForAccount(admin: Admin, id: unknown, customer: Customer) {
  const missing = new HttpError(404, "That agreement isn't there. Open the newest one from your account.");
  if (typeof id !== "string" || !UUID_RE.test(id)) throw missing;
  const { data, error } = await admin.from("consignment_agreements").select(AGREEMENT_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new HttpError(500, "Could not open the agreement.");
  if (!data) throw missing;
  const { data: c } = await admin.from("consignments").select("consignor_id").eq("id", data.consignment_id).single();
  const { data: p } = await admin.from("consignors").select("user_id").eq("id", c!.consignor_id).single();
  if (!p?.user_id || p.user_id !== customer.userId) throw missing;
  return data;
}

function openAgreement(admin: Admin, source: { t?: unknown; a?: unknown }, customer: Customer) {
  return source.a !== undefined && source.a !== null && source.a !== "" ? agreementForAccount(admin, source.a, customer) : agreementForToken(admin, source.t);
}

/** The agreement in force for a consignment, if it has been signed. */
async function agreementInForce(admin: Admin, consignmentId: string) {
  const { data } = await admin
    .from("consignment_agreements")
    .select("id, version_id, signed_at")
    .eq("consignment_id", consignmentId)
    .eq("status", "signed")
    .is("superseded_at", null)
    .maybeSingle();
  return data;
}

async function viewInvite(admin: Admin, req: VercelRequest) {
  const customer = await requireConsignmentCustomer(req, admin);
  const a = await openAgreement(admin, { t: req.query.t, a: req.query.a }, customer);
  if (a.invited_email !== customer.email) {
    throw new HttpError(
      403,
      `This agreement was sent to ${maskEmail(a.invited_email)}. Sign in with that email address to open it.`,
    );
  }
  const { data: c } = await admin.from("consignments").select("consignment_number, consignor_id").eq("id", a.consignment_id).single();
  const { data: p } = await admin.from("consignors").select("legal_name, user_id").eq("id", c!.consignor_id).single();
  if (p?.user_id && p.user_id !== customer.userId) throw new HttpError(403, "This consignment belongs to a different account.");
  const { data: v } = await admin.from("consignment_agreement_versions").select("version_number, title, change_summary").eq("id", a.version_id).single();
  const label = consignmentLabel(c!.consignment_number);

  if (a.status === "void") throw new HttpError(410, "This invitation was replaced or cancelled. Use the newest link Geega Games sent you.");
  if (a.status === "signed") {
    return { status: "signed", consignmentLabel: label, signedAt: a.signed_at, agreementId: a.id };
  }
  if (new Date(a.invite_expires_at).getTime() <= Date.now()) {
    throw new HttpError(410, "This invitation has expired. Ask Geega Games to send you a new one.");
  }
  // Already signed an earlier agreement: this one is an update (Section 8.5).
  const inForce = await agreementInForce(admin, a.consignment_id);
  let revision = null;
  if (inForce) {
    const [{ data: signedVersion }, { data: elections }] = await Promise.all([
      admin.from("consignment_agreement_versions").select("version_number").eq("id", inForce.version_id).maybeSingle(),
      admin.rpc("consignment_current_elections", { p_consignment_id: a.consignment_id }),
    ]);
    revision = {
      signedVersionNumber: signedVersion?.version_number ?? null,
      signedAt: inForce.signed_at,
      changeSummary: v?.change_summary ?? null,
      current: elections ?? null,
    };
  }
  return {
    revision,
    status: "pending",
    agreementId: a.id,
    consignmentLabel: label,
    consignorName: p?.legal_name ?? "",
    versionNumber: v?.version_number ?? null,
    title: v?.title ?? "Consignment Agreement",
    renderedMd: a.rendered_md,
    agreementSha256: a.rendered_sha256,
    terms: a.terms_snapshot,
    expiresAt: a.invite_expires_at,
  };
}

function readBool(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

async function sign(admin: Admin, req: VercelRequest) {
  const ip = getClientIp(req);
  const limit = checkRateLimit("consignment-sign", ip, 10, 10 * 60_000);
  if (!limit.allowed) throw new HttpError(429, "Too many tries. Wait a few minutes, then try again.");
  const customer = await requireConsignmentCustomer(req, admin);
  const body = await readJsonBody(req, MAX_BODY);
  const a = await openAgreement(admin, { t: body.t, a: body.agreementId }, customer);
  const revision = Boolean(await agreementInForce(admin, a.consignment_id));

  const ackIn = (body.acknowledgments ?? {}) as Record<string, unknown>;
  const acknowledgments: Record<string, boolean> = Object.fromEntries(ACKNOWLEDGMENTS.map((x) => [x.key, ackIn[x.key] === true]));
  // Only sent when declining insurance; the database requires it then.
  if (ackIn[DECLINE_INSURANCE_ACK.key] === true) acknowledgments[DECLINE_INSURANCE_ACK.key] = true;
  const chIn = (body.channels ?? {}) as Record<string, unknown>;
  const channels = Object.fromEntries(CONSIGNMENT_CHANNELS.map((c) => [c, readBool(chIn[c])]));
  const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : "");

  const { data: signatureId, error } = await admin.rpc("consignment_sign_agreement", {
    p_agreement_id: a.id,
    p_user_id: customer.userId,
    p_signer_email: customer.email,
    p_legal_name: text(body.legalName),
    p_typed_signature: text(body.typedSignature),
    p_acknowledgments: acknowledgments,
    p_channels: channels,
    p_additional_insurance: readBool(body.additionalInsurance) as boolean,
    p_agreement_sha256: typeof body.agreementSha256 === "string" ? body.agreementSha256 : "",
    p_ip: ip.slice(0, 100),
    p_user_agent: String(req.headers["user-agent"] ?? "").slice(0, 400),
  });
  if (error || !signatureId) throw consignmentDbError(error, "Could not record your signature. Try again.");

  // The signature stands even if the PDF or email hits a snag: staff can
  // make the copy again from the admin, and it's retried on download.
  let pdfReady = true;
  try {
    await finalizeSignedCopy(admin, signatureId as string);
  } catch (e) {
    pdfReady = false;
    console.error("[consignments] signed copy failed", signatureId, e);
  }
  return { ok: true, agreementId: a.id, pdfReady, revision };
}

async function setInsurance(admin: Admin, req: VercelRequest) {
  const ip = getClientIp(req);
  const limit = checkRateLimit("consignment-insurance", ip, 20, 10 * 60_000);
  if (!limit.allowed) throw new HttpError(429, "Too many changes. Wait a few minutes, then try again.");
  const customer = await requireConsignmentCustomer(req, admin);
  const body = await readJsonBody(req, MAX_BODY);
  const consignmentId = typeof body.consignmentId === "string" ? body.consignmentId : "";
  if (!UUID_RE.test(consignmentId)) throw new HttpError(400, "Choose a consignment.");
  const additionalInsurance = readBool(body.additionalInsurance);
  if (additionalInsurance === null) throw new HttpError(400, "Choose whether to approve additional shipping insurance.");
  if (!additionalInsurance && body.acceptRisk !== true) {
    throw new HttpError(400, "Confirm that you accept the risk of declining additional insurance.");
  }

  const { data, error } = await admin.rpc("consignment_set_insurance_election", {
    p_consignment_id: consignmentId,
    p_user_id: customer.userId,
    p_email: customer.email,
    p_additional_insurance: additionalInsurance,
    // The exact wording the consignor confirmed, from our copy rather than theirs.
    p_risk_acknowledgment: additionalInsurance ? null : DECLINE_INSURANCE_ACK.label,
  });
  if (error || !data) throw consignmentDbError(error, "Could not save your insurance choice. Try again.");
  const result = data as { changed: boolean; additionalInsurance: boolean; recordedAt?: string };

  // The change stands even if the confirmation email doesn't go out.
  let emailed = false;
  if (result.changed) {
    try {
      emailed = await sendInsuranceChangeEmail(admin, {
        consignmentId,
        to: customer.email,
        additionalInsurance: result.additionalInsurance,
        recordedAt: result.recordedAt ?? new Date().toISOString(),
      });
    } catch (e) {
      console.error("[consignments] insurance change email failed", consignmentId, e);
    }
  }
  return { ok: true, changed: result.changed, additionalInsurance: result.additionalInsurance, emailed };
}

async function setChannel(admin: Admin, req: VercelRequest) {
  const ip = getClientIp(req);
  const limit = checkRateLimit("consignment-channel", ip, 20, 10 * 60_000);
  if (!limit.allowed) throw new HttpError(429, "Too many changes. Wait a few minutes, then try again.");
  const customer = await requireConsignmentCustomer(req, admin);
  const body = await readJsonBody(req, MAX_BODY);
  const consignmentId = typeof body.consignmentId === "string" ? body.consignmentId : "";
  if (!UUID_RE.test(consignmentId)) throw new HttpError(400, "Choose a consignment.");
  const channel = CONSIGNMENT_CHANNELS.find((c) => c === body.channel);
  if (!channel) throw new HttpError(400, "Choose a sales channel.");
  const on = readBool(body.on);
  if (on === null) throw new HttpError(400, "Choose whether to turn the channel on or off.");
  if (on && body.approve !== true) throw new HttpError(400, "Confirm that you approve sales there, with its fees.");
  // Our wording of their approval, never text from the browser.
  const approval = on ? channelApprovalText(channel) : null;

  const { data, error } = await admin.rpc("consignment_set_channel", {
    p_consignment_id: consignmentId,
    p_user_id: customer.userId,
    p_email: customer.email,
    p_channel: channel,
    p_authorized: on,
    p_approval: approval as string,
  });
  if (error || !data) throw consignmentDbError(error, "Could not change that channel. Try again.");
  const change = data as unknown as ChannelChange;

  // The change stands even if the email or the staff notice doesn't go out.
  let emailed = false;
  if (change.changed) {
    try {
      emailed = await sendChannelChangeEmail(change, customer.email, approval);
    } catch (e) {
      console.error("[consignments] channel change email failed", consignmentId, e);
    }
    try {
      await notifyStaffOfChannelChange(change);
    } catch (e) {
      console.error("[consignments] channel change staff notice failed", consignmentId, e);
    }
  }
  return {
    ok: true,
    changed: change.changed,
    channel: change.channel,
    on: change.authorized,
    channels: change.channels ?? null,
    websiteCopiesRemoved: change.websiteCopiesRemoved ?? 0,
    emailed,
  };
}

async function setMinimums(admin: Admin, req: VercelRequest) {
  const ip = getClientIp(req);
  const limit = checkRateLimit("consignment-minimums", ip, 30, 10 * 60_000);
  if (!limit.allowed) throw new HttpError(429, "Too many changes. Wait a few minutes, then try again.");
  const customer = await requireConsignmentCustomer(req, admin);
  const body = await readJsonBody(req, 128 * 1024);
  const consignmentId = typeof body.consignmentId === "string" ? body.consignmentId : "";
  if (!UUID_RE.test(consignmentId)) throw new HttpError(400, "Choose a consignment.");
  const raw = Array.isArray(body.prices) ? body.prices : [];
  if (raw.length === 0 || raw.length > 1000) throw new HttpError(400, "Enter at least one minimum price.");
  const prices = raw.map((item) => {
    const r = (item ?? {}) as Record<string, unknown>;
    const lotId = typeof r.lotId === "string" ? r.lotId : "";
    const cents = r.minPriceCents;
    if (!UUID_RE.test(lotId)) throw new HttpError(400, "Choose a card.");
    if (typeof cents !== "number" || !Number.isInteger(cents) || cents < 1 || cents > MAX_MINIMUM_CENTS) {
      throw new HttpError(400, "Each minimum must be a dollar amount from $0.01 to $1,000,000.");
    }
    return { lotId, minPriceCents: cents };
  });
  if (new Set(prices.map((p) => p.lotId)).size !== prices.length) throw new HttpError(400, "Each card can have one minimum.");

  const { data, error } = await admin.rpc("consignment_set_min_prices", {
    p_consignment_id: consignmentId,
    p_user_id: customer.userId,
    p_email: customer.email,
    p_prices: prices,
  });
  if (error || !data) throw consignmentDbError(error, "Could not save your minimum prices. Try again.");
  const result = data as unknown as MinimumsSet;
  // Staff hear about it so the cards get listed; the minimums stand either way.
  try {
    await notifyStaffOfMinimums(result);
  } catch (e) {
    console.error("[consignments] minimums staff notice failed", consignmentId, e);
  }
  return { ok: true, updated: result.updated, stillWaiting: result.stillWaiting };
}

async function pdfLink(admin: Admin, req: VercelRequest) {
  const customer = await requireConsignmentCustomer(req, admin);
  const agreementId = String(req.query.agreement ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(agreementId)) throw new HttpError(400, "Choose an agreement.");
  const { data: s } = await admin
    .from("consignment_signatures")
    .select("id, user_id, consignment_id, pdf_path")
    .eq("agreement_id", agreementId)
    .maybeSingle();
  // Someone else's agreement looks the same as none.
  if (!s || s.user_id !== customer.userId) throw new HttpError(404, "That agreement isn't there.");
  let path = s.pdf_path;
  if (!path) {
    await finalizeSignedCopy(admin, s.id);
    const { data: again } = await admin.from("consignment_signatures").select("pdf_path").eq("id", s.id).single();
    path = again?.pdf_path ?? null;
  }
  if (!path) throw new HttpError(503, "Your signed copy is still being prepared. Try again in a minute.");
  const { data: c } = await admin.from("consignments").select("consignment_number").eq("id", s.consignment_id).single();
  return { url: await signedPdfLink(admin, path, consignmentLabel(c!.consignment_number)) };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!["GET", "POST"].includes(req.method ?? "")) return methodNotAllowed(res, ["GET", "POST"]);
  res.setHeader("Cache-Control", "no-store");
  try {
    const admin = getSupabaseAdmin();
    if (req.method === "GET") {
      const view = String(req.query.view ?? "");
      if (view === "invite") return sendJson(res, 200, await viewInvite(admin, req));
      if (view === "pdf") return sendJson(res, 200, await pdfLink(admin, req));
      throw new HttpError(400, "Unknown view.");
    }
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
    if (body.action === "insurance") return sendJson(res, 200, await setInsurance(admin, req));
    if (body.action === "minimums") return sendJson(res, 200, await setMinimums(admin, req));
    if (body.action === "channel") return sendJson(res, 200, await setChannel(admin, req));
    if (body.action !== undefined && body.action !== "sign") throw new HttpError(400, "Unknown action.");
    return sendJson(res, 200, await sign(admin, req));
  } catch (err) {
    if (err instanceof HttpError) return sendJson(res, err.status, { ok: false, message: err.message });
    console.error("[consignments] unexpected", err);
    return sendJson(res, 500, { ok: false, message: "Something went wrong. Try again." });
  }
}
