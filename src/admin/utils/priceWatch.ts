// Price alerts: shared by the daily job (api/_lib/priceWatch.ts), the admin
// API (api/admin/price-alerts.ts) and the Market Insights → Price Alerts tab.
// Mirrors public.price_watch_settings / price_watch_runs / price_alerts
// (supabase/migrations/20261201220000_price_alerts.sql).
// Pure module — no browser or Node APIs.

export type PriceAlertScope = "inventory" | "market";

export const PRICE_ALERT_SCOPES: { value: PriceAlertScope; label: string }[] = [
  { value: "inventory", label: "Your inventory" },
  { value: "market", label: "All Magic cards" },
];

export interface PriceWatchSettings {
  inventoryEnabled: boolean;
  /** Alert when an inventory card's market price rose at least this many percent. */
  inventoryRisePct: number;
  /** …and is now worth at least this much (cents). */
  inventoryMinPriceCents: number;
  marketEnabled: boolean;
  marketRisePct: number;
  marketMinPriceCents: number;
  /** Compare with the price this many days earlier. */
  lookbackDays: PriceWatchLookback;
}

export const PRICE_WATCH_LOOKBACKS = [
  { value: 1, label: "1 day earlier (daily movers)" },
  { value: 7, label: "7 days earlier (catches slow climbs too)" },
] as const;

export type PriceWatchLookback = (typeof PRICE_WATCH_LOOKBACKS)[number]["value"];

export const DEFAULT_PRICE_WATCH_SETTINGS: PriceWatchSettings = {
  inventoryEnabled: true,
  inventoryRisePct: 5,
  inventoryMinPriceCents: 50,
  marketEnabled: true,
  marketRisePct: 10,
  marketMinPriceCents: 100,
  lookbackDays: 7,
};

export const RISE_PCT_MIN = 1;
export const RISE_PCT_MAX = 500;
/** $100,000 — matches the table's check constraint. */
export const MIN_PRICE_CENTS_MAX = 10_000_000;

/** Most market alerts kept per check (the biggest rises). Inventory alerts are never capped. */
export const MARKET_ALERTS_PER_CHECK = 500;

function isWholeNumberBetween(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

export function isPriceWatchLookback(value: unknown): value is PriceWatchLookback {
  return PRICE_WATCH_LOOKBACKS.some((l) => l.value === value);
}

export type SettingsValidation =
  | { ok: true; settings: PriceWatchSettings }
  | { ok: false; error: string };

/** Checks a full settings object from the admin form (or API body). */
export function validatePriceWatchSettings(input: unknown): SettingsValidation {
  if (!input || typeof input !== "object") return { ok: false, error: "Settings are missing." };
  const s = input as Record<string, unknown>;
  if (typeof s.inventoryEnabled !== "boolean" || typeof s.marketEnabled !== "boolean") {
    return { ok: false, error: "Choose whether each alert is on or off." };
  }
  for (const [key, label] of [
    ["inventoryRisePct", "Your inventory"],
    ["marketRisePct", "All Magic cards"],
  ] as const) {
    if (!isWholeNumberBetween(s[key], RISE_PCT_MIN, RISE_PCT_MAX)) {
      return { ok: false, error: `${label}: enter a whole percent from ${RISE_PCT_MIN} to ${RISE_PCT_MAX}.` };
    }
  }
  for (const [key, label] of [
    ["inventoryMinPriceCents", "Your inventory"],
    ["marketMinPriceCents", "All Magic cards"],
  ] as const) {
    if (!isWholeNumberBetween(s[key], 0, MIN_PRICE_CENTS_MAX)) {
      return { ok: false, error: `${label}: enter a minimum price from $0 to $100,000.` };
    }
  }
  if (!isPriceWatchLookback(s.lookbackDays)) {
    return { ok: false, error: "Choose 1 or 7 days to compare against." };
  }
  return {
    ok: true,
    settings: {
      inventoryEnabled: s.inventoryEnabled,
      inventoryRisePct: s.inventoryRisePct as number,
      inventoryMinPriceCents: s.inventoryMinPriceCents as number,
      marketEnabled: s.marketEnabled,
      marketRisePct: s.marketRisePct as number,
      marketMinPriceCents: s.marketMinPriceCents as number,
      lookbackDays: s.lookbackDays,
    },
  };
}

/** price_watch_settings row → PriceWatchSettings. */
export function settingsFromRow(row: {
  inventory_enabled: boolean;
  inventory_rise_pct: number;
  inventory_min_price_cents: number;
  market_enabled: boolean;
  market_rise_pct: number;
  market_min_price_cents: number;
  lookback_days: number;
}): PriceWatchSettings {
  return {
    inventoryEnabled: row.inventory_enabled,
    inventoryRisePct: row.inventory_rise_pct,
    inventoryMinPriceCents: row.inventory_min_price_cents,
    marketEnabled: row.market_enabled,
    marketRisePct: row.market_rise_pct,
    marketMinPriceCents: row.market_min_price_cents,
    lookbackDays: isPriceWatchLookback(row.lookback_days) ? row.lookback_days : DEFAULT_PRICE_WATCH_SETTINGS.lookbackDays,
  };
}

/** PriceWatchSettings → price_watch_settings columns. */
export function settingsToRow(s: PriceWatchSettings) {
  return {
    inventory_enabled: s.inventoryEnabled,
    inventory_rise_pct: s.inventoryRisePct,
    inventory_min_price_cents: s.inventoryMinPriceCents,
    market_enabled: s.marketEnabled,
    market_rise_pct: s.marketRisePct,
    market_min_price_cents: s.marketMinPriceCents,
    lookback_days: s.lookbackDays,
  };
}

export type PriceWatchRunStatus = "running" | "completed" | "failed";

export interface PriceWatchRun {
  id: string;
  priceDate: string;
  status: PriceWatchRunStatus;
  trigger: "schedule" | "manual";
  startedAt: string;
  finishedAt: string | null;
  baselineDate: string | null;
  lookbackDays: number;
  printingsChecked: number;
  inventoryAlerts: number;
  marketAlerts: number;
  marketAlertsFound: number;
  error: string | null;
}

export interface PriceAlert {
  id: string;
  runId: string;
  scope: PriceAlertScope;
  priceDate: string;
  baselineDate: string;
  scryfallId: string;
  finish: string;
  cardName: string;
  setCode: string;
  setName: string | null;
  collectorNumber: string;
  rarity: string | null;
  imageUrl: string | null;
  baselineCents: number;
  currentCents: number;
  changePct: number;
  inStockQuantity: number;
  listedMinCents: number | null;
  listedMaxCents: number | null;
}

/** "+18.2%" (one decimal under 100%, whole numbers above). */
export function formatRisePct(pct: number): string {
  const rounded = pct >= 100 ? Math.round(pct) : Math.round(pct * 10) / 10;
  return `+${rounded.toLocaleString("en-US")}%`;
}

/** "2026-11-24" → "Nov 24" (price days are calendar dates, read in UTC). */
export function formatPriceDate(date: string, withYear = false): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
}

/** Scryfall's page for a printing. */
export function scryfallCardUrl(setCode: string, collectorNumber: string): string {
  return `https://scryfall.com/card/${encodeURIComponent(setCode.toLowerCase())}/${encodeURIComponent(collectorNumber)}`;
}

/**
 * True when we're charging less than the market now says for every copy
 * (the highest listed price is below the new market price).
 */
export function isBelowMarket(alert: Pick<PriceAlert, "listedMaxCents" | "currentCents" | "inStockQuantity">): boolean {
  return alert.inStockQuantity > 0 && alert.listedMaxCents != null && alert.listedMaxCents < alert.currentCents;
}

/** Where the bell and push notifications open, e.g. scope=inventory. */
export function priceAlertsAdminPath(scope?: PriceAlertScope): string {
  return `/admin_dashboard/market-insights?tab=price-alerts${scope ? `&scope=${scope}` : ""}`;
}

/** "Your inventory: up 5%+ · worth $0.50+" — one line describing a scope's rule. */
export function describeRule(settings: PriceWatchSettings, scope: PriceAlertScope): string {
  const pct = scope === "inventory" ? settings.inventoryRisePct : settings.marketRisePct;
  const min = scope === "inventory" ? settings.inventoryMinPriceCents : settings.marketMinPriceCents;
  const days = settings.lookbackDays === 1 ? "since yesterday" : `over ${settings.lookbackDays} days`;
  const minText = min > 0 ? `, now worth $${(min / 100).toFixed(2)}+` : "";
  return `Up ${pct}%+ ${days}${minText}`;
}
