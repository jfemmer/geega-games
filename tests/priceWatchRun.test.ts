import { beforeEach, describe, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { createFakeState, createFakeSupabase, type FakeState } from "./helpers/fakeSupabase";
import { MARKET_ALERTS_PER_CHECK } from "../src/admin/utils/priceWatch";

// The daily price check end to end (api/_lib/priceWatch.ts), against the fake
// Supabase client and a stubbed Scryfall: the first check only saves prices,
// later checks alert on rises (inventory and market), each price day runs
// once, repeats inside the window stay quiet, failures are recorded and
// retried, and old price files are trimmed.

let state: FakeState = createFakeState();
vi.mock("../api/_lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => createFakeSupabase(state) }));
const pushes: { key: string; title: string; body: string; url: string }[] = [];
vi.mock("../api/_lib/staffPush.js", () => ({
  notifyStaff: vi.fn(async (event: { key: string; title: string; body: string; url: string }) => {
    pushes.push(event);
    return { status: "sent", delivered: 1, failed: 0, removed: 0 };
  }),
}));

const { runPriceWatch } = await import("../api/_lib/priceWatch.ts");

const RAGAVAN = "aaaaaaaa-0000-4000-8000-000000000001";
const BOLT = "aaaaaaaa-0000-4000-8000-000000000002";
const TOKEN = "aaaaaaaa-0000-4000-8000-000000000003";

function card(id: string, name: string, usd: number | null, usdFoil: number | null = null) {
  return {
    object: "card",
    id,
    name,
    set: "mh2",
    set_name: "Modern Horizons 2",
    collector_number: id.slice(-2),
    rarity: "mythic",
    games: ["paper"],
    prices: { usd: usd == null ? null : (usd / 100).toFixed(2), usd_foil: usdFoil == null ? null : (usdFoil / 100).toFixed(2) },
  };
}

/** A Scryfall that serves one default_cards file. */
function scryfall(day: string, cards: object[]) {
  const file = gzipSync(Buffer.from(`${cards.map((c) => JSON.stringify(c)).join("\n")}\n`));
  return vi.fn(async (url: string | URL | Request) => {
    const href = String(url);
    if (href === "https://api.scryfall.com/bulk-data") {
      return new Response(
        JSON.stringify({
          data: [
            { type: "oracle_cards", jsonl_download_uri: "https://data.scryfall.io/oracle.jsonl.gz", updated_at: `${day}T09:00:00.000+00:00` },
            { type: "default_cards", jsonl_download_uri: "https://data.scryfall.io/default-cards.jsonl.gz", updated_at: `${day}T09:05:12.000+00:00` },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (href === "https://data.scryfall.io/default-cards.jsonl.gz") return new Response(new Uint8Array(file), { status: 200 });
    return new Response("not found", { status: 404 });
  });
}

const run = (day: string, cards: object[], extra: Record<string, unknown> = {}) =>
  runPriceWatch({ trigger: "schedule", fetchImpl: scryfall(day, cards) as unknown as typeof fetch, minExpectedPrintings: 1, ...extra });

const day1 = [card(RAGAVAN, "Ragavan, Nimble Pilferer", 5000, 9000), card(BOLT, "Lightning Bolt", 100, 300), card(TOKEN, "Goblin Token", 20)];

beforeEach(() => {
  state = createFakeState();
  pushes.length = 0;
  state.unique.price_watch_runs = [{ columns: ["price_date"] }];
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
  state.tables.price_watch_runs = [];
  state.tables.price_alerts = [];
  state.tables.inventory_items = [
    { id: "i1", scryfall_id: RAGAVAN, finish: "nonfoil", quantity: 2, price_cents: 5200, status: "active" },
    { id: "i2", scryfall_id: RAGAVAN, finish: "nonfoil", quantity: 1, price_cents: 4800, status: "active" },
    { id: "i3", scryfall_id: BOLT, finish: "foil", quantity: 0, price_cents: 300, status: "active" }, // sold out
    { id: "i4", scryfall_id: BOLT, finish: "nonfoil", quantity: 4, price_cents: 125, status: "archived" },
  ];
});

describe("runPriceWatch", () => {
  it("saves today's prices on the first check and alerts on nothing yet", async () => {
    const outcome = await run("2026-12-01", day1);
    expect(outcome).toMatchObject({
      status: "completed",
      run: { priceDate: "2026-12-01", status: "completed", baselineDate: null, printingsChecked: 3, inventoryAlerts: 0, marketAlerts: 0 },
    });
    expect(Object.keys(state.files)).toEqual(["daily/2026-12-01.json.gz"]);
    expect(state.files["daily/2026-12-01.json.gz"].contentType).toBe("application/gzip");
    expect(state.tables.price_alerts).toEqual([]);
    expect(pushes).toEqual([]);
  });

  it("alerts on inventory and market rises the next day, with one push per list", async () => {
    await run("2026-12-01", day1);
    const outcome = await run("2026-12-02", [
      card(RAGAVAN, "Ragavan, Nimble Pilferer", 5300, 9100), // +6%: inventory only
      card(BOLT, "Lightning Bolt", 130, 340), // +30% / +13%: market (foil copies are sold out)
      card(TOKEN, "Goblin Token", 40), // +100% but under $1
    ]);
    expect(outcome).toMatchObject({ status: "completed", run: { baselineDate: "2026-12-01", inventoryAlerts: 1, marketAlerts: 2 } });

    const rows = state.tables.price_alerts;
    expect(rows.filter((r) => r.scope === "inventory")).toEqual([
      expect.objectContaining({
        scryfall_id: RAGAVAN,
        finish: "nonfoil",
        baseline_cents: 5000,
        current_cents: 5300,
        change_pct: 6,
        in_stock_quantity: 3,
        listed_min_cents: 4800,
        listed_max_cents: 5200,
        price_date: "2026-12-02",
        baseline_date: "2026-12-01",
        set_code: "MH2",
      }),
    ]);
    expect(rows.filter((r) => r.scope === "market").map((r) => [r.card_name, r.finish, r.change_pct, r.in_stock_quantity])).toEqual([
      ["Lightning Bolt", "nonfoil", 30, 0],
      ["Lightning Bolt", "foil", 13.33, 0],
    ]);

    expect(pushes.map((p) => p.key)).toEqual(["price_alert:inventory:2026-12-02", "price_alert:market:2026-12-02"]);
    expect(pushes[0]).toMatchObject({
      title: "Price alert · 1 of your cards is up 5%+",
      body: "Ragavan, Nimble Pilferer +6%",
      url: "/admin_dashboard/market-insights?tab=price-alerts&scope=inventory",
    });
    expect(pushes[1].title).toBe("Price alert · 2 Magic cards up 10%+");
  });

  it("checks each price day once", async () => {
    await run("2026-12-01", day1);
    const fetchImpl = scryfall("2026-12-01", day1);
    const again = await runPriceWatch({ trigger: "manual", fetchImpl: fetchImpl as unknown as typeof fetch, minExpectedPrintings: 1 });
    expect(again).toEqual({ status: "skipped", reason: "already_checked", priceDate: "2026-12-01" });
    // Only the bulk-data list was read — the big file wasn't downloaded again.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(state.tables.price_watch_runs).toHaveLength(1);
  });

  it("stays quiet about a rise it already reported, until the card climbs another N%", async () => {
    await run("2026-12-01", day1);
    await run("2026-12-02", [card(RAGAVAN, "Ragavan, Nimble Pilferer", 6000), card(BOLT, "Lightning Bolt", 100)]); // +20%
    expect(state.tables.price_alerts.filter((r) => r.price_date === "2026-12-02")).toHaveLength(2); // inventory + market

    // Still +20% against Dec 1 (inside the 7-day window), but nothing new.
    const quiet = await run("2026-12-03", [card(RAGAVAN, "Ragavan, Nimble Pilferer", 6000), card(BOLT, "Lightning Bolt", 100)]);
    expect(quiet).toMatchObject({ run: { baselineDate: "2026-12-01", inventoryAlerts: 0, marketAlerts: 0 } });

    // $69.00 is 15% past the $60.00 already reported: both lists hear again.
    const louder = await run("2026-12-04", [card(RAGAVAN, "Ragavan, Nimble Pilferer", 6900), card(BOLT, "Lightning Bolt", 100)]);
    expect(louder).toMatchObject({ run: { inventoryAlerts: 1, marketAlerts: 1 } });
  });

  it("records a bad download as a failed check, and retries it", async () => {
    await expect(run("2026-12-01", day1, { minExpectedPrintings: 1000 })).rejects.toThrow(/only 3 priced paper printings/);
    expect(state.tables.price_watch_runs[0]).toMatchObject({ status: "failed", price_date: "2026-12-01" });
    expect(state.tables.price_watch_runs[0].error).toMatch(/nothing was saved/);
    expect(state.files).toEqual({});

    const retry = await run("2026-12-01", day1);
    expect(retry).toMatchObject({ status: "completed", run: { priceDate: "2026-12-01" } });
    expect(state.tables.price_watch_runs).toHaveLength(1);
  });

  it("leaves a check that's still running alone", async () => {
    state.tables.price_watch_runs.push({
      id: "r-live",
      price_date: "2026-12-01",
      status: "running",
      started_at: new Date().toISOString(),
    });
    expect(await run("2026-12-01", day1)).toEqual({ status: "skipped", reason: "in_progress", priceDate: "2026-12-01" });
  });

  it("does nothing when both lists are turned off", async () => {
    state.tables.price_watch_settings[0].inventory_enabled = false;
    state.tables.price_watch_settings[0].market_enabled = false;
    const fetchImpl = scryfall("2026-12-01", day1);
    expect(await runPriceWatch({ trigger: "schedule", fetchImpl: fetchImpl as unknown as typeof fetch })).toEqual({
      status: "skipped",
      reason: "disabled",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a download link that isn't Scryfall's", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ type: "default_cards", jsonl_download_uri: "https://evil.example/x.gz", updated_at: "2026-12-01T09:00:00Z" }] })),
    );
    await expect(runPriceWatch({ trigger: "schedule", fetchImpl: fetchImpl as unknown as typeof fetch })).rejects.toThrow(/Unexpected download host/);
    expect(state.tables.price_watch_runs).toEqual([]);
  });

  it(`keeps the ${MARKET_ALERTS_PER_CHECK} biggest market rises and counts the rest`, async () => {
    const many = Array.from({ length: MARKET_ALERTS_PER_CHECK + 20 }, (_, i) =>
      card(`bbbbbbbb-0000-4000-8000-${String(i).padStart(12, "0")}`, `Card ${i}`, 1000),
    );
    await run("2026-12-01", many);
    const risen = many.map((c, i) => ({ ...c, prices: { usd: (11 + i / 1000).toFixed(2), usd_foil: null } }));
    const outcome = await run("2026-12-02", risen);
    expect(outcome).toMatchObject({ run: { marketAlerts: MARKET_ALERTS_PER_CHECK, marketAlertsFound: MARKET_ALERTS_PER_CHECK + 20 } });
    const kept = state.tables.price_alerts.map((r) => r.change_pct as number);
    expect(Math.min(...kept)).toBeGreaterThan(10.1); // the smallest 20 rises were left out
    expect(pushes[0].title).toBe(`Price alert · ${(MARKET_ALERTS_PER_CHECK + 20).toLocaleString("en-US")} Magic cards up 10%+`);
  });

  it("trims price files, alerts and checks that are past keeping", async () => {
    state.files["daily/2026-11-15.json.gz"] = { data: Buffer.from("old") };
    state.files["daily/2026-11-25.json.gz"] = { data: Buffer.from("recent") };
    state.tables.price_watch_runs.push({ id: "r-old", price_date: "2026-07-01", status: "completed", started_at: "2026-07-01T14:00:00Z" });
    state.tables.price_alerts.push({ id: "a-old", run_id: "r-x", scope: "market", price_date: "2026-11-10", scryfall_id: BOLT, finish: "nonfoil", current_cents: 1 });
    await run("2026-12-01", day1);
    expect(Object.keys(state.files).sort()).toEqual(["daily/2026-11-25.json.gz", "daily/2026-12-01.json.gz"]);
    expect(state.tables.price_alerts.find((r) => r.id === "a-old")).toBeUndefined();
    expect(state.tables.price_watch_runs.find((r) => r.id === "r-old")).toBeUndefined();
  });

  it("passes over a saved price file it can't read", async () => {
    await run("2026-11-30", day1);
    state.files["daily/2026-11-29.json.gz"] = { data: Buffer.from("not gzip") };
    const outcome = await run("2026-12-01", [card(RAGAVAN, "Ragavan, Nimble Pilferer", 6000)]);
    expect(outcome).toMatchObject({ run: { baselineDate: "2026-11-30", inventoryAlerts: 1 } });
  });
});
