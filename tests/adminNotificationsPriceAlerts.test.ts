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
