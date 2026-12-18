import { useCallback, useEffect, useRef, useState } from "react";
import { adminFetch } from "../../repositories/apiClient";
import type { ReviewReport } from "../../utils/marketIntelReview";
import type {
  AdoptedTuning,
  MiAccuracy,
  MiCardTrend,
  MiOpportunity,
  MiOwnedRow,
  MiPortfolioSummary,
  MiPosition,
  MiPrediction,
  MiReport,
  MiResultSort,
  MiRun,
  MiSetTrend,
  MiSettings,
  MiStage,
  MiStrategy,
  MiOutcome,
  MiWatchItem,
} from "../../utils/marketIntel";

// The owner-only /api/admin/market-intel endpoint (api/admin/market-intel.ts).
// Response shapes mirror api/_lib/marketIntelViews.ts.

export const MI_ENDPOINT = "/api/admin/market-intel";

export interface OverviewData {
  settings: MiSettings;
  runs: MiRun[];
  priceDate: string | null;
  openModelPredictions: number;
  todaysPredictions: MiPrediction[];
  accuracy: MiAccuracy;
  portfolio: MiPortfolioSummary[];
  owned: { cards: number; copies: number; potentialIncreaseCents: number };
}

export type PredictionRow = MiPrediction & {
  ownedQty: number;
  lowestBuyCents: number | null;
  /** TCGplayer's cheapest listing (when TCGplayer Low is on in Settings and found). */
  tcgLowCents: number | null;
  maxBuyCents: number;
};

export interface PredictionsData {
  priceDate: string | null;
  settings: MiSettings;
  rows: PredictionRow[];
}

export interface TrendsData {
  priceDate: string | null;
  generatedAt: string | null;
  historyDays: number;
  trends: { sets: MiSetTrend[]; cards: MiCardTrend[]; watchlist: MiWatchItem[] };
}

export interface ResultsData {
  filters: { strategy: MiStrategy; outcome?: MiOutcome; stage?: MiStage; sort: MiResultSort; q?: string; limit: number; offset: number };
  /** The latest price day (null before the first completed run). */
  priceDate: string | null;
  total: number;
  rows: MiPrediction[];
  outcomes: MiAccuracy["outcomes"];
  trades: MiAccuracy["trades"];
}

export interface InventoryData {
  priceDate: string | null;
  settings: MiSettings;
  sources: MiReport["sources"] | null;
  owned: MiOwnedRow[];
  opportunities: MiOpportunity[];
}

export interface PortfolioData {
  filters: { strategy: MiStrategy | null; status: "open" | "closed" | null; limit: number; offset: number };
  summary: MiPortfolioSummary[];
  total: number;
  positions: MiPosition[];
}

export interface SettingsData {
  settings: MiSettings;
  updatedAt: string | null;
  runs: MiRun[];
  versions: MiAccuracy["versions"];
  sources: MiReport["sources"] | null;
}

export interface PredictionDetail {
  prediction: MiPrediction;
  commitment: string | null;
  modelVersion: { id: number; strategy: MiStrategy; code: string; params: Record<string, unknown>; created_at: string } | null;
  trades: Record<string, unknown>[];
  path: { start_date: string; market_cents: (number | null)[] } | null;
  matched: { id: number; card_name: string; set_code: string; strategy: MiStrategy } | null;
}

export interface RunResponse extends SettingsData {
  outcome: { status: string; message: string };
}

export interface ReviewData {
  /** The review shown (null before the first one). */
  date: string | null;
  latest: string | null;
  /** Reviews on hand, newest first. */
  dates: string[];
  report: ReviewReport | null;
  adopted: AdoptedTuning | null;
}

export function miUrl(view: string, params: Record<string, string | number | undefined | null> = {}): string {
  const q = new URLSearchParams({ view });
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") q.set(k, String(v));
  return `${MI_ENDPOINT}?${q.toString()}`;
}

export function getView<T>(view: string, params?: Record<string, string | number | undefined | null>): Promise<T> {
  return adminFetch<T>(miUrl(view, params), { method: "GET" });
}

export function saveSettings(settings: MiSettings): Promise<SettingsData> {
  return adminFetch<SettingsData>(MI_ENDPOINT, { method: "PUT", body: { settings } });
}

export function runNow(): Promise<RunResponse> {
  return adminFetch<RunResponse>(MI_ENDPOINT, { method: "POST", body: { action: "run" } });
}

/** Starts using the latest Daily Review's proven suggestion from the next run. */
export function adoptSuggestion(variant: string, date: string): Promise<RunResponse> {
  return adminFetch<RunResponse>(MI_ENDPOINT, { method: "POST", body: { action: "adopt", variant, date } });
}

/** Back to the original weights from the next run. */
export function resetModel(): Promise<RunResponse> {
  return adminFetch<RunResponse>(MI_ENDPOINT, { method: "POST", body: { action: "reset_model" } });
}

/**
 * Loads a view, again whenever its parameters change or reload() is called.
 * While a newer request is out, the last data stays on screen (loading is
 * true); a stale answer never overwrites a newer one.
 */
export function useMiView<T>(view: string, params: Record<string, string | number | undefined | null> = {}) {
  const key = miUrl(view, params);
  const [nonce, setNonce] = useState(0);
  const want = `${key}#${nonce}`;
  const [state, setState] = useState<{ want: string; data: T | null; error: string | null }>({ want: "", data: null, error: null });
  const waiters = useRef<(() => void)[]>([]);

  useEffect(() => {
    let live = true;
    adminFetch<T>(key, { method: "GET" })
      .then(
        (data) => {
          if (live) setState({ want, data, error: null });
        },
        (err: unknown) => {
          if (live) setState((s) => ({ want, data: s.data, error: err instanceof Error ? err.message : "Could not load this page." }));
        },
      )
      .finally(() => {
        if (!live) return;
        const done = waiters.current;
        waiters.current = [];
        done.forEach((resolve) => resolve());
      });
    return () => {
      live = false;
    };
  }, [key, want]);

  const reload = useCallback(
    () =>
      new Promise<void>((resolve) => {
        waiters.current.push(resolve);
        setNonce((n) => n + 1);
      }),
    [],
  );
  const setData = useCallback((data: T) => setState((s) => ({ ...s, data })), []);

  return { data: state.data, setData, error: state.want === want ? state.error : null, loading: state.want !== want, reload };
}
