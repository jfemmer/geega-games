// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "../src/admin/components/ui/ToastProvider";
import { DEFAULT_PRICE_WATCH_SETTINGS, type PriceAlert, type PriceWatchRun } from "../src/admin/utils/priceWatch";
import { STAFF_PUSH_KINDS } from "../src/admin/utils/pushKinds";

// Market Insights → Price Alerts: the latest check, the inventory and
// all-Magic lists, "Check now", and the alert settings.

const api = vi.hoisted(() => ({ adminFetch: vi.fn() }));
vi.mock("../src/admin/repositories/apiClient", () => ({ adminFetch: api.adminFetch }));

const { MarketInsightsPage } = await import("../src/admin/pages/MarketInsightsPage");
const { PriceAlertsTab } = await import("../src/admin/pages/PriceAlertsTab");

const RUN: PriceWatchRun = {
  id: "00000000-0000-4000-8000-0000000000aa",
  priceDate: "2026-12-01",
  status: "completed",
  trigger: "schedule",
  startedAt: "2026-12-01T14:15:00Z",
  finishedAt: "2026-12-01T14:15:30Z",
  baselineDate: "2026-11-24",
  lookbackDays: 7,
  printingsChecked: 98123,
  inventoryAlerts: 1,
  marketAlerts: 2,
  marketAlertsFound: 2,
  error: null,
};

function alert(patch: Partial<PriceAlert>): PriceAlert {
  return {
    id: Math.random().toString(36).slice(2),
    runId: RUN.id,
    scope: "market",
    priceDate: "2026-12-01",
    baselineDate: "2026-11-24",
    scryfallId: "x",
    finish: "nonfoil",
    cardName: "Card",
    setCode: "MH2",
    setName: "Modern Horizons 2",
    collectorNumber: "138",
    rarity: "mythic",
    imageUrl: null,
    baselineCents: 1000,
    currentCents: 1200,
    changePct: 20,
    inStockQuantity: 0,
    listedMinCents: null,
    listedMaxCents: null,
    ...patch,
  };
}

const response = (overrides: Record<string, unknown> = {}) => ({
  settings: DEFAULT_PRICE_WATCH_SETTINGS,
  settingsUpdatedAt: "2026-12-01T00:00:00Z",
  latestRun: RUN,
  runs: [RUN],
  selectedRunId: RUN.id,
  alerts: [
    alert({ scope: "inventory", cardName: "Ragavan, Nimble Pilferer", baselineCents: 5000, currentCents: 5300, changePct: 6, inStockQuantity: 3, listedMinCents: 4800, listedMaxCents: 5200 }),
    alert({ cardName: "Lightning Bolt", finish: "foil", baselineCents: 300, currentCents: 340, changePct: 13.33, inStockQuantity: 4, listedMinCents: 325, listedMaxCents: 325 }),
    alert({ cardName: "Sol Ring", baselineCents: 100, currentCents: 140, changePct: 40 }),
  ],
  ...overrides,
});

const renderTab = (scope?: string) =>
  render(
    <ToastProvider>
      <PriceAlertsTab scope={scope} onNavigate={vi.fn()} />
    </ToastProvider>,
  );

beforeEach(() => {
  api.adminFetch.mockReset();
  window.localStorage.clear();
});
afterEach(cleanup);

describe("Price Alerts tab", () => {
  it("is a Market Insights tab that a notification can open directly", async () => {
    api.adminFetch.mockResolvedValue(response());
    render(
      <ToastProvider>
        <MarketInsightsPage query={new URLSearchParams("tab=price-alerts&scope=market")} />
      </ToastProvider>,
    );
    expect(screen.getByRole("tab", { name: "Price Alerts" })).toHaveAttribute("aria-selected", "true");
    // The market list is open, biggest rise first.
    const table = await screen.findByRole("region", { name: "Magic card price rises" });
    const names = within(table).getAllByRole("link").map((a) => a.textContent);
    expect(names).toEqual(["Sol Ring", "Lightning Bolt"]);
    expect(api.adminFetch).toHaveBeenCalledWith("/api/admin/price-alerts", { method: "GET" });
  });

  it("shows the latest check and your inventory's rises with what you charge", async () => {
    api.adminFetch.mockResolvedValueOnce(response());
    renderTab();
    expect(await screen.findByText("Up to date")).toBeTruthy();
    expect(screen.getByText(/Prices from Dec 1, compared with Nov 24: 1 of your cards and 2 Magic cards rose\./)).toBeTruthy();
    const table = screen.getByRole("region", { name: "Inventory price rises" });
    expect(within(table).getByText("Ragavan, Nimble Pilferer")).toHaveAttribute(
      "href",
      "https://scryfall.com/card/mh2/138",
    );
    expect(within(table).getByText(/3 in stock · you charge \$48\.00–\$52\.00/)).toBeTruthy();
    expect(within(table).getByText("Below market")).toBeTruthy(); // $52.00 < $53.00
    expect(within(table).getByText("+6%")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Your inventory/ })).toHaveTextContent("1");
    expect(screen.getByRole("tab", { name: /All Magic cards/ })).toHaveTextContent("2");
  });

  it("explains the first check", async () => {
    const first = { ...RUN, baselineDate: null, inventoryAlerts: 0, marketAlerts: 0, marketAlertsFound: 0 };
    api.adminFetch.mockResolvedValueOnce(response({ latestRun: first, runs: [first], alerts: [] }));
    renderTab();
    expect(await screen.findByText(/First check — today's prices are saved/)).toBeTruthy();
    expect(screen.getByText("This was the first check, so there was nothing to compare yet.")).toBeTruthy();
  });

  it("shows a failed check and lets staff run it again", async () => {
    const user = userEvent.setup();
    const failed = { ...RUN, id: "f", priceDate: "2026-12-02", status: "failed" as const, error: "Scryfall's bulk data download failed (503)." };
    api.adminFetch.mockResolvedValueOnce(response({ latestRun: failed }));
    api.adminFetch.mockResolvedValueOnce({
      ...response(),
      outcome: { status: "completed", reason: null, message: "Checked. New price alerts are below." },
    });
    renderTab();
    expect(await screen.findByText("Last check failed")).toBeTruthy();
    expect(screen.getByText(/download failed \(503\)/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Check now" }));
    expect(api.adminFetch).toHaveBeenLastCalledWith("/api/admin/price-alerts", { method: "POST", body: { action: "run" } });
    expect(await screen.findByText("Checked. New price alerts are below.")).toBeTruthy();
    expect(screen.getByText("Up to date")).toBeTruthy();
  });

  it("saves new alert levels", async () => {
    const user = userEvent.setup();
    api.adminFetch.mockResolvedValueOnce(response());
    api.adminFetch.mockResolvedValueOnce(response({ settings: { ...DEFAULT_PRICE_WATCH_SETTINGS, marketRisePct: 25, marketMinPriceCents: 500 } }));
    renderTab();
    await screen.findByText("Up to date");
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    const market = screen.getByRole("group", { name: "All Magic cards" });
    const pct = within(market).getByLabelText("Rise of at least (%)");
    await user.clear(pct);
    await user.type(pct, "25");
    const min = within(market).getByLabelText("Card now worth at least ($)");
    await user.clear(min);
    await user.type(min, "5");
    await user.click(save);

    expect(api.adminFetch).toHaveBeenLastCalledWith("/api/admin/price-alerts", {
      method: "PUT",
      body: { settings: { ...DEFAULT_PRICE_WATCH_SETTINGS, marketRisePct: 25, marketMinPriceCents: 500 } },
    });
    expect(await screen.findByText("Price alert settings saved. They apply from the next check.")).toBeTruthy();
  });

  it("won't save a percent outside 1–500", async () => {
    const user = userEvent.setup();
    api.adminFetch.mockResolvedValueOnce(response());
    renderTab();
    await screen.findByText("Up to date");
    const inventory = screen.getByRole("group", { name: "Your inventory" });
    const pct = within(inventory).getByLabelText("Rise of at least (%)");
    await user.clear(pct);
    await user.type(pct, "0");
    expect(screen.getByRole("alert")).toHaveTextContent("Your inventory: enter a whole percent from 1 to 500.");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("hides (or shows only) the cards you stock on the All Magic cards list, and remembers it", async () => {
    const user = userEvent.setup();
    api.adminFetch.mockResolvedValue(response());
    renderTab("market");
    const table = await screen.findByRole("region", { name: "Magic card price rises" });
    const names = () => within(table).queryAllByRole("link").map((a) => a.textContent);
    expect(names()).toEqual(["Sol Ring", "Lightning Bolt"]);

    await user.selectOptions(screen.getByLabelText("Show"), "Hide cards I stock");
    expect(names()).toEqual(["Sol Ring"]);
    expect(screen.getByText("Showing 1 of 2 — cards you stock are hidden.")).toBeTruthy();

    await user.selectOptions(screen.getByLabelText("Show"), "Only cards I stock");
    expect(names()).toEqual(["Lightning Bolt"]);

    // Remembered on this device.
    await user.selectOptions(screen.getByLabelText("Show"), "Hide cards I stock");
    cleanup();
    renderTab("market");
    expect(await screen.findByLabelText("Show")).toHaveValue("hide");
    expect(within(screen.getByRole("region", { name: "Magic card price rises" })).queryAllByRole("link").map((a) => a.textContent)).toEqual([
      "Sol Ring",
    ]);
  });

  it("says why the list is empty when every rise is a card you stock", async () => {
    const user = userEvent.setup();
    api.adminFetch.mockResolvedValue(
      response({ alerts: [alert({ cardName: "Lightning Bolt", inStockQuantity: 2 })] }),
    );
    renderTab("market");
    await screen.findByRole("region", { name: "Magic card price rises" });
    await user.selectOptions(screen.getByLabelText("Show"), "Hide cards I stock");
    expect(screen.getByText("Every rise here is a card you stock. Change Show to All cards to see them.")).toBeTruthy();
  });

  it("has no stock filter on your inventory list (it's all stock)", async () => {
    window.localStorage.setItem("gg-price-alerts-stock-filter", "hide");
    api.adminFetch.mockResolvedValue(response());
    renderTab("inventory");
    const table = await screen.findByRole("region", { name: "Inventory price rises" });
    expect(screen.queryByLabelText("Show")).toBeNull();
    expect(within(table).getByText("Ragavan, Nimble Pilferer")).toBeTruthy();
  });

  it("sorts by the lowest or highest rise, and remembers the choice", async () => {
    const user = userEvent.setup();
    api.adminFetch.mockResolvedValue(response());
    renderTab("market");
    const table = await screen.findByRole("region", { name: "Magic card price rises" });
    const names = () => within(table).queryAllByRole("link").map((a) => a.textContent);
    expect(screen.getByLabelText("Sort")).toHaveValue("pctHigh");
    expect(names()).toEqual(["Sol Ring", "Lightning Bolt"]); // +40%, +13.3%

    await user.selectOptions(screen.getByLabelText("Sort"), "Rise %: low to high");
    expect(names()).toEqual(["Lightning Bolt", "Sol Ring"]);

    await user.selectOptions(screen.getByLabelText("Sort"), "Rise $: high to low");
    expect(names()).toEqual(["Sol Ring", "Lightning Bolt"]); // +$0.40 vs +$0.40, then bigger %
    expect(window.localStorage.getItem("gg-price-alerts-sort")).toBe("dollarsHigh");
  });

  it("can be turned on or off per device in notification settings", () => {
    expect(STAFF_PUSH_KINDS.map((k) => k.value)).toContain("price_alert");
  });
});
