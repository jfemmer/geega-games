import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeState, createFakeSupabase, fakeId, fakeResponse, type FakeState } from "./helpers/fakeSupabase";

// /api/admin/price-alerts: staff see the latest price check and its alerts
// (or an earlier check's), change the alert levels (audited), and can run
// the daily check on demand.

let state: FakeState = createFakeState();
vi.mock("../api/_lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => createFakeSupabase(state) }));
const runMock = vi.fn();
vi.mock("../api/_lib/priceWatch.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/_lib/priceWatch")>();
  return { ...actual, runPriceWatch: (...args: unknown[]) => runMock(...args) };
});

const { default: handler } = await import("../api/admin/price-alerts.ts");
const STAFF = "staff-token";
const RUN_NEW = "00000000-0000-4000-8000-0000000000aa";
const RUN_OLD = "00000000-0000-4000-8000-0000000000bb";

async function call(
  method: string,
  { body, query = {}, auth = STAFF }: { body?: Record<string, unknown>; query?: Record<string, string>; auth?: string | null } = {},
) {
  const res = fakeResponse();
  await handler({ method, body, query, headers: auth ? { authorization: `Bearer ${auth}` } : {} } as never, res as never);
  return res as ReturnType<typeof fakeResponse> & { body: Record<string, any> }; // oxlint-disable-line typescript/no-explicit-any
}

function runRow(id: string, priceDate: string, status = "completed", extra: Record<string, unknown> = {}) {
  return {
    id,
    price_date: priceDate,
    source_updated_at: `${priceDate}T09:00:00Z`,
    status,
    trigger: "schedule",
    started_at: `${priceDate}T14:15:00Z`,
    finished_at: status === "running" ? null : `${priceDate}T14:15:30Z`,
    baseline_date: "2026-11-24",
    lookback_days: 7,
    printings_checked: 98000,
    inventory_alerts: 1,
    market_alerts: 1,
    market_alerts_found: 1,
    settings: {},
    error: status === "failed" ? "Scryfall's bulk data download failed (503)." : null,
    ...extra,
  };
}

function alertRow(runId: string, scope: string, name: string, pct: number) {
  return {
    id: fakeId(),
    run_id: runId,
    scope,
    price_date: "2026-12-01",
    baseline_date: "2026-11-24",
    scryfall_id: fakeId(),
    finish: "nonfoil",
    card_name: name,
    set_code: "MH2",
    set_name: "Modern Horizons 2",
    collector_number: "138",
    rarity: "mythic",
    image_url: null,
    baseline_cents: 1000,
    current_cents: Math.round(1000 * (1 + pct / 100)),
    change_pct: pct,
    in_stock_quantity: scope === "inventory" ? 2 : 0,
    listed_min_cents: scope === "inventory" ? 950 : null,
    listed_max_cents: scope === "inventory" ? 990 : null,
  };
}

beforeEach(() => {
  state = createFakeState();
  runMock.mockReset();
  state.sessions[STAFF] = { id: fakeId(), email: "jordan@geega-games.com", app_metadata: { role: "admin" } };
  state.tables.admin_audit_log = [];
  state.tables.price_watch_settings = [
    {
      id: true,
      inventory_enabled: true,
      inventory_rise_pct: 5,
      inventory_min_price_cents: 50,
      market_enabled: true,
      market_rise_pct: 10,
      market_min_price_cents: 100,
      lookback_days: 7,
      updated_at: "2026-12-01T00:00:00.000Z",
      updated_by: null,
    },
  ];
  state.tables.price_watch_runs = [
    runRow(RUN_OLD, "2026-11-30"),
    runRow(RUN_NEW, "2026-12-01"),
    runRow(fakeId(), "2026-12-02", "failed", { started_at: "2026-12-02T14:15:00Z" }),
  ];
  state.tables.price_alerts = [
    alertRow(RUN_NEW, "market", "Lightning Bolt", 12),
    alertRow(RUN_NEW, "inventory", "Ragavan, Nimble Pilferer", 6),
    alertRow(RUN_NEW, "market", "Sol Ring", 40),
    alertRow(RUN_OLD, "market", "Old Card", 15),
  ];
});

describe("price alerts API", () => {
  it("is for staff only", async () => {
    expect((await call("GET", { auth: null })).statusCode).toBe(401);
    expect((await call("DELETE")).statusCode).toBe(405);
  });

  it("returns the settings, the latest check and the newest completed check's alerts", async () => {
    const res = await call("GET");
    expect(res.statusCode).toBe(200);
    expect(res.body.settings).toEqual({
      inventoryEnabled: true,
      inventoryRisePct: 5,
      inventoryMinPriceCents: 50,
      marketEnabled: true,
      marketRisePct: 10,
      marketMinPriceCents: 100,
      lookbackDays: 7,
    });
    // The newest check failed; it's shown as the status, but its alerts can't be picked.
    expect(res.body.latestRun).toMatchObject({ priceDate: "2026-12-02", status: "failed", error: expect.stringMatching(/503/) });
    expect(res.body.runs.map((r: { priceDate: string }) => r.priceDate)).toEqual(["2026-12-01", "2026-11-30"]);
    expect(res.body.selectedRunId).toBe(RUN_NEW);
    expect(res.body.alerts.map((a: { cardName: string; changePct: number }) => [a.cardName, a.changePct])).toEqual([
      ["Sol Ring", 40],
      ["Lightning Bolt", 12],
      ["Ragavan, Nimble Pilferer", 6],
    ]);
    expect(res.body.alerts[2]).toMatchObject({ scope: "inventory", inStockQuantity: 2, listedMinCents: 950, listedMaxCents: 990 });
  });

  it("opens an earlier check by id, and ignores a malformed one", async () => {
    const older = await call("GET", { query: { run: RUN_OLD } });
    expect(older.body.selectedRunId).toBe(RUN_OLD);
    expect(older.body.alerts.map((a: { cardName: string }) => a.cardName)).toEqual(["Old Card"]);

    const bad = await call("GET", { query: { run: "'; drop table" } });
    expect(bad.body.selectedRunId).toBe(RUN_NEW);
  });

  it("saves new alert levels and audits the change", async () => {
    const settings = {
      inventoryEnabled: true,
      inventoryRisePct: 8,
      inventoryMinPriceCents: 200,
      marketEnabled: false,
      marketRisePct: 25,
      marketMinPriceCents: 500,
      lookbackDays: 1,
    };
    const res = await call("PUT", { body: { settings } });
    expect(res.statusCode).toBe(200);
    expect(res.body.settings).toEqual(settings);
    expect(state.tables.price_watch_settings[0]).toMatchObject({
      inventory_rise_pct: 8,
      inventory_min_price_cents: 200,
      market_enabled: false,
      market_rise_pct: 25,
      market_min_price_cents: 500,
      lookback_days: 1,
      updated_by: state.sessions[STAFF].id,
    });
    expect(state.tables.admin_audit_log[0]).toMatchObject({
      action: "price_alerts.settings_changed",
      before: expect.objectContaining({ inventoryRisePct: 5 }),
      after: expect.objectContaining({ inventoryRisePct: 8 }),
    });
  });

  it.each([
    [{ inventoryRisePct: 0 }, "Your inventory: enter a whole percent from 1 to 500."],
    [{ marketRisePct: 2.5 }, "All Magic cards: enter a whole percent from 1 to 500."],
    [{ marketMinPriceCents: -1 }, "All Magic cards: enter a minimum price from $0 to $100,000."],
    [{ lookbackDays: 30 }, "Choose 1 or 7 days to compare against."],
    [{ inventoryEnabled: "yes" }, "Choose whether each alert is on or off."],
  ])("refuses %o", async (patch, message) => {
    const settings = {
      inventoryEnabled: true,
      inventoryRisePct: 5,
      inventoryMinPriceCents: 50,
      marketEnabled: true,
      marketRisePct: 10,
      marketMinPriceCents: 100,
      lookbackDays: 7,
      ...patch,
    };
    const res = await call("PUT", { body: { settings } });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toBe(message);
    expect(state.tables.admin_audit_log).toEqual([]);
  });

  it("runs the check on demand and says what happened", async () => {
    runMock.mockResolvedValueOnce({ status: "skipped", reason: "already_checked", priceDate: "2026-12-01" });
    const res = await call("POST", { body: { action: "run" } });
    expect(runMock).toHaveBeenCalledWith({ trigger: "manual" });
    expect(res.statusCode).toBe(200);
    expect(res.body.outcome).toEqual({
      status: "skipped",
      reason: "already_checked",
      message: "Today's prices were already checked. Scryfall updates prices once a day.",
    });
    expect(res.body.selectedRunId).toBe(RUN_NEW);
  });

  it("explains the first check, and audits a completed one", async () => {
    runMock.mockResolvedValueOnce({
      status: "completed",
      run: { id: RUN_NEW, priceDate: "2026-12-01", baselineDate: null, inventoryAlerts: 0, marketAlerts: 0 },
    });
    const res = await call("POST", { body: { action: "run" } });
    expect(res.body.outcome.message).toMatch(/Alerts start with the next check/);
    expect(state.tables.admin_audit_log[0]).toMatchObject({ action: "price_alerts.checked", resource_id: RUN_NEW });
  });

  it("reports a failed check", async () => {
    runMock.mockRejectedValueOnce(new Error("Scryfall's bulk data download failed (503)."));
    const res = await call("POST", { body: { action: "run" } });
    expect(res.statusCode).toBe(502);
    expect(res.body.message).toBe("The price check failed: Scryfall's bulk data download failed (503).");
    expect((await call("POST", { body: { action: "explode" } })).statusCode).toBe(400);
  });
});
