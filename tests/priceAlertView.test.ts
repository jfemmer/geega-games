import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PRICE_ALERT_SORTS,
  loadPriceAlertSort,
  loadStockFilter,
  matchesSearch,
  matchesStockFilter,
  savePriceAlertSort,
  saveStockFilter,
  sortPriceAlerts,
} from "../src/admin/pages/priceAlertView";
import type { PriceAlert } from "../src/admin/utils/priceWatch";

// Sorting and the "cards I stock" filter on Market Insights → Price Alerts.

function alert(cardName: string, baselineCents: number, currentCents: number, inStockQuantity = 0): PriceAlert {
  return {
    id: cardName,
    runId: "r",
    scope: "market",
    priceDate: "2026-12-02",
    baselineDate: "2026-12-01",
    scryfallId: cardName,
    finish: "nonfoil",
    cardName,
    setCode: "MH2",
    setName: "Modern Horizons 2",
    collectorNumber: "1",
    rarity: null,
    imageUrl: null,
    baselineCents,
    currentCents,
    changePct: Math.round(((currentCents - baselineCents) / baselineCents) * 10000) / 100,
    inStockQuantity,
    listedMinCents: null,
    listedMaxCents: null,
  };
}

// +50% ($1 rise, $3), +10% ($5 rise, $55), +25% ($25 rise, $125), +10% ($0.20 rise, $2.20)
const cards = [alert("Bolt", 200, 300), alert("Ragavan", 5000, 5500, 2), alert("Ring", 10000, 12500), alert("Opt", 200, 220)];
const order = (sort: Parameters<typeof sortPriceAlerts>[1]) => sortPriceAlerts(cards, sort).map((c) => c.cardName);

describe("sortPriceAlerts", () => {
  it("sorts by rise, highest or lowest first", () => {
    expect(order("pctHigh")).toEqual(["Bolt", "Ring", "Ragavan", "Opt"]); // ties: pricier first
    expect(order("pctLow")).toEqual(["Ragavan", "Opt", "Ring", "Bolt"]);
    expect(order("dollarsHigh")).toEqual(["Ring", "Ragavan", "Bolt", "Opt"]);
    expect(order("dollarsLow")).toEqual(["Opt", "Bolt", "Ragavan", "Ring"]);
  });

  it("sorts by price and name", () => {
    expect(order("priceHigh")).toEqual(["Ring", "Ragavan", "Bolt", "Opt"]);
    expect(order("priceLow")).toEqual(["Opt", "Bolt", "Ragavan", "Ring"]);
    expect(order("name")).toEqual(["Bolt", "Opt", "Ragavan", "Ring"]);
  });

  it("leaves the list it was given alone", () => {
    const before = cards.map((c) => c.cardName);
    sortPriceAlerts(cards, "pctLow");
    expect(cards.map((c) => c.cardName)).toEqual(before);
    expect(PRICE_ALERT_SORTS.map((s) => s.label)).toContain("Rise %: low to high");
  });
});

describe("filters", () => {
  it("hides or keeps only the cards we stock", () => {
    expect(cards.filter((c) => matchesStockFilter(c, "hide")).map((c) => c.cardName)).toEqual(["Bolt", "Ring", "Opt"]);
    expect(cards.filter((c) => matchesStockFilter(c, "only")).map((c) => c.cardName)).toEqual(["Ragavan"]);
    expect(cards.filter((c) => matchesStockFilter(c, "all"))).toHaveLength(4);
  });

  it("searches card name, set name, or exact set code", () => {
    expect(matchesSearch(cards[1], "raga")).toBe(true);
    expect(matchesSearch(cards[1], "horizons")).toBe(true);
    expect(matchesSearch(cards[1], "mh2")).toBe(true);
    expect(matchesSearch(cards[1], "mh")).toBe(false);
    expect(matchesSearch(cards[1], "  ")).toBe(true);
  });
});

describe("remembered choices", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("defaults, then remembers, and ignores anything unknown", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    });
    expect(loadPriceAlertSort()).toBe("pctHigh");
    expect(loadStockFilter()).toBe("all");
    savePriceAlertSort("dollarsLow");
    saveStockFilter("hide");
    expect(loadPriceAlertSort()).toBe("dollarsLow");
    expect(loadStockFilter()).toBe("hide");
    store.set("gg-price-alerts-sort", "pct"); // an old or hand-edited value
    expect(loadPriceAlertSort()).toBe("pctHigh");
  });

  it("still works when storage is blocked", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {
          throw new Error("blocked");
        },
      },
    });
    expect(loadStockFilter()).toBe("all");
    expect(() => saveStockFilter("only")).not.toThrow();
  });
});
