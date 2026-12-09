import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../src/types/database.js";
import { getSupabaseAdmin } from "./supabaseAdmin.js";
import { notifyStaff } from "./staffPush.js";
import {
  AlertCollector,
  SnapshotBuilder,
  addDays,
  alertKey,
  bulkFileLines,
  byBiggestRise,
  chooseBaseline,
  decodeSnapshot,
  dropRepeats,
  groupInventory,
  parseBulkLine,
  snapshotDateFromName,
  snapshotName,
  type AlertCandidate,
  type InventoryLine,
  type Prices,
} from "./priceWatchCompare.js";
import {
  MARKET_ALERTS_PER_CHECK,
  formatRisePct,
  priceAlertsAdminPath,
  settingsFromRow,
  type PriceAlertScope,
  type PriceWatchRun,
  type PriceWatchSettings,
} from "../../src/admin/utils/priceWatch.js";

// The daily market price check behind the admin Price Alerts tab.
//
//   1. Ask Scryfall which default_cards bulk file is current. Its date is the
//      "price day"; each price day is checked once (price_watch_runs.price_date
//      is unique), so a retried cron or a "Check now" the same day is a no-op.
//   2. Pick the earlier day to compare with (chooseBaseline) and load that
//      day's prices from the private price-snapshots bucket.
//   3. Stream today's file (~100k paper printings), comparing each printing as
//      it goes and building today's price file.
//   4. Save today's prices, then the alerts (inventory ones, plus the biggest
//      MARKET_ALERTS_PER_CHECK market ones), skipping cards already alerted on
//      inside the window unless they climbed another N% (dropRepeats).
//   5. One push per scope (best-effort), then trim old files, alerts and runs.
//
// The day-by-day prices never go into Postgres (the database is on Supabase's
// free plan); only the alerts do. Scryfall asks for one bulk download a day
// rather than per-card API calls, which is exactly this.

type Admin = SupabaseClient<Database>;
type RunRow = Database["public"]["Tables"]["price_watch_runs"]["Row"];
type AlertInsert = Database["public"]["Tables"]["price_alerts"]["Insert"];

const BULK_INDEX_URL = "https://api.scryfall.com/bulk-data";
export const USER_AGENT = "GeegaGames/1.0 (+https://geega-games.com)";

export const SNAPSHOT_BUCKET = "price-snapshots";
export const SNAPSHOT_FOLDER = "daily";
/** Longest lookback is 7 days; a few spare days ride out missed checks. */
const SNAPSHOT_KEEP_DAYS = 10;
const ALERT_KEEP_DAYS = 14;
const RUN_KEEP_DAYS = 120;
/** A check still "running" after this long died part-way and may be retried. */
const STALE_RUN_MS = 10 * 60 * 1000;
const PAGE_SIZE = 1000;
const INSERT_BATCH = 500;
/**
 * A full default_cards file has ~100k priced paper printings. Far fewer means
 * the download was cut short or Scryfall changed the format — fail loudly
 * rather than save a near-empty price file that would hide every rise.
 */
export const MIN_EXPECTED_PRINTINGS = 20_000;

export interface PriceWatchOptions {
  trigger: "schedule" | "manual";
  /** For tests. */
  fetchImpl?: typeof fetch;
  minExpectedPrintings?: number;
  now?: () => Date;
}

export type PriceWatchOutcome =
  | { status: "completed"; run: PriceWatchRun }
  | { status: "skipped"; reason: "disabled" }
  | { status: "skipped"; reason: "already_checked" | "in_progress"; priceDate: string };

export interface BulkSource {
  downloadUri: string;
  updatedAt: string;
  priceDate: string;
}

export function runFromRow(row: RunRow): PriceWatchRun {
  return {
    id: row.id,
    priceDate: row.price_date,
    status: row.status as PriceWatchRun["status"],
    trigger: row.trigger === "manual" ? "manual" : "schedule",
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    baselineDate: row.baseline_date,
    lookbackDays: row.lookback_days,
    printingsChecked: row.printings_checked,
    inventoryAlerts: row.inventory_alerts,
    marketAlerts: row.market_alerts,
    marketAlertsFound: row.market_alerts_found,
    error: row.error,
  };
}

export async function loadPriceWatchSettings(admin: Admin): Promise<PriceWatchSettings> {
  const { data, error } = await admin.from("price_watch_settings").select("*").eq("id", true).maybeSingle();
  if (error) throw new Error(`Could not load price alert settings: ${error.message}`);
  if (!data) throw new Error("Price alert settings are missing (is the price alerts migration applied?).");
  return settingsFromRow(data);
}

/** Scryfall's current default_cards file and its price day (also used by Market Intelligence). */
export async function findBulkFile(fetchImpl: typeof fetch): Promise<BulkSource> {
  const res = await fetchImpl(BULK_INDEX_URL, {
    headers: { Accept: "application/json", "User-Agent": USER_AGENT },
  });
  if (!res.ok) throw new Error(`Scryfall's bulk data list didn't load (${res.status}).`);
  const index = (await res.json()) as {
    data?: { type?: string; jsonl_download_uri?: string; download_uri?: string; updated_at?: string }[];
  };
  const entry = index.data?.find((e) => e.type === "default_cards");
  const uri = entry?.jsonl_download_uri ?? entry?.download_uri;
  const updatedAt = entry?.updated_at ? new Date(entry.updated_at) : null;
  if (!entry || !uri || !updatedAt || Number.isNaN(updatedAt.getTime())) {
    throw new Error("Scryfall's bulk data list has no default_cards file.");
  }
  // Only ever download from Scryfall itself.
  const host = new URL(uri).hostname.toLowerCase();
  if (!(host === "scryfall.io" || host.endsWith(".scryfall.io") || host === "scryfall.com" || host.endsWith(".scryfall.com"))) {
    throw new Error(`Unexpected download host for Scryfall's bulk data: ${host}`);
  }
  return { downloadUri: uri, updatedAt: updatedAt.toISOString(), priceDate: updatedAt.toISOString().slice(0, 10) };
}

/**
 * Claims the price day. Returns the run id to work under, or why not: the
 * day is done, or another check is on it right now. A check that failed, or
 * one that's been "running" too long to be alive, is taken over (same row).
 */
async function claimRun(
  admin: Admin,
  source: BulkSource,
  settings: PriceWatchSettings,
  trigger: PriceWatchOptions["trigger"],
  now: Date,
): Promise<{ runId: string } | { skip: "already_checked" | "in_progress" }> {
  const { data: existing, error } = await admin
    .from("price_watch_runs")
    .select("id, status, started_at")
    .eq("price_date", source.priceDate)
    .maybeSingle();
  if (error) throw new Error(error.message);

  const fields = {
    source_updated_at: source.updatedAt,
    status: "running",
    trigger,
    started_at: now.toISOString(),
    finished_at: null,
    baseline_date: null,
    lookback_days: settings.lookbackDays,
    printings_checked: 0,
    inventory_alerts: 0,
    market_alerts: 0,
    market_alerts_found: 0,
    settings: settings as unknown as Json,
    error: null,
  };

  if (!existing) {
    const { data, error: insertError } = await admin
      .from("price_watch_runs")
      .insert({ price_date: source.priceDate, ...fields })
      .select("id")
      .single();
    if (insertError) {
      if (insertError.code === "23505") return { skip: "in_progress" };
      throw new Error(insertError.message);
    }
    return { runId: data.id };
  }

  if (existing.status === "completed") return { skip: "already_checked" };
  if (existing.status === "running" && now.getTime() - new Date(existing.started_at).getTime() < STALE_RUN_MS) {
    return { skip: "in_progress" };
  }
  // Take it over only if nobody else did first.
  const { data: taken, error: takeError } = await admin
    .from("price_watch_runs")
    .update(fields)
    .eq("id", existing.id)
    .eq("status", existing.status)
    .eq("started_at", existing.started_at)
    .select("id");
  if (takeError) throw new Error(takeError.message);
  if (!taken || taken.length === 0) return { skip: "in_progress" };
  return { runId: existing.id };
}

async function savedSnapshotDates(admin: Admin): Promise<string[]> {
  const { data, error } = await admin.storage
    .from(SNAPSHOT_BUCKET)
    .list(SNAPSHOT_FOLDER, { limit: 100, sortBy: { column: "name", order: "asc" } });
  if (error) throw new Error(`Could not list saved prices: ${error.message}`);
  return (data ?? []).map((f) => snapshotDateFromName(f.name)).filter((d): d is string => d != null);
}

async function readSnapshot(admin: Admin, date: string): Promise<Map<string, Prices>> {
  const { data, error } = await admin.storage.from(SNAPSHOT_BUCKET).download(`${SNAPSHOT_FOLDER}/${snapshotName(date)}`);
  if (error || !data) throw new Error(error?.message ?? "missing");
  return decodeSnapshot(Buffer.from(await data.arrayBuffer())).prices;
}

/**
 * The baseline day and its prices. A saved file that can't be read is passed
 * over for the next best day (and logged), so one bad file can't stop alerts
 * for a whole week.
 */
async function loadBaseline(
  admin: Admin,
  priceDate: string,
  lookbackDays: number,
): Promise<{ date: string; prices: Map<string, Prices> } | null> {
  let dates = await savedSnapshotDates(admin);
  for (;;) {
    const date = chooseBaseline(dates, priceDate, lookbackDays);
    if (!date) return null;
    try {
      return { date, prices: await readSnapshot(admin, date) };
    } catch (err) {
      console.warn("[priceWatch] skipping unreadable price file", date, err instanceof Error ? err.message : err);
      dates = dates.filter((d) => d !== date);
    }
  }
}

async function loadInventory(admin: Admin): Promise<InventoryLine[]> {
  const lines: InventoryLine[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await admin
      .from("inventory_items")
      .select("id, scryfall_id, finish, quantity, price_cents")
      .eq("status", "active")
      .gt("quantity", 0)
      .not("scryfall_id", "is", null)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not load inventory: ${error.message}`);
    for (const row of data ?? []) {
      if (!row.scryfall_id) continue;
      lines.push({ scryfallId: row.scryfall_id, finish: row.finish, quantity: row.quantity, priceCents: row.price_cents });
    }
    if (!data || data.length < PAGE_SIZE) return lines;
  }
}

/** alertKey() → highest price already alerted on after the baseline day (and before today). */
async function priorPeaks(admin: Admin, baselineDate: string, priceDate: string): Promise<Map<string, number>> {
  const peaks = new Map<string, number>();
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await admin
      .from("price_alerts")
      .select("id, scope, scryfall_id, finish, current_cents")
      .gt("price_date", baselineDate)
      .lt("price_date", priceDate)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not load earlier alerts: ${error.message}`);
    for (const row of data ?? []) {
      const key = alertKey(row.scope as PriceAlertScope, row.scryfall_id, row.finish);
      peaks.set(key, Math.max(peaks.get(key) ?? 0, row.current_cents));
    }
    if (!data || data.length < PAGE_SIZE) return peaks;
  }
}

function toInsert(runId: string, priceDate: string, baselineDate: string, c: AlertCandidate): AlertInsert {
  return {
    run_id: runId,
    scope: c.scope,
    price_date: priceDate,
    baseline_date: baselineDate,
    scryfall_id: c.printing.id,
    finish: c.finish,
    card_name: c.printing.name,
    set_code: c.printing.setCode,
    set_name: c.printing.setName,
    collector_number: c.printing.collectorNumber,
    rarity: c.printing.rarity,
    image_url: c.printing.imageUrl,
    baseline_cents: c.baselineCents,
    current_cents: c.currentCents,
    change_pct: c.changePct,
    in_stock_quantity: c.inStockQuantity,
    listed_min_cents: c.listedMinCents,
    listed_max_cents: c.listedMaxCents,
  };
}

/** "Ragavan +18% · Sol Ring +12% · +3 more" */
export function alertSummary(candidates: AlertCandidate[], total = candidates.length, show = 3): string {
  const named = candidates.slice(0, show).map((c) => `${c.printing.name} ${formatRisePct(c.changePct)}`);
  const more = total - named.length;
  return [...named, more > 0 ? `+${more.toLocaleString("en-US")} more` : null].filter(Boolean).join(" · ");
}

async function notify(
  priceDate: string,
  settings: PriceWatchSettings,
  inventory: AlertCandidate[],
  market: AlertCandidate[],
  marketFound: number,
): Promise<void> {
  if (inventory.length > 0) {
    const n = inventory.length;
    await notifyStaff({
      key: `price_alert:inventory:${priceDate}`,
      kind: "price_alert",
      title: `Price alert · ${n} of your cards ${n === 1 ? "is" : "are"} up ${settings.inventoryRisePct}%+`,
      body: alertSummary(inventory),
      url: priceAlertsAdminPath("inventory"),
      tag: "price_alert:inventory",
    });
  }
  if (market.length > 0) {
    await notifyStaff({
      key: `price_alert:market:${priceDate}`,
      kind: "price_alert",
      title: `Price alert · ${marketFound.toLocaleString("en-US")} Magic card${marketFound === 1 ? "" : "s"} up ${settings.marketRisePct}%+`,
      body: alertSummary(market, marketFound),
      url: priceAlertsAdminPath("market"),
      tag: "price_alert:market",
    });
  }
}

/** Old price files, alerts and run rows. Best-effort: a failure here never fails the check. */
async function cleanUp(admin: Admin, priceDate: string): Promise<void> {
  const fileCutoff = addDays(priceDate, -SNAPSHOT_KEEP_DAYS);
  try {
    const old = (await savedSnapshotDates(admin)).filter((d) => d < fileCutoff);
    if (old.length > 0) {
      const { error } = await admin.storage
        .from(SNAPSHOT_BUCKET)
        .remove(old.map((d) => `${SNAPSHOT_FOLDER}/${snapshotName(d)}`));
      if (error) throw new Error(error.message);
    }
  } catch (err) {
    console.warn("[priceWatch] couldn't remove old price files", err instanceof Error ? err.message : err);
  }
  const results = await Promise.allSettled([
    admin.from("price_alerts").delete().lt("price_date", addDays(priceDate, -ALERT_KEEP_DAYS)),
    admin.from("price_watch_runs").delete().lt("price_date", addDays(priceDate, -RUN_KEEP_DAYS)),
  ]);
  for (const r of results) {
    if (r.status === "rejected") console.warn("[priceWatch] cleanup failed", r.reason);
    else if (r.value.error) console.warn("[priceWatch] cleanup failed", r.value.error.message);
  }
}

export async function runPriceWatch(options: PriceWatchOptions): Promise<PriceWatchOutcome> {
  const admin = getSupabaseAdmin();
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const minPrintings = options.minExpectedPrintings ?? MIN_EXPECTED_PRINTINGS;

  const settings = await loadPriceWatchSettings(admin);
  if (!settings.inventoryEnabled && !settings.marketEnabled) return { status: "skipped", reason: "disabled" };

  const source = await findBulkFile(fetchImpl);
  const claim = await claimRun(admin, source, settings, options.trigger, now());
  if ("skip" in claim) return { status: "skipped", reason: claim.skip, priceDate: source.priceDate };
  const { runId } = claim;

  try {
    // Alerts left by an earlier, failed attempt at this same day.
    const { error: clearError } = await admin.from("price_alerts").delete().eq("run_id", runId);
    if (clearError) throw new Error(clearError.message);

    const baseline = await loadBaseline(admin, source.priceDate, settings.lookbackDays);
    const stock = groupInventory(await loadInventory(admin));
    const collector = new AlertCollector(settings, baseline?.prices ?? null, stock);
    const today = new SnapshotBuilder();

    const res = await fetchImpl(source.downloadUri, { headers: { "User-Agent": USER_AGENT } });
    if (!res.ok || !res.body) throw new Error(`Scryfall's bulk data download failed (${res.status}).`);
    for await (const line of bulkFileLines(res.body)) {
      const printing = parseBulkLine(line);
      if (!printing) continue;
      today.add(printing.id, printing.prices);
      collector.add(printing);
    }
    if (today.size < minPrintings) {
      throw new Error(
        `Scryfall's file had only ${today.size.toLocaleString("en-US")} priced paper printings (expected about 100,000), so nothing was saved.`,
      );
    }

    const { error: saveError } = await admin.storage
      .from(SNAPSHOT_BUCKET)
      .upload(`${SNAPSHOT_FOLDER}/${snapshotName(source.priceDate)}`, today.encode(source.priceDate, source.updatedAt), {
        contentType: "application/gzip",
        upsert: true,
      });
    if (saveError) throw new Error(`Could not save today's prices: ${saveError.message}`);

    let inventory: AlertCandidate[] = [];
    let market: AlertCandidate[] = [];
    let marketFound = 0;
    if (baseline) {
      const peaks = await priorPeaks(admin, baseline.date, source.priceDate);
      const risePctFor = (scope: PriceAlertScope) =>
        scope === "inventory" ? settings.inventoryRisePct : settings.marketRisePct;
      inventory = dropRepeats(collector.inventory, peaks, risePctFor).sort(byBiggestRise);
      const allMarket = dropRepeats(collector.market, peaks, risePctFor).sort(byBiggestRise);
      marketFound = allMarket.length;
      market = allMarket.slice(0, MARKET_ALERTS_PER_CHECK);

      const rows = [...inventory, ...market].map((c) => toInsert(runId, source.priceDate, baseline.date, c));
      for (let i = 0; i < rows.length; i += INSERT_BATCH) {
        const { error } = await admin.from("price_alerts").insert(rows.slice(i, i + INSERT_BATCH));
        if (error) throw new Error(`Could not save alerts: ${error.message}`);
      }
    }

    const { data: done, error: doneError } = await admin
      .from("price_watch_runs")
      .update({
        status: "completed",
        finished_at: now().toISOString(),
        baseline_date: baseline?.date ?? null,
        printings_checked: today.size,
        inventory_alerts: inventory.length,
        market_alerts: market.length,
        market_alerts_found: marketFound,
        error: null,
      })
      .eq("id", runId)
      .select("*")
      .single();
    if (doneError || !done) throw new Error(doneError?.message ?? "Could not finish the check.");

    // notifyStaff never throws; it logs its own failures.
    await notify(source.priceDate, settings, inventory, market, marketFound);
    await cleanUp(admin, source.priceDate);

    return { status: "completed", run: runFromRow(done) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const { error } = await admin
      .from("price_watch_runs")
      .update({ status: "failed", finished_at: now().toISOString(), error: message.slice(0, 1000) })
      .eq("id", runId);
    if (error) console.error("[priceWatch] couldn't record the failure", error.message);
    throw err;
  }
}
