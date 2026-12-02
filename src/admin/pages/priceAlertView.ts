// Market Insights → Price Alerts: sorting the lists and the "cards I stock"
// filter on the All Magic cards list. Each choice is remembered on this
// device, like the Orders and Trades sorts. Pure functions (plus the two
// storage helpers); PriceAlertsTab.tsx renders them.

import type { PriceAlert } from "../utils/priceWatch";

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

export type PriceAlertSort = "pctHigh" | "pctLow" | "dollarsHigh" | "dollarsLow" | "priceHigh" | "priceLow" | "name";

export const PRICE_ALERT_SORTS: readonly { value: PriceAlertSort; label: string }[] = [
  { value: "pctHigh", label: "Rise %: high to low" },
  { value: "pctLow", label: "Rise %: low to high" },
  { value: "dollarsHigh", label: "Rise $: high to low" },
  { value: "dollarsLow", label: "Rise $: low to high" },
  { value: "priceHigh", label: "Price: high to low" },
  { value: "priceLow", label: "Price: low to high" },
  { value: "name", label: "Card name (A–Z)" },
];

export const DEFAULT_PRICE_ALERT_SORT: PriceAlertSort = "pctHigh";

export function isPriceAlertSort(value: unknown): value is PriceAlertSort {
  return PRICE_ALERT_SORTS.some((s) => s.value === value);
}

/** Whether the All Magic cards list shows cards we have in stock. */
export type StockFilter = "all" | "hide" | "only";

export const STOCK_FILTERS: readonly { value: StockFilter; label: string }[] = [
  { value: "all", label: "All cards" },
  { value: "hide", label: "Hide cards I stock" },
  { value: "only", label: "Only cards I stock" },
];

export function isStockFilter(value: unknown): value is StockFilter {
  return STOCK_FILTERS.some((f) => f.value === value);
}

export function matchesStockFilter(alert: Pick<PriceAlert, "inStockQuantity">, filter: StockFilter): boolean {
  if (filter === "hide") return alert.inStockQuantity === 0;
  if (filter === "only") return alert.inStockQuantity > 0;
  return true;
}

/** Card name or set name contains the text, or it's the exact set code. */
export function matchesSearch(alert: Pick<PriceAlert, "cardName" | "setCode" | "setName">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return (
    alert.cardName.toLowerCase().includes(q) ||
    alert.setCode.toLowerCase() === q ||
    (alert.setName ?? "").toLowerCase().includes(q)
  );
}

const gain = (a: PriceAlert) => a.currentCents - a.baselineCents;
const byName = (a: PriceAlert, b: PriceAlert) => collator.compare(a.cardName, b.cardName);

/** A new array in the chosen order. Ties go to the pricier card, then the name. */
export function sortPriceAlerts<T extends PriceAlert>(alerts: readonly T[], sort: PriceAlertSort): T[] {
  const pricierFirst = (a: T, b: T) => b.currentCents - a.currentCents || byName(a, b);
  return [...alerts].sort((a, b) => {
    switch (sort) {
      case "pctLow":
        return a.changePct - b.changePct || pricierFirst(a, b);
      case "dollarsHigh":
        return gain(b) - gain(a) || b.changePct - a.changePct || byName(a, b);
      case "dollarsLow":
        return gain(a) - gain(b) || a.changePct - b.changePct || byName(a, b);
      case "priceHigh":
        return pricierFirst(a, b);
      case "priceLow":
        return a.currentCents - b.currentCents || byName(a, b);
      case "name":
        return byName(a, b) || pricierFirst(a, b);
      default:
        return b.changePct - a.changePct || pricierFirst(a, b);
    }
  });
}

/* --------------------------- Remembered choices --------------------------- */

const SORT_KEY = "gg-price-alerts-sort";
const STOCK_FILTER_KEY = "gg-price-alerts-stock-filter";

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null; // Storage blocked: use the default.
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Not remembered, but still used for this visit.
  }
}

export function loadPriceAlertSort(): PriceAlertSort {
  const v = read(SORT_KEY);
  return isPriceAlertSort(v) ? v : DEFAULT_PRICE_ALERT_SORT;
}
export const savePriceAlertSort = (sort: PriceAlertSort) => write(SORT_KEY, sort);

export function loadStockFilter(): StockFilter {
  const v = read(STOCK_FILTER_KEY);
  return isStockFilter(v) ? v : "all";
}
export const saveStockFilter = (filter: StockFilter) => write(STOCK_FILTER_KEY, filter);
