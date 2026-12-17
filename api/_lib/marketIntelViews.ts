import { marketFinishOf } from "./priceWatchCompare.js";
import { REPORT_FOLDER, readReport, type MiBlob, type MiDb } from "./marketIntel.js";
import { readReview, reviewDates } from "./marketIntelReview.js";
import {
  MI_HORIZONS,
  compareRates,
  daysBetween,
  estimatedProfitCents,
  isMiResultSort,
  maxBuyCents,
  miSettingsFromRow,
  seriesKey,
  suggestAction,
  type MiAccuracy,
  type MiFinish,
  type MiOpportunity,
  type MiOwnedRow,
  type MiPortfolioSummary,
  type MiPosition,
  type MiPrediction,
  type MiReport,
  type MiRun,
  type MiSettings,
  type MiSourcing,
  type MiStrategy,
} from "../../src/admin/utils/marketIntel.js";

// What the admin Market Intelligence pages read (api/admin/market-intel.ts).
// Every read goes through the mi_* database functions (service_role) and the
// day's report file; nothing here writes.

export interface MiCtx {
  db: MiDb;
  blob: MiBlob;
}

// oxlint-disable-next-line typescript/no-explicit-any
type Row = Record<string, any>;

const num = (v: unknown): number | null => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

export function toRun(r: Row): MiRun {
  return {
    id: Number(r.id),
    priceDate: r.price_date,
    status: r.status,
    trigger: r.trigger,
    startedAt: r.started_at,
    finishedAt: r.finished_at ?? null,
    attempts: Number(r.attempts ?? 1),
    historyDays: num(r.history_days),
    printingsChecked: num(r.printings_checked),
    modelPredictions: Number(r.model_predictions ?? 0),
    momentumPredictions: Number(r.momentum_predictions ?? 0),
    controlPredictions: Number(r.control_predictions ?? 0),
    evaluationsRecorded: Number(r.evaluations_recorded ?? 0),
    exitsRecorded: Number(r.exits_recorded ?? 0),
    sourcingStatus: r.sourcing_status ?? "pending",
    sourcingNote: r.sourcing_note ?? null,
    predictionsDigest: r.predictions_digest ?? null,
    error: r.error ?? null,
  };
}

export function toPrediction(r: Row): MiPrediction {
  const checkpoints: MiPrediction["checkpoints"] = {};
  for (const [h, c] of Object.entries((r.checkpoints ?? {}) as Record<string, Row>)) {
    checkpoints[h] = { date: c.date, cents: num(c.cents), changePct: num(c.change_pct), hit: Boolean(c.hit) };
  }
  return {
    id: Number(r.id),
    strategy: r.strategy,
    modelVersionId: Number(r.model_version_id),
    priceDate: r.price_date,
    recordedAt: r.recorded_at,
    scryfallId: r.scryfall_id,
    finish: r.finish,
    oracleId: r.oracle_id ?? null,
    cardName: r.card_name,
    setCode: r.set_code,
    setName: r.set_name ?? null,
    collectorNumber: r.collector_number,
    rarity: r.rarity ?? null,
    tcgplayerId: num(r.tcgplayer_id),
    entryCents: Number(r.entry_cents),
    targetPct: Number(r.target_pct),
    targetCents: Number(r.target_cents),
    windowDays: Number(r.window_days),
    stage: r.stage,
    score: num(r.score),
    features: (r.features ?? {}) as Record<string, number | null>,
    matchedTo: num(r.matched_to),
    checkpoints,
    latestHorizon: num(r.latest_horizon),
    latestChangePct: num(r.latest_change_pct),
    bestChangePct: num(r.best_change_pct),
    firstHitHorizon: num(r.first_hit_horizon),
    outcome: r.outcome ?? "pending",
    final: Boolean(r.final),
    buyCashCents: num(r.buy_cash_cents),
    profitPriceCents: num(r.profit_price_cents),
    sellDate: r.sell_date ?? null,
    sellPriceCents: num(r.sell_price_cents),
    sellCashCents: num(r.sell_cash_cents),
    sellReason: r.sell_reason ?? null,
    netCents: num(r.net_cents),
    lastCents: num(r.last_cents),
    lastDate: r.last_date ?? null,
  };
}

function toPosition(r: Row): MiPosition {
  return {
    id: Number(r.id),
    strategy: r.strategy,
    priceDate: r.price_date,
    cardName: r.card_name,
    setCode: r.set_code,
    setName: r.set_name ?? null,
    collectorNumber: r.collector_number,
    finish: r.finish,
    scryfallId: r.scryfall_id,
    stage: r.stage,
    score: num(r.score),
    entryCents: Number(r.entry_cents),
    targetCents: Number(r.target_cents),
    buyCashCents: Number(r.buy_cash_cents),
    sellDate: r.sell_date ?? null,
    sellPriceCents: num(r.sell_price_cents),
    sellCashCents: num(r.sell_cash_cents),
    sellReason: r.sell_reason ?? null,
    netCents: num(r.net_cents),
    lastCents: num(r.last_cents),
    lastDate: r.last_date ?? null,
    quantity: Number(r.quantity ?? 1),
    markCents: num(r.mark_cents),
  };
}

function toSummary(r: Row): MiPortfolioSummary {
  return {
    strategy: r.strategy,
    positions: Number(r.positions),
    openPositions: Number(r.open_positions),
    closedPositions: Number(r.closed_positions),
    winners: Number(r.winners),
    investedCents: Number(r.invested_cents),
    realizedCents: Number(r.realized_cents),
    openCostCents: Number(r.open_cost_cents),
    openValueCents: Number(r.open_value_cents),
    unrealizedCents: Number(r.unrealized_cents),
  };
}

export function toAccuracy(raw: Row): MiAccuracy {
  const byHorizon = ((raw.by_horizon ?? []) as Row[]).map((b) => ({
    strategy: b.strategy as MiStrategy,
    horizonDays: Number(b.horizon_days),
    n: Number(b.n),
    priced: Number(b.priced),
    hits: Number(b.hits),
    avgChangePct: num(b.avg_change_pct),
    medianChangePct: num(b.median_change_pct),
    rose: Number(b.rose),
    fell: Number(b.fell),
  }));
  const at = (s: MiStrategy, h: number) => byHorizon.find((b) => b.strategy === s && b.horizonDays === h);
  return {
    byHorizon,
    outcomes: ((raw.outcomes ?? []) as Row[]).map((o) => ({ strategy: o.strategy, stage: o.stage, outcome: o.outcome, n: Number(o.n) })),
    trades: ((raw.trades ?? []) as Row[]).map((t) => ({
      strategy: t.strategy,
      positions: Number(t.positions),
      closed: Number(t.closed),
      profitable: Number(t.profitable),
      realizedCents: Number(t.realized_cents),
      closedCostCents: Number(t.closed_cost_cents),
      openCostCents: Number(t.open_cost_cents),
      tookProfit: Number(t.took_profit),
    })),
    calibration: ((raw.calibration ?? []) as Row[]).map((c) => ({
      band: c.band,
      decided: Number(c.decided),
      hits: Number(c.hits),
      avgBestChangePct: num(c.avg_best_change_pct),
    })),
    predictions: Number(raw.predictions ?? 0),
    firstPriceDate: raw.first_price_date ?? null,
    versions: ((raw.versions ?? []) as Row[]).map((v) => ({
      id: Number(v.id),
      strategy: v.strategy,
      code: v.code,
      params: v.params ?? {},
      createdAt: v.created_at,
    })),
    comparisons: MI_HORIZONS.map((h) => {
      const m = at("model", h);
      const c = at("control", h);
      const mo = at("momentum", h);
      return {
        horizonDays: h,
        vsControl: m && c ? compareRates(m.hits, m.n, c.hits, c.n) : null,
        vsMomentum: m && mo ? compareRates(m.hits, m.n, mo.hits, mo.n) : null,
      };
    }),
  };
}

/* ------------------------------------------------------------------ *
 * The latest report (kept warm briefly between requests)
 * ------------------------------------------------------------------ */

let cached: { date: string; report: MiReport; at: number } | null = null;

export async function latestReport(blob: MiBlob): Promise<MiReport | null> {
  const names = await blob.list(REPORT_FOLDER);
  const dates = names
    .map((n) => /^(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(n)?.[1])
    .filter((d): d is string => d != null)
    .sort();
  const newest = dates[dates.length - 1];
  if (!newest) return null;
  if (cached && cached.date === newest && Date.now() - cached.at < 60_000) return cached.report;
  const report = await readReport(blob, newest);
  if (report) cached = { date: newest, report, at: Date.now() };
  return report;
}

/**
 * Labels predictions whose latest price is today's and rests on an
 * unconfirmed spike (the report lists those, for cards under test or in
 * stock). Older prices aren't labeled: the report only covers today.
 */
export function withSpikes<T extends MiPrediction>(preds: T[], report: MiReport | null): T[] {
  const spikes = report?.spikes;
  if (!spikes || !report) return preds;
  return preds.map((p) => {
    const spike = p.lastDate === report.priceDate ? spikes[seriesKey(p.scryfallId.toLowerCase(), p.finish)] : undefined;
    return spike ? { ...p, spike } : p;
  });
}

/* ------------------------------------------------------------------ *
 * Inventory cross-reference
 * ------------------------------------------------------------------ */

export interface InventoryLine {
  id: string;
  scryfall_id: string;
  finish: string;
  quantity: number;
  price_cents: number | null;
  cost_cents: number | null;
  card_name: string;
  set_code: string | null;
  set_name: string | null;
  collector_number: string | null;
}

export interface OwnedGroup {
  key: string;
  scryfallId: string;
  finish: MiFinish;
  cardName: string;
  setCode: string;
  setName: string | null;
  collectorNumber: string;
  quantity: number;
  costTotalCents: number;
  costKnownQty: number;
  listedMinCents: number | null;
  listedMaxCents: number | null;
}

/** In-stock lines (any condition, any foil treatment) → one group per printing + market finish. */
export function groupOwned(lines: InventoryLine[]): Map<string, OwnedGroup> {
  const out = new Map<string, OwnedGroup>();
  for (const l of lines) {
    if (!l.scryfall_id || l.quantity <= 0) continue;
    const id = l.scryfall_id.toLowerCase();
    const finish = marketFinishOf(l.finish) as MiFinish;
    const key = seriesKey(id, finish);
    const g =
      out.get(key) ??
      ({
        key,
        scryfallId: id,
        finish,
        cardName: l.card_name,
        setCode: (l.set_code ?? "").toUpperCase(),
        setName: l.set_name,
        collectorNumber: l.collector_number ?? "",
        quantity: 0,
        costTotalCents: 0,
        costKnownQty: 0,
        listedMinCents: null,
        listedMaxCents: null,
      } satisfies OwnedGroup);
    g.quantity += l.quantity;
    if (l.cost_cents != null) {
      g.costTotalCents += l.cost_cents * l.quantity;
      g.costKnownQty += l.quantity;
    }
    if (l.price_cents != null) {
      g.listedMinCents = g.listedMinCents == null ? l.price_cents : Math.min(g.listedMinCents, l.price_cents);
      g.listedMaxCents = g.listedMaxCents == null ? l.price_cents : Math.max(g.listedMaxCents, l.price_cents);
    }
    out.set(key, g);
  }
  return out;
}

/** The cheapest verified price to buy one copy: TCGplayer Low or a Card Kingdom NM copy in stock. */
export function lowestVerified(s: MiSourcing | null | undefined): { cents: number; source: "tcg_low" | "cardkingdom" } | null {
  if (!s) return null;
  const options: { cents: number; source: "tcg_low" | "cardkingdom" }[] = [];
  if (s.tcgLowCents != null) options.push({ cents: s.tcgLowCents, source: "tcg_low" });
  if (s.ck && s.ck.nmCents != null && s.ck.nmQty > 0) options.push({ cents: s.ck.nmCents, source: "cardkingdom" });
  options.sort((a, b) => a.cents - b.cents);
  return options[0] ?? null;
}

/** Newest open model prediction per printing + finish. */
function latestByKey(preds: MiPrediction[]): Map<string, MiPrediction> {
  const out = new Map<string, MiPrediction>();
  for (const p of preds) {
    const key = seriesKey(p.scryfallId.toLowerCase(), p.finish);
    const prev = out.get(key);
    if (!prev || p.priceDate > prev.priceDate) out.set(key, p);
  }
  return out;
}

export function buildInventory(
  lines: InventoryLine[],
  open: MiPrediction[],
  report: MiReport | null,
  settings: MiSettings,
  priceDate: string,
): { owned: MiOwnedRow[]; opportunities: MiOpportunity[] } {
  const groups = groupOwned(lines);
  const byKey = latestByKey(withSpikes(open, report));
  const owned: MiOwnedRow[] = [];
  for (const [key, p] of byKey) {
    const g = groups.get(key);
    if (!g) continue;
    const current = report?.marks[key] ?? p.lastCents ?? p.entryCents;
    const lowest = lowestVerified(report?.sourcing[key]);
    const maxBuy = maxBuyCents(p.targetCents, settings);
    owned.push({
      key,
      scryfallId: g.scryfallId,
      finish: g.finish,
      cardName: g.cardName,
      setCode: g.setCode || p.setCode,
      setName: g.setName ?? p.setName,
      collectorNumber: g.collectorNumber || p.collectorNumber,
      quantity: g.quantity,
      avgCostCents: g.costKnownQty > 0 ? Math.round(g.costTotalCents / g.costKnownQty) : null,
      costKnownQty: g.costKnownQty,
      listedMinCents: g.listedMinCents,
      listedMaxCents: g.listedMaxCents,
      currentCents: current,
      predictedCents: p.targetCents,
      potentialIncreaseCents: Math.max(0, p.targetCents - current) * g.quantity,
      prediction: p,
      advice: suggestAction({
        stage: p.stage,
        score: p.score,
        entryCents: p.entryCents,
        targetCents: p.targetCents,
        currentCents: current,
        ageDays: daysBetween(p.priceDate, priceDate),
        lowestBuyCents: lowest?.cents ?? null,
        maxBuyCents: maxBuy,
      }),
      lowestBuyCents: lowest?.cents ?? null,
      maxBuyCents: maxBuy,
      spike: report?.spikes?.[key] ?? null,
    });
  }
  owned.sort((a, b) => (b.potentialIncreaseCents ?? 0) - (a.potentialIncreaseCents ?? 0) || a.cardName.localeCompare(b.cardName));

  const opportunities: MiOpportunity[] = [...byKey.entries()].map(([key, p]) => {
    const sourcing = report?.sourcing[key] ?? null;
    const lowest = lowestVerified(sourcing);
    const market = report?.marks[key] ?? sourcing?.tcgMarketCents ?? p.lastCents ?? p.entryCents;
    return {
      prediction: p,
      sourcing,
      ownedQty: groups.get(key)?.quantity ?? 0,
      lowestBuyCents: lowest?.cents ?? null,
      lowestBuySource: lowest?.source ?? null,
      maxBuyCents: maxBuyCents(p.targetCents, settings),
      estProfitCents: estimatedProfitCents(lowest?.cents ?? market, p.targetCents, settings),
      profitBasis: lowest ? "verified" : "market",
    };
  });
  opportunities.sort((a, b) => b.estProfitCents - a.estProfitCents || a.prediction.cardName.localeCompare(b.prediction.cardName));
  return { owned, opportunities };
}

/* ------------------------------------------------------------------ *
 * Views
 * ------------------------------------------------------------------ */

async function settingsOf(ctx: MiCtx): Promise<MiSettings> {
  return miSettingsFromRow(await ctx.db.rpc<Row>("mi_get_settings", {}));
}

async function runsOf(ctx: MiCtx, limit = 14): Promise<MiRun[]> {
  return (await ctx.db.rpc<Row[]>("mi_recent_runs", { limit })).map(toRun);
}

/** The newest completed run's price day (the "today" the pages are about). */
function currentDay(runs: MiRun[]): string | null {
  return runs.find((r) => r.status === "completed")?.priceDate ?? null;
}

async function listPredictions(ctx: MiCtx, filters: Record<string, unknown>): Promise<{ total: number; rows: MiPrediction[] }> {
  const res = await ctx.db.rpc<{ total: number; rows: Row[] }>("mi_list_predictions", filters);
  return { total: Number(res.total ?? 0), rows: (res.rows ?? []).map(toPrediction) };
}

async function openModel(ctx: MiCtx, day: string | null): Promise<MiPrediction[]> {
  if (!day) return [];
  return (await listPredictions(ctx, { strategy: "model", open_only: true, today: day, limit: 1000 })).rows;
}

export async function overviewView(ctx: MiCtx) {
  const [runs, settings, accuracyRaw, portfolio, report, lines] = await Promise.all([
    runsOf(ctx, 14),
    settingsOf(ctx),
    ctx.db.rpc<Row>("mi_accuracy", {}),
    ctx.db.rpc<Row>("mi_portfolio", { limit: 1 }),
    latestReport(ctx.blob),
    ctx.db.rpc<InventoryLine[]>("mi_inventory_lines", {}),
  ]);
  const day = currentDay(runs);
  const open = await openModel(ctx, day);
  // The newest day that has model predictions (a run can add none: cooldowns).
  const newest = (await listPredictions(ctx, { strategy: "model", limit: 1 })).rows[0];
  const today = newest
    ? withSpikes((await listPredictions(ctx, { strategy: "model", from: newest.priceDate, to: newest.priceDate, limit: 8 })).rows, report)
    : [];
  const { owned } = buildInventory(lines, open, report, settings, day ?? "");
  return {
    settings,
    runs,
    priceDate: day,
    openModelPredictions: open.length,
    todaysPredictions: today,
    accuracy: toAccuracy(accuracyRaw),
    portfolio: ((portfolio.summary ?? []) as Row[]).map(toSummary),
    owned: {
      cards: owned.length,
      copies: owned.reduce((n, o) => n + o.quantity, 0),
      potentialIncreaseCents: owned.reduce((n, o) => n + (o.potentialIncreaseCents ?? 0), 0),
    },
  };
}

export async function predictionsView(ctx: MiCtx) {
  const [runs, settings, report, lines] = await Promise.all([
    runsOf(ctx, 7),
    settingsOf(ctx),
    latestReport(ctx.blob),
    ctx.db.rpc<InventoryLine[]>("mi_inventory_lines", {}),
  ]);
  const day = currentDay(runs);
  const open = await openModel(ctx, day);
  const groups = groupOwned(lines);
  return {
    priceDate: day,
    settings,
    rows: withSpikes(open, report).map((p) => {
      const key = seriesKey(p.scryfallId.toLowerCase(), p.finish);
      const sourcing = report?.sourcing[key];
      const lowest = lowestVerified(sourcing);
      return {
        ...p,
        ownedQty: groups.get(key)?.quantity ?? 0,
        lowestBuyCents: lowest?.cents ?? null,
        // TCGplayer's cheapest listing, next to its market price: a market far above it is worth a look.
        tcgLowCents: sourcing?.tcgLowCents ?? null,
        maxBuyCents: maxBuyCents(p.targetCents, settings),
      };
    }),
  };
}

export async function trendsView(ctx: MiCtx) {
  const report = await latestReport(ctx.blob);
  return {
    priceDate: report?.priceDate ?? null,
    generatedAt: report?.generatedAt ?? null,
    historyDays: report?.historyDays ?? 0,
    trends: report?.trends ?? { sets: [], cards: [], watchlist: [] },
  };
}

const STRATEGIES = new Set(["model", "momentum", "control"]);
const OUTCOMES = new Set(["pending", "hit", "rose_then_fell", "failed"]);
const STAGES = new Set(["pre_spike", "in_spike"]);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function resultsFilters(q: Record<string, unknown>) {
  const pick = (v: unknown, allowed: Set<string>) => (typeof v === "string" && allowed.has(v) ? v : undefined);
  const day = (v: unknown) => (typeof v === "string" && ISO_DAY.test(v) ? v : undefined);
  const int = (v: unknown, d: number, max: number) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 ? Math.min(n, max) : d;
  };
  const search = typeof q.q === "string" ? q.q.trim().slice(0, 100) : "";
  return {
    strategy: pick(q.strategy, STRATEGIES) ?? "model",
    outcome: pick(q.outcome, OUTCOMES),
    stage: pick(q.stage, STAGES),
    from: day(q.from),
    to: day(q.to),
    sort: isMiResultSort(q.sort) ? q.sort : "newest",
    q: search || undefined,
    limit: int(q.limit, 100, 500),
    offset: int(q.offset, 0, 1_000_000),
  };
}

export async function resultsView(ctx: MiCtx, q: Record<string, unknown>) {
  const f = resultsFilters(q);
  const [list, accuracyRaw, runs, report] = await Promise.all([
    listPredictions(ctx, f),
    ctx.db.rpc<Row>("mi_accuracy", {}),
    runsOf(ctx, 7),
    latestReport(ctx.blob),
  ]);
  const accuracy = toAccuracy(accuracyRaw);
  return {
    filters: f,
    // The latest price day, for "day N of 30".
    priceDate: currentDay(runs),
    total: list.total,
    rows: withSpikes(list.rows, report),
    outcomes: accuracy.outcomes,
    trades: accuracy.trades,
  };
}

export async function inventoryView(ctx: MiCtx) {
  const [runs, settings, report, lines] = await Promise.all([
    runsOf(ctx, 7),
    settingsOf(ctx),
    latestReport(ctx.blob),
    ctx.db.rpc<InventoryLine[]>("mi_inventory_lines", {}),
  ]);
  const day = currentDay(runs);
  const open = await openModel(ctx, day);
  const built = buildInventory(lines, open, report, settings, day ?? "");
  return {
    priceDate: day,
    settings,
    sources: report?.sources ?? null,
    owned: built.owned,
    opportunities: built.opportunities,
  };
}

export async function portfolioView(ctx: MiCtx, q: Record<string, unknown>) {
  const strategy = typeof q.strategy === "string" && STRATEGIES.has(q.strategy) ? q.strategy : undefined;
  const status = q.status === "open" || q.status === "closed" ? q.status : undefined;
  const limit = Math.min(Math.max(Number(q.limit) || 100, 1), 500);
  const offset = Math.max(Number(q.offset) || 0, 0);
  const raw = await ctx.db.rpc<Row>("mi_portfolio", { strategy, status, limit, offset });
  return {
    filters: { strategy: strategy ?? null, status: status ?? null, limit, offset },
    summary: ((raw.summary ?? []) as Row[]).map(toSummary),
    total: Number(raw.total ?? 0),
    positions: ((raw.positions ?? []) as Row[]).map(toPosition),
  };
}

export async function accuracyView(ctx: MiCtx) {
  return toAccuracy(await ctx.db.rpc<Row>("mi_accuracy", {}));
}

export async function settingsView(ctx: MiCtx) {
  const [settingsRow, runs, accuracyRaw, report] = await Promise.all([
    ctx.db.rpc<Row>("mi_get_settings", {}),
    runsOf(ctx, 7),
    ctx.db.rpc<Row>("mi_accuracy", {}),
    latestReport(ctx.blob),
  ]);
  return {
    settings: miSettingsFromRow(settingsRow),
    updatedAt: (settingsRow.updated_at as string | undefined) ?? null,
    runs,
    versions: toAccuracy(accuracyRaw).versions,
    sources: report?.sources ?? null,
  };
}

/** The Daily Review: the chosen day's report (default the latest), the days on hand, and the weights in use. */
export async function reviewView(ctx: MiCtx, q: Record<string, unknown>) {
  const [dates, settings] = await Promise.all([reviewDates(ctx.blob), settingsOf(ctx)]);
  const latest = dates.at(-1) ?? null;
  const date = typeof q.date === "string" && ISO_DAY.test(q.date) && dates.includes(q.date) ? q.date : latest;
  return {
    date,
    latest,
    dates: dates.slice(-60).reverse(),
    report: date ? await readReview(ctx.blob, date) : null,
    adopted: settings.modelTuning,
  };
}

export async function predictionDetailView(ctx: MiCtx, id: number) {
  const [raw, report] = await Promise.all([ctx.db.rpc<Row | null>("mi_prediction_detail", { id }), latestReport(ctx.blob)]);
  if (!raw || !raw.prediction) return null;
  return {
    prediction: withSpikes([toPrediction(raw.prediction)], report)[0],
    commitment: (raw.prediction.commitment as string) ?? null,
    modelVersion: raw.model_version ?? null,
    trades: (raw.trades ?? []) as Row[],
    path: raw.path ?? null,
    matched: raw.matched ?? null,
  };
}
