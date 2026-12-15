import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as React from "react";
import { createFakeState, createFakeSupabase, fakeId, type FakeState } from "./helpers/fakeSupabase";

// Partner lead emails and the photo prompts in them: the seller's receipt
// carries their own add-photos link, and photos added later reach staff —
// saying so when the lead is already with a store that doesn't have them.

beforeAll(() => {
  process.env.SUPABASE_URL = "https://x.invalid";
  process.env.SUPABASE_SECRET_KEY = "svc";
  process.env.EMAIL_TOKEN_SECRET = "test-secret-for-guest-tokens";
  process.env.PUBLIC_SITE_URL = "https://geega-games.com";
  process.env.SELL_LEADS_NOTIFICATION_EMAIL = "leads@example.com";
});

let state: FakeState = createFakeState();
vi.mock("../api/_lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => createFakeSupabase(state) }));

type SentEmail = {
  emailType: string;
  idempotencyKey: string;
  to: string;
  replyTo?: string;
  subject: string;
  react: React.ReactElement<Record<string, unknown>>;
  text: string;
};
const sent: SentEmail[] = [];
vi.mock("../api/_lib/emailService.js", () => ({
  sendTrackedEmail: vi.fn(async (args: SentEmail) => {
    sent.push(args);
    return { status: "sent", resendEmailId: "re_1", deduped: false };
  }),
}));

const pushes: { key: string; title: string; body: string; url: string }[] = [];
vi.mock("../api/_lib/staffPush.js", () => ({
  notifyStaff: vi.fn(async (n: { key: string; title: string; body: string; url: string }) => {
    pushes.push(n);
  }),
  shortName: (first: string, last: string | null) => (last ? `${first} ${last[0]}.` : first),
}));

const senders = await import("../api/_lib/referralLeadEmails.ts");
const { verifyGuestToken } = await import("../api/_lib/guestAccess.ts");

let leadId = "";

function addLead(overrides: Record<string, unknown> = {}) {
  leadId = fakeId();
  state.tables.referral_leads = [
    {
      id: leadId,
      reference_number: "GG-R-100005",
      categories: ["one_piece"],
      description: "Two binders and a booster box",
      collection_size: "small",
      handoff: "either",
      first_name: "Sam",
      last_name: "Lee",
      email: "sam@example.com",
      phone: null,
      preferred_contact_method: "email",
      location: "St. Louis, MO",
      photo_paths: [],
      status: "new",
      ...overrides,
    },
  ];
}

beforeEach(() => {
  state = createFakeState();
  sent.length = 0;
  pushes.length = 0;
  addLead();
});

describe("addPhotosPath", () => {
  it("links to /add-photos with a token that opens only this lead", () => {
    const path = senders.addPhotosPath(leadId);
    expect(path).toMatch(/^\/add-photos\?r=/);
    const params = new URLSearchParams((path as string).split("?")[1]);
    expect(params.get("r")).toBe(leadId);
    expect(verifyGuestToken("partner_lead", leadId, params.get("t"))).toBe(true);
    expect(verifyGuestToken("checkin", leadId, params.get("t"))).toBe(false);
  });

  it("is left out when guest tokens aren't configured", () => {
    const secret = process.env.EMAIL_TOKEN_SECRET;
    delete process.env.EMAIL_TOKEN_SECRET;
    try {
      expect(senders.addPhotosPath(leadId)).toBeNull();
    } finally {
      process.env.EMAIL_TOKEN_SECRET = secret;
    }
  });
});

describe("sendReferralLeadConfirmation", () => {
  it("gives the seller their add-photos link, and says when no photos came", async () => {
    await senders.sendReferralLeadConfirmation(leadId);
    expect(sent).toHaveLength(1);
    const props = sent[0].react.props;
    expect(props.photoCount).toBe(0);
    expect(props.addPhotosUrl).toBe(`https://geega-games.com${senders.addPhotosPath(leadId)}`);
    expect(sent[0].text).toContain("Add a few photos");
  });

  it("counts the photos that came with the request", async () => {
    addLead({ photo_paths: ["d/1.jpg", "d/2.jpg"] });
    await senders.sendReferralLeadConfirmation(leadId);
    expect(sent[0].react.props.photoCount).toBe(2);
    expect(sent[0].text).not.toContain("Add a few photos");
    expect(sent[0].text).toContain("Thanks for the 2 photos");
  });
});

describe("sendReferralLeadAdminNotification", () => {
  it("flags a lead that came without photos on staff phones", async () => {
    await senders.sendReferralLeadAdminNotification(leadId);
    expect(pushes[0].body).toContain("no photos yet");
  });
});

describe("sendReferralLeadPhotosAdded", () => {
  it("emails staff the new photos, replying to the seller", async () => {
    addLead({ photo_paths: ["old/1.jpg", "new/2.jpg", "new/3.jpg"] });
    await senders.sendReferralLeadPhotosAdded(leadId, ["new/2.jpg", "new/3.jpg"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      emailType: "referral_lead_photos_added",
      to: "leads@example.com",
      replyTo: "sam@example.com",
      subject: "2 new photos for GG-R-100005",
    });
    expect(sent[0].react.props).toMatchObject({ addedCount: 2, totalCount: 3, storeName: null });
    expect(sent[0].react.props.photoUrls).toHaveLength(2);
    expect(sent[0].text).toContain("go along with the lead when you send it");
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ title: "2 new photos for GG-R-100005", url: `/admin_dashboard/partner-leads?lead=${leadId}` });
  });

  it("says the store doesn't have them yet when the lead is already with one", async () => {
    addLead({ status: "sent_to_partner", photo_paths: ["new/2.jpg"] });
    const partnerId = fakeId();
    state.tables.partners = [{ id: partnerId, business_name: "Card Corner" }];
    state.tables.partner_referrals = [
      { id: fakeId(), partner_id: partnerId, referral_lead_id: leadId, outcome: "pending", sent_at: "2026-12-11T10:00:00Z" },
    ];
    await senders.sendReferralLeadPhotosAdded(leadId, ["new/2.jpg"]);
    expect(sent[0].react.props.storeName).toBe("Card Corner");
    expect(sent[0].text).toContain("already with Card Corner");
    expect(pushes[0].body).toContain("already with Card Corner");
  });

  it("doesn't name a store that already passed on the lead", async () => {
    const partnerId = fakeId();
    state.tables.partners = [{ id: partnerId, business_name: "Card Corner" }];
    state.tables.partner_referrals = [
      { id: fakeId(), partner_id: partnerId, referral_lead_id: leadId, outcome: "passed", sent_at: "2026-12-11T10:00:00Z" },
    ];
    await senders.sendReferralLeadPhotosAdded(leadId, ["new/2.jpg"]);
    expect(sent[0].react.props.storeName).toBeNull();
  });

  it("uses one idempotency key per batch of photos", async () => {
    await senders.sendReferralLeadPhotosAdded(leadId, ["new/2.jpg", "new/3.jpg"]);
    await senders.sendReferralLeadPhotosAdded(leadId, ["new/3.jpg", "new/2.jpg"]);
    await senders.sendReferralLeadPhotosAdded(leadId, ["new/4.jpg"]);
    expect(sent[0].idempotencyKey).toBe(sent[1].idempotencyKey);
    expect(sent[2].idempotencyKey).not.toBe(sent[0].idempotencyKey);
    expect(pushes[0].key).toBe(pushes[1].key);
  });

  it("sends nothing for an empty batch or a deleted lead", async () => {
    expect(await senders.sendReferralLeadPhotosAdded(leadId, [])).toMatchObject({ status: "skipped" });
    state.tables.referral_leads = [];
    expect(await senders.sendReferralLeadPhotosAdded(leadId, ["new/2.jpg"])).toMatchObject({ status: "skipped" });
    expect(sent).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it("says when a lead waiting on photos went back to New", async () => {
    await senders.sendReferralLeadPhotosAdded(leadId, ["new/2.jpg"], { returnedTo: "new" });
    expect(sent[0].react.props.returnedTo).toBe("New");
    expect(sent[0].text).toContain("It was marked Needs more photos and is back in New.");
    expect(pushes[0].body).toContain("back to New");
  });
});

describe("sendReferralLeadPhotosRequest", () => {
  it("asks the seller for photos, with tips and their add-photos link", async () => {
    await senders.sendReferralLeadPhotosRequest(leadId);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      emailType: "referral_lead_photos_request",
      to: "sam@example.com",
      subject: "A few more photos, please — GG-R-100005",
    });
    const props = sent[0].react.props;
    expect(props.addPhotosUrl).toBe(`https://geega-games.com${senders.addPhotosPath(leadId)}`);
    expect(props.tips).toEqual(expect.arrayContaining([expect.stringMatching(/alt arts/i)]));
    expect(sent[0].text).toContain("may pay Geega Games a referral fee");
  });

  it("only asks again once they've added photos since the last ask", async () => {
    await senders.sendReferralLeadPhotosRequest(leadId);
    await senders.sendReferralLeadPhotosRequest(leadId);
    expect(sent[0].idempotencyKey).toBe(sent[1].idempotencyKey);
    state.tables.referral_leads[0].photo_paths = ["new/1.jpg"];
    await senders.sendReferralLeadPhotosRequest(leadId);
    expect(sent[2].idempotencyKey).not.toBe(sent[0].idempotencyKey);
  });

  it("asks them to reply with photos when there's no link", async () => {
    const secret = process.env.EMAIL_TOKEN_SECRET;
    delete process.env.EMAIL_TOKEN_SECRET;
    try {
      await senders.sendReferralLeadPhotosRequest(leadId);
    } finally {
      process.env.EMAIL_TOKEN_SECRET = secret;
    }
    expect(sent[0].react.props.addPhotosUrl).toBeNull();
    expect(sent[0].text).toContain("reply to this email with your photos");
  });

  it("skips a deleted lead", async () => {
    state.tables.referral_leads = [];
    expect(await senders.sendReferralLeadPhotosRequest(leadId)).toMatchObject({ status: "skipped" });
    expect(sent).toEqual([]);
  });
});
