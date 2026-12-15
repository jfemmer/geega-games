import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// /api/referral-lead-photos: a seller adds photos to a partner request they
// already sent, with the token from their thank-you message / email.

beforeAll(() => {
  process.env.EMAIL_TOKEN_SECRET = "test-secret-for-guest-tokens";
  process.env.SUPABASE_URL = "https://x.invalid";
  process.env.SUPABASE_SECRET_KEY = "svc";
});

const LEAD = "7c02a1e1-d133-492a-be4f-f41b239a9e4f";
const OTHER_LEAD = "ea70e19f-37cb-478d-a168-e0bf752d13d2";
const DRAFT = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

interface Lead {
  id: string;
  reference_number: string;
  first_name: string;
  email: string;
  categories: string[];
  photo_paths: string[];
  status: string;
}

const state: {
  leads: Lead[];
  /** Objects in Storage under DRAFT (file names). */
  draftFiles: string[];
  updates: number;
  /** Runs once just before the next update lands: another upload finishing first. */
  beforeUpdate: (() => void) | null;
  /** partner_referrals rows: which store has which lead. */
  referrals: { referral_lead_id: string; outcome: string }[];
} = { leads: [], draftFiles: [], updates: 0, beforeUpdate: null, referrals: [] };

const notified: { leadId: string; added: string[]; returnedTo?: string | null }[] = [];

/** Parses the quoted literal the handler sends for cs./cd. filters. */
function parseLiteral(lit: string): string[] {
  const inner = lit.slice(1, -1);
  if (!inner) return [];
  return inner.split(",").map((v) => v.slice(1, -1));
}

vi.mock("../api/_lib/supabaseAdmin.js", () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      if (table === "partner_referrals") {
        const filters: Record<string, unknown> = {};
        const q = {
          select: () => q,
          eq: (col: string, value: unknown) => {
            filters[col] = value;
            return q;
          },
          limit: async () => ({
            data: state.referrals.filter((r) =>
              Object.entries(filters).every(([col, value]) => (r as Record<string, unknown>)[col] === value),
            ),
            error: null,
          }),
        };
        return q;
      }
      if (table !== "referral_leads") throw new Error(`unexpected table ${table}`);
      return {
        select: () => ({
          eq: (_col: string, id: string) => ({
            maybeSingle: async () => {
              const lead = state.leads.find((l) => l.id === id);
              return { data: lead ? { ...lead, photo_paths: [...lead.photo_paths] } : null, error: null };
            },
          }),
        }),
        update: (payload: { photo_paths: string[]; status?: string }) => ({
          eq: (_col: string, id: string) => ({
            contains: (_c: string, has: string) => ({
              containedBy: (_c2: string, within: string) => {
                let statusMustBe: string | null = null;
                const run = async () => {
                  if (state.beforeUpdate) {
                    const hook = state.beforeUpdate;
                    state.beforeUpdate = null;
                    hook();
                  }
                  const lead = state.leads.find((l) => l.id === id);
                  if (!lead) return { data: [], error: null };
                  const current = new Set(lead.photo_paths);
                  const a = parseLiteral(has);
                  const b = parseLiteral(within);
                  const ok =
                    a.every((p) => current.has(p)) &&
                    lead.photo_paths.every((p) => b.includes(p)) &&
                    (statusMustBe === null || lead.status === statusMustBe);
                  if (!ok) return { data: [], error: null };
                  lead.photo_paths = payload.photo_paths;
                  if (payload.status) lead.status = payload.status;
                  state.updates += 1;
                  return { data: [{ id }], error: null };
                };
                const chain = {
                  eq: (_c3: string, status: string) => {
                    statusMustBe = status;
                    return chain;
                  },
                  select: run,
                };
                return chain;
              },
            }),
          }),
        }),
      };
    },
    storage: {
      from: () => ({
        list: async (prefix: string) => ({
          data: prefix === DRAFT ? state.draftFiles.map((name) => ({ name, id: `obj-${name}` })) : [],
          error: null,
        }),
      }),
    },
  }),
}));

vi.mock("../api/_lib/referralLeadEmails.js", () => ({
  sendReferralLeadPhotosAdded: vi.fn(async (leadId: string, added: string[], opts?: { returnedTo?: string | null }) => {
    notified.push({ leadId, added, ...(opts?.returnedTo ? { returnedTo: opts.returnedTo } : {}) });
    return { status: "sent" };
  }),
}));

const { default: handler, pgArrayLiteral } = await import("../api/referral-lead-photos.ts");
const { signGuestToken } = await import("../api/_lib/guestAccess.ts");

let ipCounter = 0;
async function invoke(opts: { method?: string; query?: Record<string, string>; body?: Record<string, unknown> }) {
  ipCounter += 1;
  const ip = `203.0.113.${ipCounter}`;
  const req = {
    method: opts.method ?? "POST",
    headers: { "x-forwarded-for": ip, "content-type": "application/json" },
    query: opts.query ?? {},
    body: opts.body ?? {},
    socket: { remoteAddress: ip },
  };
  const headers: Record<string, string> = {};
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    headers,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value;
    },
  };
  await handler(req as never, res as never);
  return res as typeof res & { body: Record<string, unknown> };
}

const token = (id = LEAD) => signGuestToken("partner_lead", id);
const path = (name: string) => `${DRAFT}/${name}`;
const post = (photos: string[], extra: Record<string, unknown> = {}) =>
  invoke({ body: { r: LEAD, t: token(), draftId: DRAFT, photos: photos.map((p) => ({ path: p })), ...extra } });

beforeEach(() => {
  state.leads = [
    {
      id: LEAD,
      reference_number: "GG-R-100005",
      first_name: "Sam",
      email: "sam@example.com",
      categories: ["one_piece"],
      photo_paths: [],
      status: "new",
    },
  ];
  state.draftFiles = ["a.jpg", "b.jpg", "c.jpg"];
  state.updates = 0;
  state.beforeUpdate = null;
  state.referrals = [];
  notified.length = 0;
});

describe("GET /api/referral-lead-photos", () => {
  it("shows the request's reference, first name, categories and photo room — nothing else", async () => {
    const res = await invoke({ method: "GET", query: { r: LEAD, t: token() } });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.body).toEqual({
      ok: true,
      lead: {
        referenceNumber: "GG-R-100005",
        firstName: "Sam",
        categories: ["one_piece"],
        photoCount: 0,
        maxPhotos: 30,
        closed: false,
        photosRequested: false,
      },
    });
    expect(JSON.stringify(res.body)).not.toContain("sam@example.com");
  });

  it("refuses a missing, wrong or other-kind token", async () => {
    for (const t of ["", "x".repeat(43), signGuestToken("partner_lead", OTHER_LEAD), signGuestToken("checkin", LEAD)]) {
      const res = await invoke({ method: "GET", query: { r: LEAD, t } });
      expect(res.statusCode, t).toBe(403);
    }
  });

  it("says so when the request is gone", async () => {
    state.leads = [];
    const res = await invoke({ method: "GET", query: { r: LEAD, t: token() } });
    expect(res.statusCode).toBe(404);
  });

  it("rejects other methods", async () => {
    const res = await invoke({ method: "DELETE" });
    expect(res.statusCode).toBe(405);
  });
});

describe("POST /api/referral-lead-photos", () => {
  it("adds only photos Storage has under the draft, and tells staff", async () => {
    const res = await post([path("a.jpg"), path("b.jpg"), path("missing.jpg"), `${OTHER_LEAD}/sneaky.jpg`]);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, added: 2, skipped: 0, photoCount: 2, maxPhotos: 30 });
    expect(state.leads[0].photo_paths).toEqual([path("a.jpg"), path("b.jpg")]);
    expect(notified).toEqual([{ leadId: LEAD, added: [path("a.jpg"), path("b.jpg")] }]);
  });

  it("keeps the photos already on the request", async () => {
    state.leads[0].photo_paths = ["old-draft/first.jpg"];
    const res = await post([path("c.jpg")]);
    expect(res.body).toMatchObject({ ok: true, added: 1, photoCount: 2 });
    expect(state.leads[0].photo_paths).toEqual(["old-draft/first.jpg", path("c.jpg")]);
  });

  it("treats a resend of the same photos as done, without telling staff again", async () => {
    await post([path("a.jpg")]);
    notified.length = 0;
    const res = await post([path("a.jpg")]);
    expect(res.body).toMatchObject({ ok: true, added: 0, photoCount: 1 });
    expect(state.updates).toBe(1);
    expect(notified).toEqual([]);
  });

  it("stops at 30 photos in all", async () => {
    state.leads[0].photo_paths = Array.from({ length: 29 }, (_, i) => `old/${i}.jpg`);
    const res = await post([path("a.jpg"), path("b.jpg"), path("c.jpg")]);
    expect(res.body).toMatchObject({ ok: true, added: 1, skipped: 2, photoCount: 30 });
    expect(state.leads[0].photo_paths).toHaveLength(30);

    const full = await post([path("b.jpg")]);
    expect(full.statusCode).toBe(409);
    expect(full.body.message).toMatch(/30 photos/);
  });

  it("refuses a closed request", async () => {
    state.leads[0].status = "closed";
    const res = await post([path("a.jpg")]);
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toMatch(/closed/);
    expect(state.updates).toBe(0);
    expect(notified).toEqual([]);
  });

  it("refuses a bad token before touching anything", async () => {
    const res = await post([path("a.jpg")], { t: signGuestToken("partner_lead", OTHER_LEAD) });
    expect(res.statusCode).toBe(403);
    expect(state.updates).toBe(0);
  });

  it("asks for photos when none of them made it to Storage", async () => {
    const noDraft = await post([path("a.jpg")], { draftId: "not-a-uuid" });
    expect(noDraft.statusCode).toBe(400);
    state.draftFiles = [];
    const notUploaded = await post([path("a.jpg")]);
    expect(notUploaded.statusCode).toBe(400);
    expect(notUploaded.body.message).toMatch(/couldn't find your uploaded photos/i);
    expect(state.updates).toBe(0);
  });

  it("doesn't drop photos another upload saved in the meantime", async () => {
    state.beforeUpdate = () => {
      state.leads[0].photo_paths = ["other-draft/z.jpg"];
    };
    const res = await post([path("a.jpg")]);
    expect(res.body).toMatchObject({ ok: true, added: 1, photoCount: 2 });
    expect(state.leads[0].photo_paths).toEqual(["other-draft/z.jpg", path("a.jpg")]);
  });
});

describe("a lead marked Needs more photos", () => {
  it("tells the page the store asked for photos", async () => {
    state.leads[0].status = "needs_more_photos";
    const res = await invoke({ method: "GET", query: { r: LEAD, t: token() } });
    expect((res.body.lead as Record<string, unknown>).photosRequested).toBe(true);
  });

  it("goes back to New when photos come in", async () => {
    state.leads[0].status = "needs_more_photos";
    const res = await post([path("a.jpg")]);
    expect(res.body).toMatchObject({ ok: true, added: 1 });
    expect(state.leads[0].status).toBe("new");
    expect(notified).toEqual([{ leadId: LEAD, added: [path("a.jpg")], returnedTo: "new" }]);
  });

  it("goes back to Sent to partner when a store has it", async () => {
    state.leads[0].status = "needs_more_photos";
    state.referrals = [
      { referral_lead_id: LEAD, outcome: "passed" },
      { referral_lead_id: LEAD, outcome: "pending" },
    ];
    await post([path("a.jpg")]);
    expect(state.leads[0].status).toBe("sent_to_partner");
    expect(notified[0].returnedTo).toBe("sent_to_partner");
  });

  it("ignores a store that already passed", async () => {
    state.leads[0].status = "needs_more_photos";
    state.referrals = [{ referral_lead_id: LEAD, outcome: "passed" }];
    await post([path("a.jpg")]);
    expect(state.leads[0].status).toBe("new");
  });

  it("leaves other statuses alone", async () => {
    state.leads[0].status = "sent_to_partner";
    await post([path("a.jpg")]);
    expect(state.leads[0].status).toBe("sent_to_partner");
    expect(notified[0].returnedTo).toBeUndefined();
  });

  it("doesn't undo a status staff changed while the photos were saving", async () => {
    state.leads[0].status = "needs_more_photos";
    state.beforeUpdate = () => {
      state.leads[0].status = "sent_to_partner";
    };
    const res = await post([path("a.jpg")]);
    expect(res.body).toMatchObject({ ok: true, added: 1 });
    expect(state.leads[0].status).toBe("sent_to_partner");
    expect(state.leads[0].photo_paths).toEqual([path("a.jpg")]);
  });
});

describe("pgArrayLiteral", () => {
  it("quotes each element so commas and quotes can't break the filter", () => {
    expect(pgArrayLiteral([])).toBe("{}");
    expect(pgArrayLiteral(["a/b.jpg", 'we"ird,name\\x'])).toBe('{"a/b.jpg","we\\"ird,name\\\\x"}');
  });
});
