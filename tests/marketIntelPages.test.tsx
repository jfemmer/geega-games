// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "../src/admin/components/ui/ToastProvider";
import { DEFAULT_MI_SETTINGS, type MiPrediction, type MiRun } from "../src/admin/utils/marketIntel";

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
      return Promise.resolve(SETTINGS_VIEW);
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

  it("puts the section and its 8 subsections in the owner's sidebar only", async () => {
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
    expect(screen.getByRole("link", { name: "TCGplayer" })).toHaveAttribute("href", "https://www.tcgplayer.com/product/240001");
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
