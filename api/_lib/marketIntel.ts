import { gunzipSync, gzipSync } from "node:zlib";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../src/types/database.js";
import { getSupabaseAdmin } from "./supabaseAdmin.js";
import { findBulkFile, SNAPSHOT_BUCKET, SNAPSHOT_FOLDER, USER_AGENT } from "./priceWatch.js";
import {
  bulkFileLines,
  decodeSnapshot,
  marketFinishOf,
  priceKindsForFinish,
  snapshotDateFromName,
  snapshotName,
  type Prices,
} from "./priceWatchCompare.js";
import { decodeHistory, encodeHistory, mergeHistory, missingDates, trimHistory, type HistoryDay, type PriceHistory } from "./marketIntelHistory.js";
import {
  CONTROL_CODE,
  KIND_OF_FINISH,
  MODEL_CODE,
  MOMENTUM_CODE,
  analyzeMarket,
  cooldownKey,
  emergingTrends,
  modelParamsFrom,
  addRelease,
  parseBulkLine,
  type OracleReleases,
  selectControls,
  selectModel,
  selectMomentum,
  storedFeatures,
  versionParams,
  watchItems,
  type Candidate,
  type ModelParams,
  type PrintingMeta,
} from "./marketIntelModel.js";
import { fetchCardKingdom, fetchTcgLows, type CkQuote, type TcgNeed } from "./marketIntelSources.js";
import { runReview } from "./marketIntelReview.js";
import {
  addDaysIso,
  assumptionsFrom,
  miSettingsFromRow,
  seriesKey,
  type MiFinish,
  type MiReport,
  type MiSpike,
  type MiSettings,
  type MiSourcing,
} from "../../src/admin/utils/marketIntel.js";

// The daily Market Intelligence run (cron /api/market-intel/process, or "Run
// now" on the admin Settings page):
//
//   1. Claim Scryfall's current price day (mi_runs.price_date is unique), so a
//      retried cron is a no-op — except a later run may retry just the
//      purchase-price step if that's all that failed.
//   2. Stream Scryfall's default_cards file (~100k printings), add today to
//      the 35-day price history file (filling missed days, and the very first
//      time the whole history, from the price alerts' daily files), save it.
//   3. Score every card, pick the model's predictions, the momentum baseline
//      and the matched controls, and record them — with a simulated buy each —
//      in one database call that never adds to a day already recorded.
//   4. Record today's price for every card under test, then let the database
//      record each checkpoint that's due and close simulated positions whose
//      exit rule fired.
//   5. The Daily Review (marketIntelReview.ts): save today's scored cards,
//      grade earlier days' cards whose 7/14/30-day windows have passed, and
//      write the day's review. It never changes the model by itself.
//   6. Value the store's own cards, find emerging trends, quote purchase
//      prices (Card Kingdom; TCGplayer Low when turned on), and save it all as
//      the day's report file for the admin pages.
//
// Every step but the review and the purchase prices must succeed or the run
// is marked failed (and retried by the next run); a review that fails or runs
// out of time picks up where it left off the next day. Nothing here changes a
// price, listing, inventory or purchase.

export const HISTORY_PATH = "market-intel/history-v1.bin.gz";
export const REPORT_FOLDER = "market-intel/reports";
const REPORT_KEEP_DAYS = 14;
const MIN_EXPECTED_PRINTINGS = 20_000;
/** The price-snapshots bucket takes files up to 20 MB; keep the history under that. */
const MAX_HISTORY_BYTES = 19 * 1024 * 1024;
/** Purchase-price lookups are skipped (and retried later) past this much of the run. */
const SOURCING_DEADLINE_MS = 80_000;
/** The review starts no new day's grading past this much of the run (it continues the next day). */
const REVIEW_DEADLINE_MS = 55_000;

export function reportPath(date: string): string {
  return `${REPORT_FOLDER}/${date}.json.gz`;
}

/* ------------------------------------------------------------------ *
 * Dependencies (Supabase in production; PGlite and memory in tests)
 * ------------------------------------------------------------------ */

export interface MiDb {
  /** Calls a public.mi_* function with its single jsonb argument. */
  rpc<T = unknown>(fn: string, p: Record<string, unknown>): Promise<T>;
}

export interface MiBlob {
  get(path: string): Promise<Buffer | null>;
  put(path: string, data: Buffer): Promise<void>;
  /** File names directly under a folder. */
  list(folder: string): Promise<string[]>;
  remove(paths: string[]): Promise<void>;
}

type Admin = SupabaseClient<Database>;

export function supabaseMiDb(admin: Admin): MiDb {
  return {
    async rpc<T>(fn: string, p: Record<string, unknown>): Promise<T> {
      // The generated types don't know every mi_* function's argument name.
      const { data, error } = await (admin.rpc as unknown as (f: string, a: unknown) => PromiseLike<{ data: unknown; error: { message: string } | null }>)(fn, { p });
      if (error) throw new Error(`${fn}: ${error.message}`);
      return data as T;
    },
  };
}

export function supabaseBlob(admin: Admin, bucket = SNAPSHOT_BUCKET): MiBlob {
  const store = () => admin.storage.from(bucket);
  return {
    async get(path) {
      const { data, error } = await store().download(path);
      if (error || !data) {
        const status = (error as { statusCode?: string | number } | null)?.statusCode;
        if (String(status) === "404" || /not.?found/i.test(error?.message ?? "")) return null;
        throw new Error(`Could not read ${path}: ${error?.message ?? "no data"}`);
      }
      return Buffer.from(await data.arrayBuffer());
    },
    async put(path, data) {
      const { error } = await store().upload(path, data, { contentType: "application/gzip", upsert: true });
      if (error) throw new Error(`Could not save ${path}: ${error.message}`);
    },
    async list(folder) {
      const { data, error } = await store().list(folder, { limit: 1000, sortBy: { column: "name", order: "asc" } });
      if (error) throw new Error(`Could not list ${folder}: ${error.message}`);
      return (data ?? []).map((f) => f.name);
    },
    async remove(paths) {
      if (paths.length === 0) return;
      const { error } = await store().remove(paths);
      if (error) throw new Error(error.message);
    },
  };
}

/* ------------------------------------------------------------------ *
 * Run
 * ------------------------------------------------------------------ */

export interface MiRunOptions {
  trigger: "schedule" | "manual" | "preview";
  db?: MiDb;
  blob?: MiBlob;
  fetchImpl?: typeof fetch;
  minExpectedPrintings?: number;
  /** A finished day whose purchase-price step failed or was skipped gets that step retried. Default true. */
  retrySourcing?: boolean;
  /** For tests: milliseconds since the run started. */
  elapsed?: () => number;
  /** For tests: today's UTC date (YYYY-MM-DD), for telling a stale Scryfall file from today's. */
  utcToday?: () => string;
}

export type MiRunOutcome =
  | {
      status: "completed";
      runId: number;
      priceDate: string;
      historyDays: number;
      predictions: { model: number; momentum: number; control: number; recorded: number; existing: number };
      evaluations: number;
      exits: number;
      sourcing: string;
    }
  | { status: "sourcing_retried"; runId: number; priceDate: string; sourcing: string }
  | { status: "skipped"; reason: "disabled" | "already_done" | "in_progress"; priceDate?: string };

interface Claim {
  action: "run" | "skip" | "sourcing_only";
  run_id: number;
  reason?: "already_done" | "in_progress";
}

interface InventoryLine {
  id: string;
  scryfall_id: string;
  finish: string;
  condition: string;
  quantity: number;
  price_cents: number | null;
  cost_cents: number | null;
  card_name: string;
}

interface OpenPrediction {
  id: number;
  scryfall_id: string;
  finish: MiFinish;
  set_code: string;
  tcgplayer_id: number | null;
  last_cents: number | null;
  entry_cents: number;
}

export async function runMarketIntel(options: MiRunOptions): Promise<MiRunOutcome> {
  const admin = options.db && options.blob ? null : getSupabaseAdmin();
  const db = options.db ?? supabaseMiDb(admin!);
  const blob = options.blob ?? supabaseBlob(admin!);
  const fetchImpl = options.fetchImpl ?? fetch;
  const started = Date.now();
  const elapsed = options.elapsed ?? (() => Date.now() - started);
  const timings: Record<string, number> = {};
  const lap = (name: string) => (timings[name] = elapsed());

  const settings = miSettingsFromRow(await db.rpc<Record<string, unknown>>("mi_get_settings", {}));
  if (!settings.enabled) return { status: "skipped", reason: "disabled" };

  const source = await findBulkFile(fetchImpl);
  const claim = await db.rpc<Claim>("mi_claim_run", {
    price_date: source.priceDate,
    source_updated_at: source.updatedAt,
    trigger: options.trigger,
    retry_sourcing: options.retrySourcing ?? true,
  });
  if (claim.action === "skip") return { status: "skipped", reason: claim.reason ?? "already_done", priceDate: source.priceDate };
  if (claim.action === "sourcing_only") {
    const status = await retrySourcing(db, blob, settings, source.priceDate, claim.run_id, fetchImpl);
    return { status: "sourcing_retried", runId: claim.run_id, priceDate: source.priceDate, sourcing: status };
  }
  const runId = claim.run_id;
  const priceDate = source.priceDate;

  try {
    // 1. History so far (an unreadable file is rebuilt from the daily files).
    let history: PriceHistory | null = null;
    try {
      const buf = await blob.get(HISTORY_PATH);
      if (buf) history = decodeHistory(buf);
    } catch (err) {
      console.warn("[marketIntel] rebuilding unreadable history", err instanceof Error ? err.message : err);
    }
    lap("history_loaded");

    // 2. Today's prices and card details.
    const today = new Map<string, Prices>();
    const meta = new Map<string, PrintingMeta>();
    // Every paper printing's release date per card, priced or not (an
    // upcoming set's previewed cards have no price yet but announce a reprint).
    const releases: OracleReleases = new Map();
    const res = await fetchImpl(source.downloadUri, { headers: { "User-Agent": USER_AGENT } });
    if (!res.ok || !res.body) throw new Error(`Scryfall's bulk data download failed (${res.status}).`);
    for await (const line of bulkFileLines(res.body)) {
      const parsed = parseBulkLine(line);
      if (!parsed) continue;
      addRelease(releases, parsed.meta);
      if (!parsed.prices) continue;
      today.set(parsed.meta.id, parsed.prices);
      meta.set(parsed.meta.id, parsed.meta);
    }
    const minPrintings = options.minExpectedPrintings ?? MIN_EXPECTED_PRINTINGS;
    if (today.size < minPrintings) {
      throw new Error(`Scryfall's file had only ${today.size.toLocaleString("en-US")} priced paper printings (expected about 100,000).`);
    }
    lap("streamed");

    // 3. Missed days from the price alerts' daily files, then today; save.
    const saved = (await blob.list(SNAPSHOT_FOLDER)).map(snapshotDateFromName).filter((d): d is string => d != null);
    const fill: HistoryDay[] = [];
    for (const date of missingDates(history, saved, priceDate)) {
      try {
        const buf = await blob.get(`${SNAPSHOT_FOLDER}/${snapshotName(date)}`);
        if (buf) fill.push({ date, prices: decodeSnapshot(buf).prices });
      } catch (err) {
        console.warn("[marketIntel] skipping unreadable daily file", date, err instanceof Error ? err.message : err);
      }
    }
    history = mergeHistory(history, [...fill, { date: priceDate, prices: today }]);
    let encoded = encodeHistory(history);
    // Never expected (a full history is a few MB), but if it ever outgrows the
    // bucket's limit, keep fewer days rather than fail the run.
    while (encoded.length > MAX_HISTORY_BYTES && history.dates.length > 15) {
      history = trimHistory(history, history.dates.length - 5);
      encoded = encodeHistory(history);
    }
    await blob.put(HISTORY_PATH, encoded);
    lap("history_saved");

    // 4. Score and pick.
    const params = modelParamsFrom(settings);
    const cands = analyzeMarket(history, meta, priceDate, params, releases);
    const vp = versionParams(params);
    const [modelV, momentumV, controlV] = await Promise.all([
      db.rpc<{ id: number }>("mi_model_version", {
        strategy: "model",
        code: MODEL_CODE,
        params: vp.model,
        description: params.weights
          ? `Heuristic score with weights ${settings.modelTuning?.auto ? "the model chose itself (self-tuning) from" : "adopted from"} the ${settings.modelTuning?.reviewDate ?? ""} Daily Review: ${settings.modelTuning?.label ?? "custom"}.`.slice(0, 500)
          : "Heuristic score: persistence, breadth, finish, acceleration, steadiness, early-stage.",
      }),
      db.rpc<{ id: number }>("mi_model_version", { strategy: "momentum", code: MOMENTUM_CODE, params: vp.momentum, description: "Biggest 7-day risers." }),
      db.rpc<{ id: number }>("mi_model_version", { strategy: "control", code: CONTROL_CODE, params: vp.control, description: "Random card matched on finish, rarity and price band." }),
    ]);
    const recent = await db.rpc<{ strategy: string; scryfall_id: string; finish: string; price_date: string }[]>("mi_recent_keys", {
      since: addDaysIso(priceDate, -params.cooldownDays),
    });
    const cooldown = new Set(
      recent.filter((r) => r.price_date < priceDate).map((r) => cooldownKey(r.strategy, r.scryfall_id, r.finish)),
    );
    const { picks: modelPicks, watch } = selectModel(cands, params, cooldown);
    const momentumPicks = selectMomentum(cands, params, cooldown, params.perDay);
    const taken = new Set([...modelPicks, ...momentumPicks].map((c) => c.key));
    const controls = selectControls(modelPicks, cands, cooldown, taken, priceDate);
    lap("analyzed");

    // 5. Record (one call; a day already recorded is left as it was). If
    // Scryfall's file is more than a day old (an outage on their side), the
    // database would refuse predictions for it, so none are made today —
    // checkpoints and exits below still run.
    const utcToday = options.utcToday?.() ?? new Date().toISOString().slice(0, 10);
    const stalePrices = priceDate < addDaysIso(utcToday, -1);
    const predictions = stalePrices ? [] : [
      ...modelPicks.map((c) => predictionRow("model", modelV.id, c, params)),
      ...momentumPicks.map((c) => predictionRow("momentum", momentumV.id, c, params)),
      ...controls.map(({ control, match }) => ({
        ...predictionRow("control", controlV.id, control, params),
        match_scryfall_id: match.meta.id,
        match_finish: match.finish,
      })),
    ];
    const recorded = await db.rpc<{ recorded: number; existing?: number; model?: number; momentum?: number; control?: number }>(
      "mi_record_predictions",
      { run_id: runId, assumptions: assumptionsFrom(settings), predictions },
    );
    lap("recorded");

    // 6. Today's price for every card under test; then checkpoints and exits.
    const tracked = await db.rpc<{ scryfall_id: string; finish: MiFinish }[]>("mi_tracked_series", { today: priceDate });
    const obsRows = tracked
      .map((t) => ({ scryfall_id: t.scryfall_id, finish: t.finish, cents: today.get(t.scryfall_id)?.[KIND_OF_FINISH[t.finish]] ?? null }))
      .filter((r) => r.cents != null);
    await db.rpc("mi_append_observations", { date: priceDate, rows: obsRows });
    const evals = await db.rpc<{ recorded: number }>("mi_evaluate_due", { today: priceDate });
    const exits = await db.rpc<{ recorded: number }>("mi_settle_positions", { today: priceDate });
    lap("evaluated");

    // 7. The Daily Review. Never fails the run: what it doesn't finish, it finishes tomorrow.
    let review: Record<string, unknown>;
    try {
      const r = await runReview({
        db,
        blob,
        history,
        meta,
        releases,
        priceDate,
        cands,
        params,
        adopted: settings.modelTuning,
        autoTune: settings.autoTune,
        outOfTime: () => elapsed() > REVIEW_DEADLINE_MS,
      });
      review = {
        status: r.status,
        backfilled: r.backfilled,
        processed: r.processed,
        horizon: r.horizon,
        suggestion: r.suggestion,
        learned: r.learned,
        ...(r.autoChange ? { autoChange: r.autoChange } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[marketIntel] daily review failed", msg);
      review = { status: "failed", error: msg.slice(0, 300) };
    }
    lap("reviewed");

    // 8. The day's report: the store's cards, trends, purchase prices.
    const inventory = await db.rpc<InventoryLine[]>("mi_inventory_lines", {});
    const marks = inventoryMarks(inventory, today);
    const report: MiReport = {
      v: 1,
      priceDate,
      generatedAt: new Date().toISOString(),
      historyDays: history.dates.length,
      marks,
      spikes: spikesFor(cands, [...tracked.map((t) => seriesKey(t.scryfall_id.toLowerCase(), t.finish)), ...Object.keys(marks)]),
      trends: { ...emergingTrends(cands), watchlist: watchItems(watch) },
      sourcing: {},
      sources: { cardkingdom: "not run", tcgcsv: "not run", checkedAt: null },
    };
    let sourcingStatus = "skipped";
    let sourcingNote: string | null = "Out of time this run; retried by the next one.";
    if (elapsed() < SOURCING_DEADLINE_MS) {
      const open = await openModelPredictions(db, priceDate);
      const quoted = await quoteSourcing(open, settings, fetchImpl, meta, Math.max(10_000, SOURCING_DEADLINE_MS + 25_000 - elapsed()));
      report.sourcing = quoted.sourcing;
      report.sources = quoted.sources;
      sourcingStatus = quoted.status;
      sourcingNote = quoted.note;
    }
    lap("sourced");
    await blob.put(reportPath(priceDate), gzipSync(Buffer.from(JSON.stringify(report))));
    await pruneReports(blob, priceDate);
    lap("report_saved");

    await db.rpc("mi_finish_run", {
      run_id: runId,
      status: "completed",
      history_days: history.dates.length,
      printings_checked: today.size,
      evaluations_recorded: evals.recorded,
      exits_recorded: exits.recorded,
      sourcing_status: sourcingStatus,
      sourcing_note: sourcingNote,
      stats: {
        ms: timings,
        candidates: cands.length,
        eligible: cands.filter((c) => c.eligible).length,
        scored: cands.filter((c) => c.score != null).length,
        review,
        ...(stalePrices ? { stalePrices: true } : {}),
      },
    });
    return {
      status: "completed",
      runId,
      priceDate,
      historyDays: history.dates.length,
      predictions: {
        model: recorded.model ?? 0,
        momentum: recorded.momentum ?? 0,
        control: recorded.control ?? 0,
        recorded: recorded.recorded,
        existing: recorded.existing ?? 0,
      },
      evaluations: evals.recorded,
      exits: exits.recorded,
      sourcing: sourcingStatus,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      await db.rpc("mi_finish_run", { run_id: runId, status: "failed", error: message.slice(0, 1000) });
    } catch (finishErr) {
      console.error("[marketIntel] couldn't record the failure", finishErr);
    }
    throw err;
  }
}

function predictionRow(strategy: "model" | "momentum" | "control", versionId: number, c: Candidate, p: ModelParams) {
  return {
    strategy,
    model_version_id: versionId,
    scryfall_id: c.meta.id,
    finish: c.finish,
    oracle_id: c.meta.oracleId,
    card_name: c.meta.name,
    set_code: c.meta.setCode,
    set_name: c.meta.setName,
    collector_number: c.meta.collectorNumber,
    rarity: c.meta.rarity,
    tcgplayer_id: c.finish === "etched" ? (c.meta.tcgplayerEtchedId ?? c.meta.tcgplayerId) : c.meta.tcgplayerId,
    entry_cents: c.cents,
    target_pct: p.targetPct,
    window_days: p.windowDays,
    stage: c.stage,
    score: c.score,
    features: storedFeatures(c),
  };
}

/** Unconfirmed spikes today among the given cards (those under test and in stock), for the pages to label. */
export function spikesFor(cands: Candidate[], keys: string[]): Record<string, MiSpike> {
  const wanted = new Set(keys);
  const out: Record<string, MiSpike> = {};
  for (const c of cands) if (c.spike && wanted.has(c.key)) out[c.key] = c.spike;
  return out;
}

/** Today's market price for every card the store owns, by printing + market finish. */
export function inventoryMarks(lines: InventoryLine[], today: Map<string, Prices>): Record<string, number> {
  const marks: Record<string, number> = {};
  for (const line of lines) {
    const prices = today.get(line.scryfall_id.toLowerCase());
    if (!prices) continue;
    const kind = priceKindsForFinish(line.finish).find((k) => prices[k] != null);
    if (kind == null) continue;
    marks[seriesKey(line.scryfall_id.toLowerCase(), marketFinishOf(line.finish))] = prices[kind]!;
  }
  return marks;
}

async function openModelPredictions(db: MiDb, priceDate: string): Promise<OpenPrediction[]> {
  const list = await db.rpc<{ rows: OpenPrediction[] }>("mi_list_predictions", {
    strategy: "model",
    open_only: true,
    today: priceDate,
    limit: 1000,
  });
  return list.rows;
}

/** Purchase-price quotes for the open model predictions. Never throws. */
export async function quoteSourcing(
  open: OpenPrediction[],
  settings: MiSettings,
  fetchImpl: typeof fetch,
  meta: Map<string, PrintingMeta> | null,
  timeoutMs: number,
): Promise<{ sourcing: Record<string, MiSourcing>; sources: MiReport["sources"]; status: string; note: string | null }> {
  const sourcing: Record<string, MiSourcing> = {};
  for (const p of open) {
    sourcing[seriesKey(p.scryfall_id, p.finish)] = {
      tcgplayerId: p.tcgplayer_id,
      tcgMarketCents: p.last_cents ?? p.entry_cents,
      tcgLowCents: null,
      ck: null,
    };
  }
  const sources: MiReport["sources"] = {
    cardkingdom: settings.useCardKingdom ? "pending" : "off",
    tcgcsv: settings.useTcgcsv ? "pending" : "off",
    checkedAt: new Date().toISOString(),
  };
  if (open.length === 0 || (!settings.useCardKingdom && !settings.useTcgcsv)) {
    if (settings.useCardKingdom) sources.cardkingdom = "nothing to look up";
    if (settings.useTcgcsv) sources.tcgcsv = "nothing to look up";
    return { sourcing, sources, status: "completed", note: null };
  }
  const signal = AbortSignal.timeout(timeoutMs);
  const failures: string[] = [];
  let tried = 0;

  const tasks: Promise<void>[] = [];
  if (settings.useCardKingdom) {
    tried++;
    tasks.push(
      (async () => {
        try {
          const wanted = new Set(open.map((p) => p.scryfall_id.toLowerCase()));
          const quotes = await fetchCardKingdom(wanted, fetchImpl, signal);
          let found = 0;
          for (const p of open) {
            if (p.finish === "etched") continue; // Card Kingdom has no etched rows to match.
            const q: CkQuote | undefined = quotes.get(`${p.scryfall_id.toLowerCase()}|${p.finish === "foil" ? "foil" : "nonfoil"}`);
            if (q) {
              sourcing[seriesKey(p.scryfall_id, p.finish)].ck = q;
              found++;
            }
          }
          sources.cardkingdom = `ok: ${found} of ${open.length} found`;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          sources.cardkingdom = `failed: ${msg.slice(0, 200)}`;
          failures.push("Card Kingdom");
        }
      })(),
    );
  }
  if (settings.useTcgcsv) {
    tried++;
    tasks.push(
      (async () => {
        try {
          const needs: TcgNeed[] = open.map((p) => {
            const m = meta?.get(p.scryfall_id.toLowerCase());
            return {
              key: seriesKey(p.scryfall_id, p.finish),
              finish: p.finish,
              setCode: p.set_code,
              tcgplayerId: m?.tcgplayerId ?? p.tcgplayer_id,
              tcgplayerEtchedId: m?.tcgplayerEtchedId ?? null,
            };
          });
          const { lows, groupsFailed, groupsTried } = await fetchTcgLows(needs, fetchImpl, { signal });
          for (const [key, low] of lows) sourcing[key].tcgLowCents = low;
          sources.tcgcsv = `ok: ${lows.size} of ${open.length} found${groupsFailed ? ` (${groupsFailed} of ${groupsTried} sets failed)` : ""}`;
          if (groupsFailed > 0 && groupsFailed === groupsTried) failures.push("TCGplayer Low");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          sources.tcgcsv = `failed: ${msg.slice(0, 200)}`;
          failures.push("TCGplayer Low");
        }
      })(),
    );
  }
  await Promise.all(tasks);
  const status = failures.length === 0 ? "completed" : failures.length === tried ? "failed" : "partial";
  return { sourcing, sources, status, note: failures.length ? `${failures.join(" and ")} didn't load; retried by the next run.` : null };
}

/** A later run on a finished day: look up purchase prices again and update the report. */
async function retrySourcing(
  db: MiDb,
  blob: MiBlob,
  settings: MiSettings,
  priceDate: string,
  runId: number,
  fetchImpl: typeof fetch,
): Promise<string> {
  const existing = await readReport(blob, priceDate);
  const open = await openModelPredictions(db, priceDate);
  const quoted = await quoteSourcing(open, settings, fetchImpl, null, 60_000);
  const report: MiReport = existing ?? {
    v: 1,
    priceDate,
    generatedAt: new Date().toISOString(),
    historyDays: 0,
    marks: {},
    trends: { sets: [], cards: [], watchlist: [] },
    sourcing: {},
    sources: { cardkingdom: "not run", tcgcsv: "not run", checkedAt: null },
  };
  report.sourcing = quoted.sourcing;
  report.sources = quoted.sources;
  await blob.put(reportPath(priceDate), gzipSync(Buffer.from(JSON.stringify(report))));
  await db.rpc("mi_finish_run", { run_id: runId, sourcing_status: quoted.status, sourcing_note: quoted.note });
  return quoted.status;
}

export async function readReport(blob: MiBlob, date: string): Promise<MiReport | null> {
  const buf = await blob.get(reportPath(date));
  if (!buf) return null;
  const report = JSON.parse(gunzipSync(buf).toString("utf8")) as MiReport;
  return report && report.v === 1 ? report : null;
}

async function pruneReports(blob: MiBlob, priceDate: string): Promise<void> {
  try {
    const cutoff = addDaysIso(priceDate, -REPORT_KEEP_DAYS);
    const old = (await blob.list(REPORT_FOLDER))
      .map((name) => /^(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(name)?.[1])
      .filter((d): d is string => d != null && d < cutoff);
    await blob.remove(old.map(reportPath));
  } catch (err) {
    console.warn("[marketIntel] couldn't remove old reports", err instanceof Error ? err.message : err);
  }
}
