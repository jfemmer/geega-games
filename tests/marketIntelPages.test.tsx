// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "../src/admin/components/ui/ToastProvider";
import { DEFAULT_MI_SETTINGS, DEFAULT_TUNING, type MiPrediction, type MiRun } from "../src/admin/utils/marketIntel";
import { variantById, type ReviewReport } from "../src/admin/utils/marketIntelReview";

// The owner-only Market Intelligence pages: hidden from staff (page and
// sidebar), every subsection renders its data, Run now, the prediction record
// drawer, and the settings form (dollars in, cents out; new model version
// warning; validation).

const auth = vi.hoisted(() => ({ role: "admin" as string | null }));
vi.mock("../src/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: auth.role ? { user: { id: "u", app_metadata: { role: auth.role } } } : null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
  },
}));
const api = vi.hoisted(() => ({ adminFetch: vi.fn() }));
vi.mock("../src/admin/repositories/apiClient", () => ({ adminFetch: api.adminFetch }));

const { MarketIntelPage } = await import("../src/admin/pages/marketIntel/MarketIntelPage");
const { Sidebar } = await import("../src/admin/components/layout/Sidebar");
const { navItemsFor } = await import("../src/admin/components/layout/nav");

const RUN: MiRun = {
  id: 1,
  priceDate: "2026-12-09",
  status: "completed",
  trigger: "schedule",
  startedAt: "2026-12-09T15:40:00Z",
  finishedAt: "2026-12-09T15:40:40Z",
  attempts: 1,
  historyDays: 9,
  printingsChecked: 102337,
  modelPredictions: 2,
  momentumPredictions: 20,
  controlPredictions: 2,
  evaluationsRecorded: 0,
  exitsRecorded: 0,
  sourcingStatus: "completed",
  sourcingNote: null,
  predictionsDigest: "a".repeat(64),
  error: null,
};

function pred(id: number, extra: Partial<MiPrediction> = {}): MiPrediction {
  return {
    id,
    strategy: "model",
    modelVersionId: 1,
    priceDate: "2026-12-09",
    recordedAt: "2026-12-09T15:40:30Z",
    scryfallId: `aaaaaaaa-0000-4000-8000-00000000000${id}`,
    finish: "nonfoil",
    oracleId: null,
    cardName: id === 1 ? "Ragavan, Nimble Pilferer" : "The One Ring",
    setCode: "MH2",
    setName: "Modern Horizons 2",
    collectorNumber: String(id),
    rarity: "mythic",
    tcgplayerId: 240000 + id,
    entryCents: 5000,
    targetPct: 20,
    targetCents: 6000,
    windowDays: 30,
    stage: id === 1 ? "pre_spike" : "in_spike",
    score: id === 1 ? 81.5 : 62,
    features: { c1: 2, c3: 8, c7: 18, c14: 20, c30: null, up7: 6, down7: 0, jump7: 3, vol14: 1.2, breadth: 2, sPersistence: 25, sPenalty: 0 },
    matchedTo: null,
    checkpoints: id === 1 ? { "1": { date: "2026-12-10", cents: 5200, changePct: 4, hit: false }, "2": { date: "2026-12-11", cents: 6100, changePct: 22, hit: true } } : {},
    latestHorizon: id === 1 ? 2 : null,
    latestChangePct: id === 1 ? 22 : null,
    bestChangePct: id === 1 ? 22 : null,
    firstHitHorizon: id === 1 ? 2 : null,
    outcome: id === 1 ? "hit" : "pending",
    final: false,
    buyCashCents: -5100,
    profitPriceCents: 7400,
    sellDate: null,
    sellPriceCents: null,
    sellCashCents: null,
    sellReason: null,
    netCents: null,
    lastCents: id === 1 ? 6100 : 5000,
    lastDate: "2026-12-11",
    ...extra,
  };
}

const ACCURACY = {
  byHorizon: [
    { strategy: "model", horizonDays: 1, n: 2, priced: 2, hits: 1, avgChangePct: 6, medianChangePct: 6, rose: 2, fell: 0 },
    { strategy: "control", horizonDays: 1, n: 2, priced: 2, hits: 0, avgChangePct: 0.4, medianChangePct: 0.4, rose: 1, fell: 1 },
  ],
  outcomes: [
    { strategy: "model", stage: "pre_spike", outcome: "hit", n: 1 },
    { strategy: "model", stage: "in_spike", outcome: "pending", n: 1 },
  ],
  trades: [{ strategy: "model", positions: 2, closed: 1, profitable: 1, realizedCents: 900, closedCostCents: 5100, openCostCents: 5100, tookProfit: 1 }],
  calibration: [{ band: "75–84", decided: 1, hits: 1, avgBestChangePct: 22 }],
  predictions: 4,
  firstPriceDate: "2026-12-09",
  versions: [{ id: 1, strategy: "model", code: "heuristic-v1", params: { targetPct: 20 }, createdAt: "2026-12-09T15:40:00Z" }],
  comparisons: [{ horizonDays: 1, vsControl: { diffPts: 50, pValue: 0.12, enoughData: false }, vsMomentum: null }],
};
const PORTFOLIO_SUMMARY = [
  { strategy: "model", positions: 2, openPositions: 1, closedPositions: 1, winners: 1, investedCents: 10200, realizedCents: 900, openCostCents: 5100, openValueCents: 5200, unrealizedCents: 100 },
];
const OWNED = {
  key: "k",
  scryfallId: pred(1).scryfallId,
  finish: "nonfoil",
  cardName: "Ragavan, Nimble Pilferer",
  setCode: "MH2",
  setName: "Modern Horizons 2",
  collectorNumber: "1",
  quantity: 3,
  avgCostCents: 3000,
  costKnownQty: 2,
  listedMinCents: 5500,
  listedMaxCents: 5500,
  currentCents: 5600,
  predictedCents: 6000,
  potentialIncreaseCents: 1200,
  prediction: pred(1),
  advice: { action: "hold", reason: "Predicted to rise. Hold rather than discount it." },
  lowestBuyCents: 5400,
  maxBuyCents: 3700,
};
const SETTINGS_VIEW = { settings: DEFAULT_MI_SETTINGS, updatedAt: null, runs: [RUN], versions: ACCURACY.versions, sources: { cardkingdom: "ok: 2 of 2 found", tcgcsv: "off", checkedAt: null } };
let settingsData: typeof SETTINGS_VIEW = SETTINGS_VIEW;

const BREADTH_UP = variantById("breadth_up")!.apply(DEFAULT_TUNING);
const REVIEW_REPORT: ReviewReport = {
  v: 1,
  date: "2026-12-20",
  generatedAt: "2026-12-20T15:41:00.000Z",
  targetPct: 20,
  perDay: 20,
  horizon: 14,
  days: 12,
  cards: 20_400,
  coverage: [
    { horizon: 7, days: 19, cards: 32_000, first: "2026-12-01", last: "2026-12-13" },
    { horizon: 14, days: 12, cards: 20_400, first: "2026-12-01", last: "2026-12-06" },
    { horizon: 30, days: 0, cards: 0, first: null, last: null },
  ],
  upcoming: ["30-day results start Dec 31."],
  groups: [
    { id: "all", label: "Every card at the minimum price or more", n: 348_000, hits: 6960, avgBestPct: null },
    { id: "rising", label: "Every rising card (what the model chooses from)", n: 20_400, hits: 1020, avgBestPct: 4 },
    { id: "momentum", label: "The day's 20 biggest 7-day risers", n: 240, hits: 12, avgBestPct: 3.3 },
    { id: "model", label: "The model's top 20 picks a day", n: 240, hits: 12, avgBestPct: 5 },
  ],
  signals: [
    { signal: "breadth", signalLabel: "Other printings rising", bucket: "3", bucketLabel: "3 or more", n: 360, hits: 60, rate: 0.1667, lift: 3.33, evidence: "strong", sentence: "Cards with 3 or more other printings rising reached +20% 3.3× as often as the average rising card (16.7% vs 5.0%, 360 cards)." },
    { signal: "breadth", signalLabel: "Other printings rising", bucket: "0", bucketLabel: "None", n: 1080, hits: 24, rate: 0.0222, lift: 0.44, evidence: "strong", sentence: "Cards with no other printings rising reached +20% less often than the average rising card (2.2% vs 5.0%, 1,080 cards)." },
    { signal: "rarity", signalLabel: "Rarity", bucket: "mythic", bucketLabel: "Mythic", n: 300, hits: 12, rate: 0.04, lift: 0.8, evidence: "early", sentence: "Mythic rares reached +20% less often than the average rising card (4.0% vs 5.0%, 300 cards)." },
  ],
  calibration: [
    { band: "85+", label: "85 and up", n: 480, hits: 72, rate: 0.15 },
    { band: "lt45", label: "Under 45", n: 7200, hits: 216, rate: 0.03 },
  ],
  variants: [
    { id: "breadth_up", label: "More weight on other printings rising", description: "Doubles the points for other printings of the card rising too, then rescales the score to 100.", picks: 240, hits: 48, rate: 0.2, diffPts: 15, pValue: 0.001, olderBetter: true, newerBetter: true, status: "proven" },
    { id: "finish_up", label: "More weight on the other finish rising", description: "Doubles…", picks: 100, hits: 6, rate: 0.06, diffPts: 1, pValue: 0.3, olderBetter: true, newerBetter: false, status: "testing" },
    { id: "persistence_off", label: "Ignore how many days it rose", description: "Drops…", picks: 240, hits: 0, rate: 0, diffPts: -5, pValue: 0.99, olderBetter: false, newerBetter: false, status: "worse" },
  ],
  suggestion: {
    variant: "breadth_up",
    label: "More weight on other printings rising",
    description: "Doubles the points for other printings of the card rising too, then rescales the score to 100.",
    horizon: 14,
    days: 12,
    picks: 240,
    hits: 48,
    currentPicks: 240,
    currentHits: 12,
    pValue: 0.001,
    tuning: BREADTH_UP,
  },
  current: { label: "Original model (heuristic-v1)", variant: null, adoptedAt: null, comparingSince: "2026-12-01" },
  winners: [{ id: 7, scryfallId: pred(1).scryfallId, finish: "nonfoil", cardName: "Ragavan, Nimble Pilferer", setCode: "MH2", collectorNumber: "1", priceDate: "2026-12-09", entryCents: 5000, bestPct: 22, outcome: "hit", score: 81.5, reasons: ["2 other printings rising", "up 6 of the last 7 days"] }],
  misses: [{ scryfallId: pred(2).scryfallId, finish: "foil", cardName: "The One Ring", setCode: "LTR", collectorNumber: "246", date: "2026-12-05", horizon: 14, entryCents: 4000, bestPct: 64, score: 41, rank: 210, reasons: ["3 other printings rising"] }],
  trend: [
    { weekOf: "2026-11-30", picks: 120, hits: 6 },
    { weekOf: "2026-12-07", picks: 120, hits: 6 },
  ],
  lessons: ["Over 12 days of 14-day results, the model's top 20 a day reached +20% 5.0% of the time, vs 5.0% for every rising card and 5.0% for the biggest 7-day risers.", "Suggested change: more weight on other printings rising."],
};
const REVIEW_VIEW = { date: "2026-12-20", latest: "2026-12-20", dates: ["2026-12-20", "2026-12-19"], report: REVIEW_REPORT, adopted: null };
let reviewData: unknown = REVIEW_VIEW;

function respond(url: string, init?: { method: string; body?: unknown }) {
  if (init?.method === "POST") return Promise.resolve({ ...SETTINGS_VIEW, outcome: { status: "completed", message: "Done. 2 predictions recorded, 0 checkpoints checked." } });
  if (init?.method === "PUT") return Promise.resolve({ ...SETTINGS_VIEW, settings: (init.body as { settings: typeof DEFAULT_MI_SETTINGS }).settings });
  const view = new URL(url, "https://x.test").searchParams.get("view");
  switch (view) {
    case "overview":
      return Promise.resolve({ settings: DEFAULT_MI_SETTINGS, runs: [RUN], priceDate: "2026-12-09", openModelPredictions: 2, todaysPredictions: [pred(1), pred(2)], accuracy: ACCURACY, portfolio: PORTFOLIO_SUMMARY, owned: { cards: 1, copies: 3, potentialIncreaseCents: 1200 } });
    case "predictions":
      return Promise.resolve({ priceDate: "2026-12-11", settings: DEFAULT_MI_SETTINGS, rows: [{ ...pred(1), ownedQty: 3, lowestBuyCents: 5400, maxBuyCents: 3700 }, { ...pred(2), ownedQty: 0, lowestBuyCents: null, maxBuyCents: 3700 }] });
    case "trends":
      return Promise.resolve({
        priceDate: "2026-12-09",
        generatedAt: "2026-12-09T15:40:40Z",
        historyDays: 9,
        trends: {
          sets: [{ setCode: "MH2", setName: "Modern Horizons 2", risers: 14, priced: 300, medianRisePct: 12.5, topCards: ["Ragavan, Nimble Pilferer"] }],
          cards: [{ oracleId: "o1", name: "Sol Ring", printingsRising: 6, medianRisePct: 11, maxCents: 2500, scryfallId: pred(1).scryfallId }],
          watchlist: [{ scryfallId: pred(2).scryfallId, finish: "foil", name: "Opt", setCode: "XLN", setName: "Ixalan", collectorNumber: "65", rarity: "common", cents: 600, score: 44, stage: "pre_spike", c1: 1, c3: 3, c7: 7, c14: 8, reason: "below_threshold" }],
        },
      });
    case "results":
      return Promise.resolve({
        filters: { strategy: "model", sort: "newest", limit: 50, offset: 0 },
        priceDate: "2026-12-11",
        total: 2,
        rows: [pred(1), pred(2)],
        outcomes: ACCURACY.outcomes,
        trades: ACCURACY.trades,
      });
    case "inventory":
      return Promise.resolve({
        priceDate: "2026-12-09",
        settings: DEFAULT_MI_SETTINGS,
        sources: SETTINGS_VIEW.sources,
        owned: [OWNED],
        opportunities: [
          {
            prediction: pred(1),
            sourcing: { tcgplayerId: 240001, tcgMarketCents: 5600, tcgLowCents: null, ck: { url: "https://www.cardkingdom.com/mtg/x", nmCents: 5400, nmQty: 2, cheapest: { condition: "EX", cents: 4400, qty: 1 } } },
            ownedQty: 3,
            lowestBuyCents: 5400,
            lowestBuySource: "cardkingdom",
            maxBuyCents: 3700,
            estProfitCents: -1250,
            profitBasis: "verified",
          },
        ],
      });
    case "portfolio":
      return Promise.resolve({
        filters: { strategy: "model", status: null, limit: 50, offset: 0 },
        summary: PORTFOLIO_SUMMARY,
        total: 1,
        positions: [{ ...pred(1), buyCashCents: -5100, quantity: 1, markCents: 5000, sellDate: null }],
      });
    case "accuracy":
      return Promise.resolve(ACCURACY);
    case "settings":
      return Promise.resolve(settingsData);
    case "review":
      return Promise.resolve(reviewData);
    case "prediction":
      return Promise.resolve({
        prediction: pred(1),
        commitment: "f".repeat(64),
        modelVersion: { id: 1, strategy: "model", code: "heuristic-v1", params: {}, created_at: "2026-12-09T15:40:00Z" },
        trades: [{ side: "buy", trade_date: "2026-12-09", price_cents: 5000, shipping_cents: 100 }],
        path: { start_date: "2026-12-09", market_cents: [5000, 5200, 6100] },
        matched: { id: 9, card_name: "Grim Lavamancer", set_code: "MH2", strategy: "control" },
      });
  }
  return Promise.reject(new Error(`unexpected ${url}`));
}

const show = (path: string, onNavigate = vi.fn()) =>
  render(
    <ToastProvider>
      <MarketIntelPage path={path} onNavigate={onNavigate} />
    </ToastProvider>,
  );

beforeEach(() => {
  auth.role = "admin";
  settingsData = SETTINGS_VIEW;
  reviewData = REVIEW_VIEW;
  api.adminFetch.mockReset();
  api.adminFetch.mockImplementation(respond);
});
afterEach(() => cleanup());

describe("owner only", () => {
  it("shows staff an owner-only message and asks the server for nothing", async () => {
    auth.role = "staff";
    show("/admin_dashboard/market-intel");
    expect(await screen.findByText("Owner only")).toBeInTheDocument();
    expect(api.adminFetch).not.toHaveBeenCalled();
  });

  it("puts the section and its 9 subsections in the owner's sidebar only", async () => {
    expect(navItemsFor("staff").some((i) => i.key === "market-intel")).toBe(false);
    const item = navItemsFor("admin").find((i) => i.key === "market-intel")!;
    expect(item.children?.map((c) => c.label)).toEqual([
      "Overview",
      "Predicted Price Increases",
      "Emerging Trends",
      "Prediction Results",
      "Inventory Opportunities",
      "Simulated Portfolio",
      "Prediction Accuracy",
      "Daily Review",
      "Settings",
    ]);
    const onNavigate = vi.fn();
    render(
      <Sidebar activeKey="market-intel" activePath="/admin_dashboard/market-intel/results" collapsed={false} mobileOpen={false} counts={{} as never} onNavigate={onNavigate} onToggleCollapse={() => {}} onCloseMobile={() => {}} />,
    );
    const sub = await screen.findByRole("list", { name: "Market Intelligence" });
    expect(within(sub).getByRole("button", { name: "Prediction Results" })).toHaveAttribute("aria-current", "page");
    await userEvent.click(within(sub).getByRole("button", { name: "Simulated Portfolio" }));
    expect(onNavigate).toHaveBeenCalledWith("/admin_dashboard/market-intel/portfolio");
    cleanup();
    auth.role = "staff";
    window.localStorage.clear();
    render(<Sidebar activeKey="market-insights" collapsed={false} mobileOpen={false} counts={{} as never} onNavigate={() => {}} onToggleCollapse={() => {}} onCloseMobile={() => {}} />);
    await screen.findByRole("button", { name: /Market Insights/ });
    expect(screen.queryByRole("button", { name: /Market Intelligence/ })).toBeNull();
  });
});

describe("pages", () => {
  it("overview: stats, the newest predictions, and Run now", async () => {
    const user = userEvent.setup();
    show("/admin_dashboard/market-intel");
    expect(await screen.findByText("Open predictions")).toBeInTheDocument();
    expect(screen.getByText("Ragavan, Nimble Pilferer")).toBeInTheDocument();
    expect(screen.getByText(/Experimental\./)).toBeInTheDocument();
    expect(screen.getByText("Up to date")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Run now" }));
    expect(await screen.findByText("Done. 2 predictions recorded, 0 checkpoints checked.")).toBeInTheDocument();
    expect(api.adminFetch).toHaveBeenCalledWith("/api/admin/market-intel", { method: "POST", body: { action: "run" } });
  });

  it("predicted increases: filters by stock and opens a prediction's record", async () => {
    const user = userEvent.setup();
    show("/admin_dashboard/market-intel/predictions");
    const table = await screen.findByRole("region", { name: "Open model predictions" });
    expect(within(table).getByText("3 in stock")).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Show"), "owned");
    expect(within(table).queryByText("The One Ring")).toBeNull();
    await user.click(within(table).getByRole("button", { name: "Details for Ragavan, Nimble Pilferer" }));
    expect(await screen.findByText("f".repeat(64))).toBeInTheDocument();
    expect(screen.getByText(/Grim Lavamancer/)).toBeInTheDocument();
  });

  it("prices you can check: TCGplayer links open the exact version; TCGplayer low and unconfirmed spikes are shown", async () => {
    const user = userEvent.setup();
    const spike = { reason: "thin" as const, fromCents: 1872, cents: 4849, jumpPct: 159.03, moves14: 1 };
    const foil = pred(2, { finish: "foil", cardName: "Dumb Ass", entryCents: 4849, targetCents: 5819, lastCents: 4849, spike });
    api.adminFetch.mockImplementation((url: string, init?: { method: string; body?: unknown }) => {
      const view = new URL(url, "https://x.test").searchParams.get("view");
      if (view === "predictions") {
        return Promise.resolve({
          priceDate: "2026-12-11",
          settings: DEFAULT_MI_SETTINGS,
          rows: [
            { ...pred(1), ownedQty: 0, lowestBuyCents: 5400, tcgLowCents: 5400, maxBuyCents: 3700 },
            { ...foil, ownedQty: 0, lowestBuyCents: 2100, tcgLowCents: 2100, maxBuyCents: 3700 },
          ],
        });
      }
      if (view === "prediction") return (respond(url, init) as Promise<Record<string, unknown>>).then((d) => ({ ...d, prediction: foil }));
      return respond(url, init);
    });
    show("/admin_dashboard/market-intel/predictions");
    const table = await screen.findByRole("region", { name: "Open model predictions" });
    // The foil's link opens the foil version (TCGplayer otherwise shows the regular price).
    const links = within(table).getAllByRole("link", { name: "TCGplayer" });
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "https://www.tcgplayer.com/product/240001?Printing=Normal",
      "https://www.tcgplayer.com/product/240002?Printing=Foil",
    ]);
    expect(within(table).getByText("TCGplayer low $54.00")).toBeInTheDocument();
    expect(within(table).getByText("TCGplayer low $21.00")).toBeInTheDocument();
    // $48.49 market vs a $21.00 listing: worth a look. ($50 vs $54 isn't.)
    expect(within(table).getAllByText("Well above low")).toHaveLength(1);
    expect(within(table).getAllByText("Unconfirmed spike")).toHaveLength(1);
    // The drawer says what happened, in words (a badge's tooltip doesn't work on a phone).
    await user.click(within(table).getByRole("button", { name: "Details for Dumb Ass" }));
    const note = (await screen.findByText(/^Unconfirmed spike\.$/)).closest("p")!;
    expect(note).toHaveTextContent(
      "Unconfirmed spike. Jumped 159% in a single day ($18.72 → $48.49) on a card that rarely sells (its price changed on 1 of the last 14 days).",
    );
  });

  it("emerging trends", async () => {
    show("/admin_dashboard/market-intel/trends");
    expect(await screen.findByText("Sol Ring")).toBeInTheDocument();
    expect(screen.getByText("14 of 300")).toBeInTheDocument();
    expect(screen.getByText(/Signal not strong enough yet/)).toBeInTheDocument();
  });

  it("results: the categories and checkpoints, filterable by strategy", async () => {
    const user = userEvent.setup();
    show("/admin_dashboard/market-intel/results");
    expect(await screen.findByText("Called before a spike")).toBeInTheDocument();
    expect(screen.getByText("Caught during a spike")).toBeInTheDocument();
    expect(screen.getAllByTitle(/target reached/).length).toBeGreaterThan(0);
    await user.selectOptions(screen.getByLabelText("Strategy"), "control");
    await waitFor(() => expect(api.adminFetch.mock.calls.some(([u]) => String(u).includes("strategy=control"))).toBe(true));
  });

  it("results: explains itself — price vs. target, where each stands, and a how-to", async () => {
    window.localStorage.clear();
    show("/admin_dashboard/market-intel/results");
    const table = await screen.findByRole("region", { name: "Prediction results" });
    const help = screen.getByText("How to read these results").closest("details");
    expect(help).toHaveAttribute("open");
    expect(within(help as HTMLElement).getByText(/at least 20% above the price/)).toBeInTheDocument();
    expect(screen.getByText(/The model's picks/)).toBeInTheDocument();
    expect(screen.getByText(/2 predictions · prices as of Dec 11/)).toBeInTheDocument();
    // Ragavan: predicted at $50, target $60, now $61 (+22%), reached at the 2-day check.
    expect(within(table).getAllByText("$50.00").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("$61.00").length).toBeGreaterThan(0);
    expect(within(table).getAllByRole("meter", { name: "At or above the target" }).length).toBeGreaterThan(0); // column, and in the card cell on phones
    expect(within(table).getAllByText("Reached the target at the 2-day check").length).toBeGreaterThan(0);
    // The One Ring: still waiting, two days into its 30.
    expect(within(table).getAllByText("Day 2 of 30").length).toBeGreaterThan(0);
    expect(within(table).getAllByRole("meter", { name: "0% of the way from the predicted price to the target" }).length).toBeGreaterThan(0);
    expect(within(table).getAllByText("sells at $74.00+").length).toBe(2);
    // Closing the guide is remembered.
    await userEvent.click(screen.getByText("How to read these results"));
    await waitFor(() => expect(window.localStorage.getItem("gg-mi-results-help")).toBe("closed"));
  });

  it("results: sorts and searches on the server", async () => {
    const user = userEvent.setup();
    show("/admin_dashboard/market-intel/results");
    await screen.findByText("Called before a spike");
    const sort = screen.getByLabelText("Sort");
    expect(within(sort).getByRole("option", { name: "Strongest signal" })).toBeInTheDocument();
    await user.selectOptions(sort, "gain");
    await waitFor(() => expect(api.adminFetch.mock.calls.some(([u]) => String(u).includes("sort=gain"))).toBe(true));
    await user.type(screen.getByLabelText("Search predictions"), "ring");
    await waitFor(() => expect(api.adminFetch.mock.calls.some(([u]) => String(u).includes("q=ring") && String(u).includes("sort=gain"))).toBe(true));
    // "Strongest signal" is the model's score: not offered for the control group, and a chosen one falls back.
    await user.selectOptions(sort, "score");
    await user.selectOptions(screen.getByLabelText("Strategy"), "control");
    expect(within(screen.getByLabelText("Sort")).queryByRole("option", { name: "Strongest signal" })).toBeNull();
    expect(screen.getByLabelText("Sort")).toHaveValue("newest");
    await waitFor(() => {
      const last = String(api.adminFetch.mock.calls.at(-1)?.[0]);
      expect(last).toContain("strategy=control");
      expect(last).not.toContain("sort=");
    });
  });

  it("prediction record: each checkpoint's date, price and change, readable without hovering", async () => {
    const user = userEvent.setup();
    show("/admin_dashboard/market-intel/results");
    const table = await screen.findByRole("region", { name: "Prediction results" });
    await user.click(within(table).getByRole("button", { name: "Details for Ragavan, Nimble Pilferer" }));
    const checks = await screen.findByRole("table", { name: "Price at each checkpoint" });
    const rows = within(checks).getAllByRole("row");
    expect(within(rows[1]).getByText("1 day")).toBeInTheDocument();
    expect(within(rows[1]).getByText("$52.00")).toBeInTheDocument();
    expect(within(rows[1]).getByText("+4.0%")).toBeInTheDocument();
    expect(within(rows[2]).getByText("Yes")).toBeInTheDocument();
    expect(within(rows[3]).getByText("Not checked yet")).toBeInTheDocument();
  });

  it("inventory opportunities: owned cards with suggestions, and where to buy", async () => {
    show("/admin_dashboard/market-intel/inventory");
    expect(await screen.findByText("Your cards predicted to rise")).toBeInTheDocument();
    expect(screen.getAllByText("Hold").length).toBeGreaterThan(0); // column, and under the card on phones
    expect(screen.getAllByText("+$12.00").length).toBeGreaterThan(0); // lead line and the row
    expect(screen.getByRole("link", { name: "Card Kingdom" })).toHaveAttribute("href", "https://www.cardkingdom.com/mtg/x");
    // Every TCGplayer link opens the exact version priced (this one's regular): on the card, and under "Where to buy".
    const tcg = screen.getAllByRole("link", { name: "TCGplayer" });
    expect(tcg.length).toBeGreaterThanOrEqual(2);
    for (const a of tcg) expect(a).toHaveAttribute("href", "https://www.tcgplayer.com/product/240001?Printing=Normal");
    expect(screen.getByText(/NM \$54\.00 · 2 in stock/)).toBeInTheDocument();
  });

  it("simulated portfolio", async () => {
    show("/admin_dashboard/market-intel/portfolio");
    expect(await screen.findByText("Positions")).toBeInTheDocument();
    expect(screen.getAllByText("+$9.00").length).toBeGreaterThan(0);
  });

  it("accuracy: says when there isn't enough data to judge", async () => {
    show("/admin_dashboard/market-intel/accuracy");
    expect(await screen.findByText("Hit rate at each checkpoint")).toBeInTheDocument();
    expect(screen.getByText(/needs 30\+ each/)).toBeInTheDocument();
    expect(screen.getByText(/heuristic-v1/)).toBeInTheDocument();
  });
});

describe("settings", () => {
  it("saves dollars as cents, warns about a new model version, and refuses bad values", async () => {
    const user = userEvent.setup();
    show("/admin_dashboard/market-intel/settings");
    const target = await screen.findByLabelText("Target rise (%)");
    await user.clear(target);
    await user.type(target, "25");
    expect(screen.getByText(/starts a new model version/)).toBeInTheDocument();
    const fixed = screen.getByLabelText("Fixed fee per sale ($)");
    await user.clear(fixed);
    await user.type(fixed, "0.50");
    await user.click(screen.getByRole("checkbox", { name: /TCGplayer Low via TCGCSV/ }));
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(api.adminFetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    const put = api.adminFetch.mock.calls.find(([, init]) => init?.method === "PUT")![1];
    expect(put.body.settings).toMatchObject({ targetRisePct: 25, sellFeeFixedCents: 50, useTcgcsv: true, minPriceCents: 500 });

    const per = screen.getByLabelText("Predictions per day");
    await user.clear(per);
    await user.type(per, "99");
    const puts = api.adminFetch.mock.calls.filter(([, init]) => init?.method === "PUT").length;
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Predictions per day must be/);
    expect(api.adminFetch.mock.calls.filter(([, init]) => init?.method === "PUT").length).toBe(puts);
  });
});

describe("daily review", () => {
  it("shows the lessons, how the model compares, what worked, the tests, and the winners", async () => {
    show("/admin_dashboard/market-intel/review");
    expect(await screen.findByText("Daily review · Dec 20")).toBeInTheDocument();
    expect(screen.getByText(/^Over 12 days of 14-day results, the model's top 20/)).toBeInTheDocument();
    expect(screen.getByText(/Learning from 20,400 scored cards over 12 days of 14-day results/)).toBeInTheDocument();
    expect(screen.getByText("Is the model better than chance? (14-day results)")).toBeInTheDocument();
    expect(screen.getByRole("rowheader", { name: "The model's top 20 picks a day" })).toBeInTheDocument();
    // Strong and some evidence only, split into worked / didn't.
    const worked = screen.getByRole("heading", { name: "Worked" }).parentElement!;
    expect(within(worked).getByText(/^Cards with 3 or more other printings rising reached \+20% 3\.3×/)).toBeInTheDocument();
    const didnt = screen.getByRole("heading", { name: "Didn’t work" }).parentElement!;
    expect(within(didnt).getByText(/^Cards with no other printings rising/)).toBeInTheDocument();
    expect(within(didnt).queryByText(/^Mythic rares/)).toBeNull(); // too early to tell
    const tests = screen.getByRole("table", { name: "Alternative settings compared with the current model" });
    expect(within(tests).getByText("Proven better")).toBeInTheDocument();
    expect(within(tests).getByText("Testing (100 of 200)")).toBeInTheDocument();
    expect(within(tests).getByText("Worse")).toBeInTheDocument();
    expect(within(tests).getByText("+15.0 pts")).toBeInTheDocument();
    expect(screen.getByText("Winners the model passed over")).toBeInTheDocument();
    expect(screen.getByText(/ranked #210 that day/)).toBeInTheDocument();
    expect(screen.getByText("The model's recent winners")).toBeInTheDocument();
    expect(screen.getByText("Ragavan, Nimble Pilferer")).toBeInTheDocument();
    expect(screen.getByText("Is it improving?")).toBeInTheDocument();
  });

  it("adopts the suggestion only after asking", async () => {
    const user = userEvent.setup();
    show("/admin_dashboard/market-intel/review");
    const card = (await screen.findByText("Suggested change")).closest("section")!;
    expect(within(card).getByText(/reached \+20%/)).toHaveTextContent("20.0% of the time (48 of 240), vs 5.0% for the current model (12 of 240)");
    await user.click(within(card).getByRole("button", { name: "Start using it" }));
    const dialog = await screen.findByRole("dialog", { name: "Change the model?" });
    expect(api.adminFetch).not.toHaveBeenCalledWith("/api/admin/market-intel", expect.objectContaining({ method: "POST" }));
    await user.click(within(dialog).getByRole("button", { name: "Start using it" }));
    await waitFor(() =>
      expect(api.adminFetch).toHaveBeenCalledWith("/api/admin/market-intel", { method: "POST", body: { action: "adopt", variant: "breadth_up", date: "2026-12-20" } }),
    );
  });

  it("won't act on an older review, and says when there's no review yet", async () => {
    reviewData = { ...REVIEW_VIEW, date: "2026-12-19", report: { ...REVIEW_REPORT, date: "2026-12-19" } };
    show("/admin_dashboard/market-intel/review");
    expect(await screen.findByText("Daily review · Dec 19")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start using it" })).toBeNull();
    expect(screen.getByText(/Open the latest review to start using a suggestion/)).toBeInTheDocument();
    cleanup();
    reviewData = { date: null, latest: null, dates: [], report: null, adopted: null };
    show("/admin_dashboard/market-intel/review");
    expect(await screen.findByText("No review yet")).toBeInTheDocument();
  });

  it("before results: says when they start and still shows the model's winners", async () => {
    reviewData = { ...REVIEW_VIEW, report: { ...REVIEW_REPORT, horizon: null, groups: [], signals: [], variants: [], suggestion: null, misses: [], trend: [], lessons: ["The first results arrive Dec 15."] } };
    show("/admin_dashboard/market-intel/review");
    expect(await screen.findByText("The first results arrive Dec 15.")).toBeInTheDocument();
    expect(screen.queryByText(/Is the model better than chance/)).toBeNull();
    expect(screen.getByText("Ragavan, Nimble Pilferer")).toBeInTheDocument();
  });

  it("settings: shows adopted weights in words and can go back to the original", async () => {
    const user = userEvent.setup();
    settingsData = {
      ...SETTINGS_VIEW,
      settings: {
        ...DEFAULT_MI_SETTINGS,
        modelTuning: {
          tuning: BREADTH_UP,
          variant: "breadth_up",
          label: "More weight on other printings rising",
          adoptedAt: "2026-12-20T16:00:00.000Z",
          reviewDate: "2026-12-20",
          evidence: { horizon: 14, days: 12, picks: 240, hits: 48, currentPicks: 240, currentHits: 12, pValue: 0.001 },
        },
      },
    } as typeof SETTINGS_VIEW;
    show("/admin_dashboard/market-intel/settings");
    const card = (await screen.findByText("Model weights and self-tuning")).closest("section")!;
    expect(within(card).getByText("More weight on other printings rising")).toBeInTheDocument();
    expect(within(card).getByText("Other printings rising: 33 points (was 20)")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Go back to the original weights" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Go back" }));
    await waitFor(() => expect(api.adminFetch).toHaveBeenCalledWith("/api/admin/market-intel", { method: "POST", body: { action: "reset_model" } }));
    cleanup();
    settingsData = SETTINGS_VIEW;
    show("/admin_dashboard/market-intel/settings");
    expect(await screen.findByText(/^Original weights \(heuristic-v1\)/)).toBeInTheDocument();
  });

  it("settings: self-tuning can be turned off, and a change it made says so", async () => {
    const user = userEvent.setup();
    settingsData = {
      ...SETTINGS_VIEW,
      settings: {
        ...DEFAULT_MI_SETTINGS,
        autoTune: true,
        modelTuning: {
          tuning: BREADTH_UP,
          variant: "learned",
          label: "Learned from the data (Dec 20)",
          adoptedAt: "2026-12-20T16:00:00.000Z",
          reviewDate: "2026-12-20",
          evidence: { horizon: 14, days: 12, picks: 240, hits: 48, currentPicks: 240, currentHits: 12, pValue: 0.001 },
          auto: true,
          previous: null,
          previousLabel: "Original model (heuristic-v1)",
          changes: ["Other printings rising: 20 → 33 points"],
        },
      },
    } as typeof SETTINGS_VIEW;
    show("/admin_dashboard/market-intel/settings");
    const card = (await screen.findByText("Model weights and self-tuning")).closest("section")!;
    expect(within(card).getByText(/chosen by self-tuning/)).toBeInTheDocument();
    expect(within(card).getByRole("list", { name: "What the last change did" })).toHaveTextContent("Other printings rising: 20 → 33 points");
    expect(within(card).getByRole("list", { name: "Compared with the original weights" })).toHaveTextContent("Other printings rising: 33 points (was 20)");
    await user.click(within(card).getByRole("button", { name: "Go back to the original weights" }));
    expect(within(await screen.findByRole("dialog")).getByText(/Self-tuning won't make this change again for 60 days/)).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    const toggle = within(card).getByRole("checkbox", { name: "Let the model tune itself" });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(api.adminFetch.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true));
    expect(api.adminFetch.mock.calls.find(([, init]) => init?.method === "PUT")![1].body.settings).toMatchObject({ autoTune: false });
  });

  it("self-tuning: status, what it learned, today's change and the history", async () => {
    const change = {
      date: "2026-12-20",
      kind: "adopted" as const,
      auto: true,
      variant: "breadth_up",
      label: "More weight on other printings rising",
      fromKey: "a",
      toKey: "b",
      horizon: 14,
      rate: 0.2,
      currentRate: 0.05,
      details: ["Other printings rising: 20 → 33 points", "Score needed for a pick: 55 → 60"],
    };
    reviewData = {
      ...REVIEW_VIEW,
      report: {
        ...REVIEW_REPORT,
        selfTuning: { on: true, lastChange: "2026-12-20", nextPossible: "2027-01-03" },
        learned: { tuning: BREADTH_UP, horizon: 14, examples: 41_000, hits: 2_050, usedContext: true, lines: ["Other printings rising: 33 points (was 20)"] },
        learning: { horizon: 14, examples: 41_000, hits: 2_050, needExamples: 3000, needHits: 60 },
        changes: [change, { ...change, date: "2026-12-01", kind: "reset" as const, auto: false, label: "Original model (heuristic-v1)", rate: null, currentRate: null }],
        autoChange: change,
      },
    };
    show("/admin_dashboard/market-intel/review");
    const card = (await screen.findByRole("heading", { name: "Self-tuning" })).closest("section")!;
    expect(within(card).getByText("On")).toBeInTheDocument();
    const notice = within(card).getByRole("status");
    expect(notice).toHaveTextContent("The model changed itself today. It now uses More weight on other printings rising from the next run: 20.0% of its picks reached the target vs 5.0%.");
    // Exactly what it changed.
    expect(within(within(notice).getByRole("list", { name: "What changed today" })).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Other printings rising: 20 → 33 points",
      "Score needed for a pick: 55 → 60",
    ]);
    expect(within(card).getByText(/Fitted to 41,000 graded cards \(2,050 reached the target\) at 14-day results, including popularity/)).toBeInTheDocument();
    expect(within(card).getByText("Other printings rising: 33 points (was 20)")).toBeInTheDocument();
    const history = within(card).getByRole("table", { name: "Changes to the model's weights" });
    expect(within(history).getByText("Self-tuning")).toBeInTheDocument();
    expect(within(history).getByText("You")).toBeInTheDocument();
    expect(within(history).getByText("Reset to Original model (heuristic-v1)")).toBeInTheDocument();
    expect(within(history).getByRole("list", { name: "What changed on Dec 20" })).toHaveTextContent("Other printings rising: 20 → 33 points");
    // Already done today: no button to do it again.
    expect(screen.queryByText("Suggested change")).toBeNull();
  });

  it("self-tuning: says when learning starts, and when it would adopt a suggestion itself", async () => {
    reviewData = {
      ...REVIEW_VIEW,
      report: {
        ...REVIEW_REPORT,
        suggestion: { ...REVIEW_REPORT.suggestion!, changes: ["Other printings rising: 20 → 33 points", "Rising day after day: 25 → 21 points"] },
        selfTuning: { on: true, lastChange: null, nextPossible: "2026-12-24" },
        learned: null,
        learning: { horizon: 14, examples: 1_200, hits: 40, needExamples: 3000, needHits: 60 },
        changes: [],
        autoChange: null,
      },
    };
    show("/admin_dashboard/market-intel/review");
    const card = (await screen.findByRole("heading", { name: "Self-tuning" })).closest("section")!;
    expect(within(card).getByText(/It starts learning once it has 3,000 graded cards with at least 60 that reached the target \(1,200 and 40 so far/)).toBeInTheDocument();
    expect(within(card).getByText(/None yet/)).toBeInTheDocument();
    expect(screen.getByText(/Self-tuning will start it by itself from Dec 24/)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "What it would change" })).toHaveTextContent("Rising day after day: 25 → 21 points");
    cleanup();
    reviewData = REVIEW_VIEW; // an older review, written before self-tuning
    show("/admin_dashboard/market-intel/review");
    expect(await screen.findByText("Daily review · Dec 20")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Self-tuning" })).toBeNull();
  });
});
