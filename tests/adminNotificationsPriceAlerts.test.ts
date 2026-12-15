import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeState, createFakeSupabase, fakeId, fakeResponse, type FakeState } from "./helpers/fakeSupabase";

// The admin bell (/api/admin/notifications) shows the latest daily price
// check — one item per list with rises — and keeps working if price alerts
// can't be read.

let state: FakeState = createFakeState();
vi.mock("../api/_lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => createFakeSupabase(state) }));

const { default: handler } = await import("../api/admin/notifications.ts");
const STAFF = "staff-token";

async function get() {
  const res = fakeResponse();
  await handler({ method: "GET", query: {}, headers: { authorization: `Bearer ${STAFF}` } } as never, res as never);
  return res as ReturnType<typeof fakeResponse> & { body: { notifications: { key: string; kind: string; title: string; detail: string; href: string }[] } };
}

beforeEach(() => {
  state = createFakeState();
  state.sessions[STAFF] = { id: fakeId(), email: "jordan@geega-games.com", app_metadata: { role: "admin" } };
  for (const t of ["orders", "pickup_requests", "sell_submissions", "scan_sessions", "inventory_items", "referral_leads", "photo_requests", "partners", "admin_notification_state"]) {
    state.tables[t] = [];
  }
  state.tables.price_watch_runs = [
    {
      id: fakeId(),
      price_date: "2026-12-01",
      baseline_date: "2026-11-24",
      status: "completed",
      finished_at: new Date().toISOString(),
      inventory_alerts: 3,
      market_alerts: 500,
      market_alerts_found: 612,
      settings: { inventoryRisePct: 5, marketRisePct: 10 },
    },
  ];
});

describe("price alerts in the bell", () => {
  it("adds one item per list, linking to that list", async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    const price = res.body.notifications.filter((n) => n.kind === "price_alert");
    expect(price).toEqual([
      expect.objectContaining({
        key: "price_alert:inventory:2026-12-01",
        title: "3 of your cards went up 5%+",
        detail: "Market prices since Nov 24. Check whether to reprice.",
        href: "/admin_dashboard/market-insights?tab=price-alerts&scope=inventory",
      }),
      expect.objectContaining({
        key: "price_alert:market:2026-12-01",
        title: "612 Magic cards went up 10%+",
        href: "/admin_dashboard/market-insights?tab=price-alerts&scope=market",
      }),
    ]);
  });

  it("leaves out checks that found nothing, or are days old", async () => {
    state.tables.price_watch_runs[0].inventory_alerts = 0;
    state.tables.price_watch_runs[0].market_alerts = 0;
    expect((await get()).body.notifications).toEqual([]);

    state.tables.price_watch_runs[0].market_alerts = 5;
    state.tables.price_watch_runs[0].finished_at = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
    expect((await get()).body.notifications).toEqual([]);
  });

  it("still works when price alerts can't be read", async () => {
    state.failNext.price_watch_runs = { message: 'relation "public.price_watch_runs" does not exist' };
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.body.notifications).toEqual([]);
  });
});

describe("Market Intelligence tuning itself (owner only)", () => {
  const OWNER_ROW = (adoptedAt: string, extra: Record<string, unknown> = {}) => ({
    model_weights: {
      tuning: { weights: { persistence: 21, breadth: 33, finish: 8, acceleration: 13, steadiness: 13, early: 13, manyDownDays: 10, longFall: 5 }, skipInSpike: false },
      variant: "learned",
      label: "Learned from the data (Dec 30)",
      adoptedAt,
      reviewDate: "2026-12-30",
      evidence: {},
      auto: true,
      previous: null,
      changes: ["Other printings rising: 20 → 33 points", "Rising day after day: 25 → 21 points", "Recent speed-up: 15 → 13 points"],
      ...extra,
    },
  });

  beforeEach(() => {
    state.tables.price_watch_runs = [];
  });

  it("tells the owner what changed, and links to the Daily Review", async () => {
    const at = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    state.rpc.mi_get_settings = () => ({ data: OWNER_ROW(at), error: null });
    const [n] = (await get()).body.notifications;
    expect(n).toEqual(
      expect.objectContaining({
        key: `market_intel:model:${at}`,
        kind: "market_intel",
        title: "Market Intelligence tuned itself",
        detail: "Other printings rising: 20 → 33 points; Rising day after day: 25 → 21 points; and 1 more. From the next run.",
        href: "/admin_dashboard/market-intel/review",
      }),
    );
    state.rpc.mi_get_settings = () => ({ data: OWNER_ROW(at, { variant: "previous" }), error: null });
    expect((await get()).body.notifications[0].title).toBe("Market Intelligence went back to its previous weights");
  });

  it("never shows it to other staff, or for the owner's own changes, or after a week", async () => {
    const at = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    state.rpc.mi_get_settings = () => ({ data: OWNER_ROW(at), error: null });
    state.sessions[STAFF].app_metadata = { role: "staff" };
    expect((await get()).body.notifications).toEqual([]);
    state.sessions[STAFF].app_metadata = { role: "admin" };
    state.rpc.mi_get_settings = () => ({ data: OWNER_ROW(at, { auto: false }), error: null });
    expect((await get()).body.notifications).toEqual([]);
    state.rpc.mi_get_settings = () => ({ data: OWNER_ROW(new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString()), error: null });
    expect((await get()).body.notifications).toEqual([]);
  });

  it("still works when Market Intelligence can't be read", async () => {
    state.rpc.mi_get_settings = () => ({ data: null, error: { message: "function public.mi_get_settings does not exist" } });
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(res.body.notifications).toEqual([]);
  });
});
