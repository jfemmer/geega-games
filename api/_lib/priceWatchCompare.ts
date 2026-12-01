import { createGunzip, gunzipSync, gzipSync } from "node:zlib";
import { StringDecoder } from "node:string_decoder";
import { Readable } from "node:stream";
import { isFoilPricedFinish, priceStringToCents } from "../../src/admin/services/scryfall.js";
import type { PriceAlertScope, PriceWatchSettings } from "../../src/admin/utils/priceWatch.js";

// The pure half of the daily price check (api/_lib/priceWatch.ts runs it):
// reading Scryfall's bulk file line by line, the compact daily price files
// kept in Storage, and deciding which cards rose enough to alert on. No
// database or network calls here, so it's all unit-tested directly.

/** Which Scryfall price: usd (nonfoil), usd_foil, usd_etched. */
export type PriceKind = 0 | 1 | 2;
export const USD: PriceKind = 0;
export const USD_FOIL: PriceKind = 1;
export const USD_ETCHED: PriceKind = 2;
const PRICE_KINDS: PriceKind[] = [USD, USD_FOIL, USD_ETCHED];

/** The finish a market alert is about, per price kind. */
const MARKET_FINISH = ["nonfoil", "foil", "etched"] as const;
export type MarketFinish = (typeof MARKET_FINISH)[number];

/** [usd, usd_foil, usd_etched] in cents; null when Scryfall has no price. */
export type Prices = [number | null, number | null, number | null];

/** What the job keeps from one Scryfall card object. */
export interface BulkPrinting {
  id: string;
  name: string;
  setCode: string;
  setName: string | null;
  collectorNumber: string;
  rarity: string | null;
  imageUrl: string | null;
  prices: Prices;
}

/** The few Scryfall fields read here (the bulk objects carry many more). */
interface BulkCard {
  object?: string;
  id?: string;
  name?: string;
  set?: string;
  set_name?: string;
  collector_number?: string;
  rarity?: string;
  layout?: string;
  digital?: boolean;
  games?: string[];
  image_uris?: { small?: string; normal?: string };
  card_faces?: { image_uris?: { small?: string; normal?: string } }[];
  prices?: { usd?: string | null; usd_foil?: string | null; usd_etched?: string | null };
}

function clip(value: string | undefined | null, max: number): string | null {
  if (!value) return null;
  return value.length > max ? value.slice(0, max) : value;
}

/**
 * One line of the bulk file → the printing, or null for anything that isn't a
 * priced paper card (digital-only printings, art series cards, cards with no
 * USD price, or a line that isn't a card object at all). Tolerates the plain
 * JSON-array format too ("[", "]" and trailing commas).
 */
export function parseBulkLine(line: string): BulkPrinting | null {
  let text = line.trim();
  if (text === "" || text === "[" || text === "]") return null;
  if (text.endsWith(",")) text = text.slice(0, -1);
  let card: BulkCard;
  try {
    card = JSON.parse(text) as BulkCard;
  } catch {
    return null;
  }
  if (!card || typeof card !== "object" || (card.object && card.object !== "card")) return null;
  if (!card.id || !card.name || !card.set || !card.collector_number) return null;
  if (card.digital) return null;
  if (Array.isArray(card.games) && !card.games.includes("paper")) return null;
  if (card.layout === "art_series") return null;

  const prices: Prices = [
    priceStringToCents(card.prices?.usd),
    priceStringToCents(card.prices?.usd_foil),
    priceStringToCents(card.prices?.usd_etched),
  ];
  if (prices.every((p) => p == null || p <= 0)) return null;

  const image =
    card.image_uris?.small ?? card.card_faces?.[0]?.image_uris?.small ?? card.image_uris?.normal ?? null;
  return {
    id: card.id,
    name: clip(card.name, 300) ?? card.name,
    setCode: card.set.toUpperCase().slice(0, 20),
    setName: clip(card.set_name, 200),
    collectorNumber: card.collector_number.slice(0, 20),
    rarity: clip(card.rarity, 20),
    imageUrl: image && image.length <= 500 ? image : null,
    prices: prices.map((p) => (p != null && p > 0 ? p : null)) as Prices,
  };
}

/**
 * The lines of a downloaded bulk file. Scryfall serves it as a literal gzip
 * file (not HTTP compression), so it's gunzipped here — unless it arrives
 * already decompressed, which the first two bytes tell apart.
 */
export async function* bulkFileLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const first = await reader.read();
  if (first.done) return;
  async function* chunks(): AsyncGenerator<Buffer> {
    yield Buffer.from(first.value!);
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
      yield Buffer.from(next.value);
    }
  }
  const isGzip = first.value[0] === 0x1f && first.value[1] === 0x8b;
  let source: AsyncIterable<Buffer> = chunks();
  if (isGzip) {
    const raw = Readable.from(chunks());
    const gunzip = createGunzip();
    raw.on("error", (err) => gunzip.destroy(err));
    source = raw.pipe(gunzip);
  }

  const decoder = new StringDecoder("utf8");
  let carry = "";
  for await (const chunk of source) {
    const text = carry + decoder.write(chunk as Buffer);
    let start = 0;
    for (let nl = text.indexOf("\n", start); nl !== -1; nl = text.indexOf("\n", start)) {
      yield text.slice(start, nl);
      start = nl + 1;
    }
    carry = text.slice(start);
  }
  carry += decoder.end();
  if (carry.length > 0) yield carry;
}

/* ------------------------------------------------------------------ *
 * Daily price files (Storage)
 * ------------------------------------------------------------------ */

const SNAPSHOT_VERSION = 1;

interface SnapshotFile {
  v: number;
  date: string;
  sourceUpdatedAt: string;
  ids: string[];
  /** Three entries per id: usd, usd_foil, usd_etched (cents or null). */
  prices: (number | null)[];
}

export class SnapshotBuilder {
  private ids: string[] = [];
  private prices: (number | null)[] = [];
  add(id: string, prices: Prices): void {
    this.ids.push(id);
    this.prices.push(prices[0], prices[1], prices[2]);
  }
  get size(): number {
    return this.ids.length;
  }
  /** Gzipped JSON, about 3 MB for a full day. */
  encode(date: string, sourceUpdatedAt: string): Buffer {
    const file: SnapshotFile = { v: SNAPSHOT_VERSION, date, sourceUpdatedAt, ids: this.ids, prices: this.prices };
    return gzipSync(Buffer.from(JSON.stringify(file)));
  }
}

export function decodeSnapshot(data: Buffer): { date: string; prices: Map<string, Prices> } {
  const file = JSON.parse(gunzipSync(data).toString("utf8")) as SnapshotFile;
  if (file.v !== SNAPSHOT_VERSION || !Array.isArray(file.ids) || file.prices.length !== file.ids.length * 3) {
    throw new Error("Unrecognized price file.");
  }
  const prices = new Map<string, Prices>();
  for (let i = 0; i < file.ids.length; i++) {
    prices.set(file.ids[i], [file.prices[i * 3], file.prices[i * 3 + 1], file.prices[i * 3 + 2]]);
  }
  return { date: file.date, prices };
}

/** "daily/2026-12-01.json.gz" → "2026-12-01" (null for anything else). */
export function snapshotDateFromName(name: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})\.json\.gz$/.exec(name);
  return m ? m[1] : null;
}

export function snapshotName(date: string): string {
  return `${date}.json.gz`;
}

/** YYYY-MM-DD plus n days (n may be negative), in UTC. */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Which earlier day to compare `priceDate` with: the oldest saved day within
 * the lookback window, so a 7-day setting compares with 7 days ago once a
 * week of files exists (and with whatever is there before that). If a missed
 * day leaves nothing inside the window, the most recent earlier file is used
 * instead — every alert shows the dates it compares.
 */
export function chooseBaseline(savedDates: string[], priceDate: string, lookbackDays: number): string | null {
  const earliest = addDays(priceDate, -lookbackDays);
  const older = savedDates.filter((d) => d < priceDate).sort();
  const inWindow = older.filter((d) => d >= earliest);
  if (inWindow.length > 0) return inWindow[0];
  return older.length > 0 ? older[older.length - 1] : null;
}

/* ------------------------------------------------------------------ *
 * Deciding what to alert on
 * ------------------------------------------------------------------ */

export interface Rise {
  baselineCents: number;
  currentCents: number;
  changePct: number;
}

/**
 * A rise of at least `risePct` percent to a price of at least `minCents`, or
 * null. Integer math, so exactly 5% counts as 5%.
 */
export function riseBetween(
  baseline: number | null | undefined,
  current: number | null | undefined,
  risePct: number,
  minCents: number,
): Rise | null {
  if (baseline == null || current == null || baseline <= 0 || current <= 0) return null;
  if (current < minCents) return null;
  if (current * 100 < baseline * (100 + risePct)) return null;
  if (current <= baseline) return null;
  return {
    baselineCents: baseline,
    currentCents: current,
    changePct: Math.round(((current - baseline) / baseline) * 10000) / 100,
  };
}

/**
 * The Scryfall price an inventory finish is valued at, in order of preference
 * — the same rule as extractPriceForFinish (foil and special foils → usd_foil,
 * etched → usd_etched, each falling back to usd).
 */
export function priceKindsForFinish(finish: string): PriceKind[] {
  if (isFoilPricedFinish(finish)) return [USD_FOIL, USD];
  if (finish === "etched") return [USD_ETCHED, USD];
  return [USD];
}

/** Which market finish an inventory finish counts as, for "in stock" on market alerts. */
export function marketFinishOf(finish: string): MarketFinish {
  if (isFoilPricedFinish(finish)) return "foil";
  if (finish === "etched") return "etched";
  return "nonfoil";
}

export interface InventoryLine {
  scryfallId: string;
  finish: string;
  quantity: number;
  priceCents: number | null;
}

export interface InventoryGroup {
  finish: string;
  quantity: number;
  listedMinCents: number | null;
  listedMaxCents: number | null;
}

/** Inventory lines (one per condition) → per printing, per finish. */
export function groupInventory(lines: InventoryLine[]): Map<string, InventoryGroup[]> {
  const out = new Map<string, InventoryGroup[]>();
  for (const line of lines) {
    if (!line.scryfallId || line.quantity <= 0) continue;
    const groups = out.get(line.scryfallId) ?? [];
    let group = groups.find((g) => g.finish === line.finish);
    if (!group) {
      group = { finish: line.finish, quantity: 0, listedMinCents: null, listedMaxCents: null };
      groups.push(group);
      out.set(line.scryfallId, groups);
    }
    group.quantity += line.quantity;
    if (line.priceCents != null) {
      group.listedMinCents = group.listedMinCents == null ? line.priceCents : Math.min(group.listedMinCents, line.priceCents);
      group.listedMaxCents = group.listedMaxCents == null ? line.priceCents : Math.max(group.listedMaxCents, line.priceCents);
    }
  }
  return out;
}

function mergeStock(groups: InventoryGroup[]): InventoryGroup | null {
  if (groups.length === 0) return null;
  let min: number | null = null;
  let max: number | null = null;
  let quantity = 0;
  for (const g of groups) {
    quantity += g.quantity;
    if (g.listedMinCents != null) min = min == null ? g.listedMinCents : Math.min(min, g.listedMinCents);
    if (g.listedMaxCents != null) max = max == null ? g.listedMaxCents : Math.max(max, g.listedMaxCents);
  }
  return { finish: groups[0].finish, quantity, listedMinCents: min, listedMaxCents: max };
}

export interface AlertCandidate extends Rise {
  scope: PriceAlertScope;
  finish: string;
  printing: BulkPrinting;
  inStockQuantity: number;
  listedMinCents: number | null;
  listedMaxCents: number | null;
}

export function alertKey(scope: PriceAlertScope, scryfallId: string, finish: string): string {
  return `${scope}|${scryfallId}|${finish}`;
}

/**
 * Fed every printing of today's file, in one pass. Compares each with the
 * baseline day and keeps the rises that pass the settings: inventory ones
 * (per listing finish) and market ones (per Scryfall price).
 */
export class AlertCollector {
  readonly inventory: AlertCandidate[] = [];
  readonly market: AlertCandidate[] = [];

  constructor(
    private readonly settings: PriceWatchSettings,
    private readonly baseline: Map<string, Prices> | null,
    private readonly stock: Map<string, InventoryGroup[]>,
  ) {}

  add(printing: BulkPrinting): void {
    const before = this.baseline?.get(printing.id);
    if (!before) return;
    const groups = this.stock.get(printing.id) ?? [];

    if (this.settings.inventoryEnabled) {
      for (const group of groups) {
        // The price this finish is valued at today — and the SAME price kind
        // on the baseline day, never foil one day and nonfoil the next.
        const kind = priceKindsForFinish(group.finish).find((k) => printing.prices[k] != null);
        if (kind == null) continue;
        const rise = riseBetween(
          before[kind],
          printing.prices[kind],
          this.settings.inventoryRisePct,
          this.settings.inventoryMinPriceCents,
        );
        if (!rise) continue;
        this.inventory.push({
          ...rise,
          scope: "inventory",
          finish: group.finish,
          printing,
          inStockQuantity: group.quantity,
          listedMinCents: group.listedMinCents,
          listedMaxCents: group.listedMaxCents,
        });
      }
    }

    if (this.settings.marketEnabled) {
      for (const kind of PRICE_KINDS) {
        const rise = riseBetween(
          before[kind],
          printing.prices[kind],
          this.settings.marketRisePct,
          this.settings.marketMinPriceCents,
        );
        if (!rise) continue;
        const finish = MARKET_FINISH[kind];
        const stock = mergeStock(groups.filter((g) => marketFinishOf(g.finish) === finish));
        this.market.push({
          ...rise,
          scope: "market",
          finish,
          printing,
          inStockQuantity: stock?.quantity ?? 0,
          listedMinCents: stock?.listedMinCents ?? null,
          listedMaxCents: stock?.listedMaxCents ?? null,
        });
      }
    }
  }
}

/** Biggest rise first; ties go to the pricier card. */
export function byBiggestRise(a: AlertCandidate, b: AlertCandidate): number {
  return b.changePct - a.changePct || b.currentCents - a.currentCents || a.printing.name.localeCompare(b.printing.name);
}

/**
 * Drops rises staff were already told about inside the current comparison
 * window: a card alerted at $10 two days ago (inside a 7-day window) alerts
 * again only once it's another N% above $10. `priorPeak` maps alertKey() →
 * the highest price already alerted on since the baseline day.
 */
export function dropRepeats(
  candidates: AlertCandidate[],
  priorPeak: Map<string, number>,
  risePctFor: (scope: PriceAlertScope) => number,
): AlertCandidate[] {
  return candidates.filter((c) => {
    const peak = priorPeak.get(alertKey(c.scope, c.printing.id, c.finish));
    if (peak == null) return true;
    return c.currentCents * 100 >= peak * (100 + risePctFor(c.scope));
  });
}
