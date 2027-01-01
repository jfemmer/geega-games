import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createFakeState, createFakeSupabase, fakeResponse, type FakeState } from "./helpers/fakeSupabase";
import { channelApprovalText } from "../src/store/lib/consignmentAgreement";

// Updated agreements and sales channels over the API.
//
// /api/consignments: an agreement can be opened and signed from the
// consignor's own account (a consignment tied to it) as well as by the
// emailed link; an updated agreement says what changed, the version they
// signed and their current choices; signing it emails the revision copy. A
// channel switch needs a valid channel, an on/off answer, and for "on" the
// consignor's approval, recorded in our wording; it emails a record and
// tells staff when listings must come down.
//
// /api/admin/consignments: sending to a consignor who already signed is an
// updated agreement (its own email, with what changed), and is refused when
// neither the version nor the rates changed.

beforeAll(() => {
  process.env.SUPABASE_URL = "https://x.invalid";
  process.env.SUPABASE_SECRET_KEY = "svc";
  process.env.PUBLIC_SITE_URL = "https://geega-games.com";
});

let state: FakeState = createFakeState();
vi.mock("../api/_lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => createFakeSupabase(state) }));

type Sent = { emailType: string; to: string; subject: string; text: string };
const sent: Sent[] = [];
vi.mock("../api/_lib/emailService.js", () => ({
  sendTrackedEmail: vi.fn(async (args: Sent) => {
    sent.push(args);
    return { status: "sent", resendEmailId: "re_1", deduped: false };
  }),
}));

const pushes: { key: string; kind: string; title: string; body: string; url: string }[] = [];
vi.mock("../api/_lib/staffPush.js", () => ({
  notifyStaff: vi.fn(async (n: { key: string; kind: string; title: string; body: string; url: string }) => {
    pushes.push(n);
    return { status: "sent", delivered: 1, failed: 0, removed: 0 };
  }),
}));

const { default: consignments } = await import("../api/consignments.ts");
const { default: adminConsignments } = await import("../api/admin/consignments.ts");

const PAT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const EVE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1";
const C1 = "c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1";
const OLD = "a0a0a0a0-a0a0-4a0a-8a0a-a0a0a0a0a0a0";
const NEW = "a2a2a2a2-a2a2-4a2a-8a2a-a2a2a2a2a2a2";
const V1ID = "b1b1b1b1-b1b1-4b1b-8b1b-b1b1b1b1b1b1";
const V2ID = "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2";
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const V1 = readFileSync(new URL("../docs/consignment-agreement-v1.md", import.meta.url), "utf8");
const RENDERED = "## 1. Parties\n\n" + "Updated consignment terms for Pat. ".repeat(10);
const ELECTIONS = { channels: { website: true, tcgplayer: false, ebay: true }, additionalInsurance: true };

async function call(handler: typeof consignments, req: Record<string, unknown>) {
  const res = fakeResponse();
  await handler({ headers: {}, query: {}, ...req } as never, res as never);
  return res as typeof res & { body: Record<string, unknown> & { message?: string } };
}
const as = (token: string | null, method: string, query: Record<string, string> = {}, body?: Record<string, unknown>) =>
  call(consignments, {
    method,
    query,
    body,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "x-forwarded-for": "203.0.113.9", "user-agent": "TestBrowser/1.0" },
  });
const asAdmin = (token: string, method: string, query: Record<string, string> = {}, body?: Record<string, unknown>) =>
  call(adminConsignments, { method, query, body, headers: { authorization: `Bearer ${token}` } });

beforeEach(() => {
  state = createFakeState();
  sent.length = 0;
  pushes.length = 0;
  state.sessions["pat-token"] = { id: PAT, email: "pat@x.com", app_metadata: {} };
  state.sessions["eve-token"] = { id: EVE, email: "eve@x.com", app_metadata: {} };
  state.sessions["staff-token"] = { id: "staff", email: "helper@example.com", app_metadata: { role: "staff" } };
  state.tables.consignors = [{ id: "p1", legal_name: "Pat Consignor", email: "pat@x.com", user_id: PAT }];
  state.tables.consignments = [{ id: C1, consignment_number: 1001, consignor_id: "p1", status: "active", signed_at: "2026-11-01T00:00:00Z" }];
  state.tables.consignment_agreement_versions = [
    { id: V1ID, version_number: 1, title: "Geega Games Consignment Agreement", status: "retired", body_md: V1, change_summary: null },
    { id: V2ID, version_number: 2, title: "Geega Games Consignment Agreement", status: "published", body_md: V1, change_summary: "Turn channels off in your account." },
  ];
  state.tables.consignment_agreements = [
    {
      id: OLD,
      consignment_id: C1,
      version_id: V1ID,
      status: "signed",
      rendered_md: "old text",
      rendered_sha256: sha("old text"),
      terms_snapshot: { capturedAt: "2026-11-01T00:00:00Z" },
      invited_email: "pat@x.com",
      invite_token_hash: "0".repeat(64),
      invite_expires_at: "2026-11-15T00:00:00Z",
      signed_at: "2026-11-01T00:00:00Z",
      superseded_at: null,
      superseded_by: null,
    },
    {
      id: NEW,
      consignment_id: C1,
      version_id: V2ID,
      status: "pending",
      rendered_md: RENDERED,
      rendered_sha256: sha(RENDERED),
      terms_snapshot: { capturedAt: "2026-12-31T00:00:00Z" },
      invited_email: "pat@x.com",
      invite_token_hash: "1".repeat(64),
      invite_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      signed_at: null,
      superseded_at: null,
      superseded_by: null,
    },
  ];
  state.tables.consignment_signatures = [];
  state.tables.email_deliveries = [];
  state.tables.admin_audit_log = [];
  state.rpc.consignment_current_elections = () => ({ data: ELECTIONS, error: null });
});

describe("opening an agreement from the account", () => {
  it("opens the consignor's own updated agreement, with what changed and their current choices", async () => {
    const res = await as("pat-token", "GET", { view: "invite", a: NEW });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      status: "pending",
      agreementId: NEW,
      versionNumber: 2,
      renderedMd: RENDERED,
      revision: { signedVersionNumber: 1, signedAt: "2026-11-01T00:00:00Z", changeSummary: "Turn channels off in your account.", current: ELECTIONS },
    });
  });

  it("looks the same as nothing for someone else, an unlinked consignor, or a malformed id", async () => {
    expect((await as("eve-token", "GET", { view: "invite", a: NEW })).statusCode).toBe(404);
    expect((await as("pat-token", "GET", { view: "invite", a: "not-a-uuid" })).statusCode).toBe(404);
    state.tables.consignors[0].user_id = null;
    const res = await as("pat-token", "GET", { view: "invite", a: NEW });
    expect(res.statusCode).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain("Updated consignment terms");
  });

  it("has no revision details for a first agreement", async () => {
    state.tables.consignment_agreements = state.tables.consignment_agreements.filter((a) => a.id === NEW);
    const res = await as("pat-token", "GET", { view: "invite", a: NEW });
    expect(res.body.revision).toBeNull();
  });
});

describe("signing an updated agreement", () => {
  it("signs by agreement id from the account, and emails the revision copy", async () => {
    let args: Record<string, unknown> = {};
    state.rpc.consignment_sign_agreement = (a) => {
      args = a;
      const old = state.tables.consignment_agreements.find((x) => x.id === OLD)!;
      Object.assign(old, { superseded_at: "2026-12-31T06:00:00Z", superseded_by: NEW });
      Object.assign(state.tables.consignment_agreements.find((x) => x.id === NEW)!, { status: "signed", signed_at: "2026-12-31T06:00:00Z" });
      state.tables.consignment_signatures.push({
        id: "s2", agreement_id: NEW, consignment_id: C1, consignor_id: "p1", user_id: PAT, signer_email: "pat@x.com",
        legal_name: "Pat Consignor", typed_signature: "Pat Consignor", channels: { website: true, tcgplayer: true, ebay: false },
        additional_insurance: true, acknowledgments: {}, agreement_sha256: sha(RENDERED), record_sha256: "b".repeat(64),
        signed_at: "2026-12-31T06:00:00Z", ip: "203.0.113.9", user_agent: "TestBrowser/1.0", pdf_path: null, pdf_sha256: null, emailed_at: null,
      });
      return { data: "s2", error: null };
    };
    const res = await as("pat-token", "POST", {}, {
      action: "sign",
      agreementId: NEW,
      agreementSha256: sha(RENDERED),
      acknowledgments: { esign: true, reviewed: true, commission: true, deductions: true, shipping_liability: true, inspection: true, term: true, estimates: true },
      channels: { website: true, tcgplayer: true, ebay: false },
      additionalInsurance: true,
      legalName: "Pat Consignor",
      typedSignature: "Pat Consignor",
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: true, agreementId: NEW, revision: true });
    expect(args).toMatchObject({ p_agreement_id: NEW, p_user_id: PAT, p_signer_email: "pat@x.com" });
    expect(sent).toHaveLength(1);
    expect(sent[0].emailType).toBe("consignment_signed");
    expect(sent[0].text).toContain("This updated agreement replaces your earlier one.");
    expect(sent[0].text).not.toContain("Next, send us your cards.");
  });

  it("won't sign someone else's agreement by id", async () => {
    state.rpc.consignment_sign_agreement = () => {
      throw new Error("should not be called");
    };
    const res = await as("eve-token", "POST", {}, { action: "sign", agreementId: NEW, agreementSha256: sha(RENDERED) });
    expect(res.statusCode).toBe(404);
  });
});

describe("turning a channel off or on", () => {
  const change = (over: Record<string, unknown> = {}) => ({
    changed: true,
    channel: "tcgplayer",
    authorized: false,
    recordedAt: "2026-12-31T06:40:00Z", // 12:40 AM Thursday, Dec 31, in St. Louis
    consignmentId: C1,
    consignmentNumber: 1001,
    consignorName: "Pat Consignor",
    websiteCopiesRemoved: 0,
    channels: { website: true, tcgplayer: false, ebay: true },
    ...over,
  });

  it("checks the request before asking the database", async () => {
    state.rpc.consignment_set_channel = () => {
      throw new Error("should not be called");
    };
    expect((await as(null, "POST", {}, { action: "channel", consignmentId: C1, channel: "ebay", on: false })).statusCode).toBe(401);
    expect((await as("pat-token", "POST", {}, { action: "channel", consignmentId: "x", channel: "ebay", on: false })).statusCode).toBe(400);
    expect((await as("pat-token", "POST", {}, { action: "channel", consignmentId: C1, channel: "amazon", on: false })).statusCode).toBe(400);
    expect((await as("pat-token", "POST", {}, { action: "channel", consignmentId: C1, channel: "ebay", on: "no" })).statusCode).toBe(400);
    const res = await as("pat-token", "POST", {}, { action: "channel", consignmentId: C1, channel: "ebay", on: true });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(/approve/);
  });

  it("turns TCGplayer off: emails a record with the removal date and tells staff the deadline", async () => {
    let args: Record<string, unknown> = {};
    state.rpc.consignment_set_channel = (a) => {
      args = a;
      return { data: change(), error: null };
    };
    const res = await as("pat-token", "POST", {}, { action: "channel", consignmentId: C1, channel: "tcgplayer", on: false, approve: true });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ ok: true, changed: true, channel: "tcgplayer", on: false, emailed: true });
    expect(args).toMatchObject({ p_consignment_id: C1, p_user_id: PAT, p_email: "pat@x.com", p_channel: "tcgplayer", p_authorized: false, p_approval: null });
    expect(sent[0]).toMatchObject({ emailType: "consignment_channel_changed", to: "pat@x.com", subject: "TCGplayer sales are off for GG-C-1001 — Geega Games" });
    // From Thu Dec 31: Fri Jan 1 is a holiday, then the weekend, so Mon Jan 4 and Tue Jan 5.
    expect(sent[0].text).toContain("We'll take your cards off TCGplayer by Tuesday, January 5");
    expect(sent[0].text).toContain("Your cards can still sell on: Geega Games website and eBay.");
    expect(pushes[0]).toMatchObject({ kind: "consignment", title: "TCGplayer turned off · GG-C-1001", url: `/admin_dashboard/consignments?id=${C1}` });
    expect(pushes[0].body).toBe("Pat Consignor turned off TCGplayer. Take their cards off TCGplayer by Tuesday, January 5.");
  });

  it("turns eBay on with the approval in our wording, never the browser's", async () => {
    let args: Record<string, unknown> = {};
    state.rpc.consignment_set_channel = (a) => {
      args = a;
      return { data: change({ channel: "ebay", authorized: true, channels: { website: true, ebay: true } }), error: null };
    };
    const res = await as("pat-token", "POST", {}, { action: "channel", consignmentId: C1, channel: "ebay", on: true, approve: true, approval: "anything" });
    expect(res.statusCode).toBe(200);
    expect(args.p_approval).toBe(channelApprovalText("ebay"));
    expect(sent[0].text).toContain(`You confirmed: “${channelApprovalText("ebay")}”`);
    expect(pushes[0].body).toBe("Pat Consignor approved eBay sales. You can list their accepted cards there.");
  });

  it("says how many website copies came down, and sends nothing when nothing changed", async () => {
    state.rpc.consignment_set_channel = () => ({ data: change({ channel: "website", websiteCopiesRemoved: 3 }), error: null });
    await as("pat-token", "POST", {}, { action: "channel", consignmentId: C1, channel: "website", on: false });
    expect(sent[0].text).toContain("We've taken 3 copies of your cards off our website.");
    expect(pushes[0].body).toBe("Pat Consignor turned off website sales. 3 copies were taken off the site automatically.");

    sent.length = 0;
    pushes.length = 0;
    state.rpc.consignment_set_channel = () => ({ data: change({ changed: false }), error: null });
    const res = await as("pat-token", "POST", {}, { action: "channel", consignmentId: C1, channel: "tcgplayer", on: false });
    expect(res.body).toMatchObject({ changed: false, emailed: false });
    expect(sent).toHaveLength(0);
    expect(pushes).toHaveLength(0);
  });

  it("passes the database's refusal through", async () => {
    state.rpc.consignment_set_channel = () => ({ data: null, error: { code: "GC031", message: "That's your only sales channel." } });
    const res = await as("pat-token", "POST", {}, { action: "channel", consignmentId: C1, channel: "website", on: false });
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toBe("That's your only sales channel.");
  });
});

describe("admin: sending an updated agreement", () => {
  beforeEach(() => {
    state.rpc.consignment_estimator_settings = () => ({
      data: JSON.parse(readFileSync(new URL("./fixtures/estimatorSettings.json", import.meta.url), "utf8")),
      error: null,
    });
    state.rpc.consignment_create_invitation = () => {
      state.tables.consignment_agreements.push({ id: "a3", status: "pending", consignment_id: C1 });
      return { data: "a3", error: null };
    };
    // No update waiting yet.
    state.tables.consignment_agreements = state.tables.consignment_agreements.filter((a) => a.id === OLD);
  });

  it("emails it as an update, with what changed and that their agreement stays in force", async () => {
    const res = await asAdmin("staff-token", "POST", {}, { action: "sendInvitation", consignmentId: C1 });
    expect(res.statusCode).toBe(200);
    expect(res.body.invitation).toMatchObject({ revision: true, emailed: true });
    expect(sent[0]).toMatchObject({ emailType: "consignment_invite_revision", subject: "An updated consignment agreement for GG-C-1001 is ready to sign — Geega Games" });
    expect(sent[0].text).toContain("What changed: Turn channels off in your account.");
    expect(sent[0].text).toContain("Your current agreement (version 1) stays in effect until you sign the new one");
    expect(state.tables.admin_audit_log[0]).toMatchObject({ action: "consignment.invite" });
  });

  it("refuses when it's the same version with the same rates", async () => {
    // Capture today's terms, then make the agreement in force that same version and terms.
    let captured: unknown = null;
    state.rpc.consignment_create_invitation = (a) => {
      captured = a.p_terms_snapshot;
      return { data: "a3", error: null };
    };
    await asAdmin("staff-token", "POST", {}, { action: "sendInvitation", consignmentId: C1 });
    Object.assign(state.tables.consignment_agreements.find((a) => a.id === OLD)!, {
      version_id: V2ID,
      terms_snapshot: { ...(captured as object), capturedAt: "2026-11-01T00:00:00Z" },
    });
    sent.length = 0;
    const res = await asAdmin("staff-token", "POST", {}, { action: "sendInvitation", consignmentId: C1 });
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toMatch(/Nothing has changed since they signed/);
    expect(sent).toHaveLength(0);
  });
});
