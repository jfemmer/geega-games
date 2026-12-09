import type { MiFinish, MiSourcing } from "../../src/admin/utils/marketIntel.js";

// Purchase prices for Inventory Opportunities, from public feeds only:
//
//   Card Kingdom — its own public daily price list
//     (api.cardkingdom.com/api/v2/pricelist): retail price and the number of
//     copies Card Kingdom has in stock, by condition, keyed by Scryfall id,
//     with a link to the product. The only "verified quantity" source.
//
//   TCGplayer Low — via TCGCSV (tcgcsv.com), a free community mirror of
//     TCGplayer's price API, updated daily around 20:00 UTC. Not an official
//     TCGplayer feed, so it's off until the owner turns it on in Settings.
//
// TCGplayer Market itself comes from Scryfall's daily file (usd, usd_foil,
// usd_etched), like the rest of the system. Nothing here buys anything.

export const CK_PRICELIST_URL = "https://api.cardkingdom.com/api/v2/pricelist";
export const CK_BASE_URL = "https://www.cardkingdom.com/";
export const SCRYFALL_SETS_URL = "https://api.scryfall.com/sets";
export const TCGCSV_BASE = "https://tcgcsv.com/tcgplayer/1";
const USER_AGENT = "GeegaGames/1.0 (+https://geega-games.com)";

/**
 * The raw JSON text of each object in the array under `key` of a streamed
 * top-level JSON object ({"meta": {...}, "data": [{...}, ...]}), without
 * holding the whole (~70 MB) document in memory.
 */
export async function* streamArrayItems(chunks: AsyncIterable<string>, key: string): AsyncGenerator<string> {
  let depth = 0;
  let inStr = false;
  let esc = false;
  let capturingStr = false;
  let strBuf = "";
  let lastStr: string | null = null;
  let pending: string | null = null;
  let inArray = false;
  let capturing = false;
  let item = "";
  for await (const chunk of chunks) {
    let itemStart = capturing ? 0 : -1;
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === '"') {
          inStr = false;
          if (capturingStr) {
            lastStr = strBuf;
            capturingStr = false;
          }
          continue;
        }
        if (capturingStr) strBuf += ch;
        continue;
      }
      switch (ch) {
        case '"':
          inStr = true;
          if (depth === 1 && !inArray) {
            capturingStr = true;
            strBuf = "";
          }
          break;
        case ":":
          if (depth === 1 && !inArray) pending = lastStr;
          break;
        case ",":
          if (depth === 1) pending = null;
          break;
        case "{":
        case "[":
          if (inArray && depth === 2 && ch === "{") {
            capturing = true;
            itemStart = i;
          }
          if (depth === 1 && ch === "[" && pending === key && !inArray) inArray = true;
          depth++;
          break;
        case "}":
        case "]":
          depth--;
          if (inArray && capturing && depth === 2) {
            item += chunk.slice(itemStart, i + 1);
            yield item;
            item = "";
            capturing = false;
            itemStart = -1;
          } else if (inArray && depth === 1) {
            return;
          }
          break;
      }
    }
    if (capturing) item += chunk.slice(itemStart);
  }
}

async function* textChunks(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    yield decoder.decode(value, { stream: true });
  }
  const rest = decoder.decode();
  if (rest) yield rest;
}

/* ------------------------------------------------------------------ *
 * Card Kingdom
 * ------------------------------------------------------------------ */

interface CkRow {
  scryfall_id?: string;
  url?: string;
  variation?: string;
  is_foil?: string | boolean;
  price_retail?: string | number;
  qty_retail?: number;
  condition_values?: Record<string, string | number | null | undefined>;
}

export type CkQuote = NonNullable<MiSourcing["ck"]>;

const toCents = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number.parseFloat(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
};
const toQty = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

const CK_CONDITIONS = [
  ["nm", "NM"],
  ["ex", "EX"],
  ["vg", "VG"],
  ["g", "G"],
] as const;

/** One price list row → a quote (or null when it isn't a usable single). */
export function ckQuoteFromRow(row: CkRow): { scryfallId: string; foil: boolean; variation: string; quote: CkQuote } | null {
  const id = typeof row.scryfall_id === "string" ? row.scryfall_id.toLowerCase() : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) || typeof row.url !== "string") return null;
  const cv = row.condition_values ?? {};
  const nmCents = toCents(cv.nm_price) ?? toCents(row.price_retail);
  const nmQty = cv.nm_qty != null ? toQty(cv.nm_qty) : toQty(row.qty_retail);
  let cheapest: CkQuote["cheapest"] = null;
  for (const [k, label] of CK_CONDITIONS) {
    const cents = toCents(cv[`${k}_price`]);
    const qty = toQty(cv[`${k}_qty`]);
    if (cents != null && qty > 0 && (!cheapest || cents < cheapest.cents)) cheapest = { condition: label, cents, qty };
  }
  if (!cheapest && nmCents != null && nmQty > 0) cheapest = { condition: "NM", cents: nmCents, qty: nmQty };
  const url = row.url.startsWith("http") ? row.url : `${CK_BASE_URL}${row.url.replace(/^\/+/, "")}`;
  if (!url.startsWith(CK_BASE_URL)) return null;
  return {
    scryfallId: id,
    foil: row.is_foil === true || row.is_foil === "true",
    variation: typeof row.variation === "string" ? row.variation : "",
    quote: { url, nmCents, nmQty, cheapest },
  };
}

/**
 * Card Kingdom quotes for the wanted printings: "<scryfallId>|nonfoil|foil" →
 * quote. Where one Scryfall id has several rows (a plain printing and a
 * variant sharing it), the plain one wins.
 */
export async function fetchCardKingdom(
  wanted: Set<string>,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<Map<string, CkQuote>> {
  const res = await fetchImpl(CK_PRICELIST_URL, { headers: { Accept: "application/json", "User-Agent": USER_AGENT }, signal });
  if (!res.ok || !res.body) throw new Error(`Card Kingdom's price list didn't load (${res.status}).`);
  const out = new Map<string, { variation: string; quote: CkQuote }>();
  const idPattern = /"scryfall_id"\s*:\s*"([0-9a-fA-F-]{36})"/;
  for await (const text of streamArrayItems(textChunks(res.body), "data")) {
    const m = idPattern.exec(text);
    if (!m || !wanted.has(m[1].toLowerCase())) continue;
    let row: CkRow;
    try {
      row = JSON.parse(text) as CkRow;
    } catch {
      continue;
    }
    const q = ckQuoteFromRow(row);
    if (!q) continue;
    const key = `${q.scryfallId}|${q.foil ? "foil" : "nonfoil"}`;
    const prev = out.get(key);
    const better =
      !prev ||
      (prev.variation !== "" && q.variation === "") ||
      (prev.variation === q.variation && (q.quote.nmCents ?? Infinity) < (prev.quote.nmCents ?? Infinity));
    if (better) out.set(key, { variation: q.variation, quote: q.quote });
  }
  return new Map([...out].map(([k, v]) => [k, v.quote]));
}

/* ------------------------------------------------------------------ *
 * TCGplayer Low (TCGCSV)
 * ------------------------------------------------------------------ */

export interface TcgNeed {
  key: string;
  finish: MiFinish;
  setCode: string;
  tcgplayerId: number | null;
  tcgplayerEtchedId: number | null;
}

/** Scryfall set code (upper case) → TCGplayer group id. */
export async function fetchTcgGroups(fetchImpl: typeof fetch, signal?: AbortSignal): Promise<Map<string, number>> {
  const res = await fetchImpl(SCRYFALL_SETS_URL, { headers: { Accept: "application/json", "User-Agent": USER_AGENT }, signal });
  if (!res.ok) throw new Error(`Scryfall's set list didn't load (${res.status}).`);
  const body = (await res.json()) as { data?: { code?: string; tcgplayer_id?: number }[] };
  const out = new Map<string, number>();
  for (const s of body.data ?? []) {
    if (s.code && typeof s.tcgplayer_id === "number" && s.tcgplayer_id > 0) out.set(s.code.toUpperCase(), s.tcgplayer_id);
  }
  return out;
}

interface TcgPrice {
  productId?: number;
  lowPrice?: number | null;
  marketPrice?: number | null;
  subTypeName?: string;
}

/** Which product and sub-type a finish is sold as on TCGplayer. */
export function tcgProductFor(n: TcgNeed): { productId: number; subTypes: string[] } | null {
  if (n.finish === "etched") {
    if (n.tcgplayerEtchedId) return { productId: n.tcgplayerEtchedId, subTypes: ["Foil", "Normal"] };
    return n.tcgplayerId ? { productId: n.tcgplayerId, subTypes: ["Foil"] } : null;
  }
  if (!n.tcgplayerId) return null;
  return { productId: n.tcgplayerId, subTypes: [n.finish === "foil" ? "Foil" : "Normal"] };
}

/** TCGplayer Low (cents) per need key, fetching each set's prices once, a few at a time. */
export async function fetchTcgLows(
  needs: TcgNeed[],
  fetchImpl: typeof fetch,
  opts: { signal?: AbortSignal; concurrency?: number } = {},
): Promise<{ lows: Map<string, number>; groupsFailed: number; groupsTried: number }> {
  const groups = await fetchTcgGroups(fetchImpl, opts.signal);
  const byGroup = new Map<number, TcgNeed[]>();
  for (const n of needs) {
    const g = groups.get(n.setCode.toUpperCase());
    if (!g || !tcgProductFor(n)) continue;
    const list = byGroup.get(g) ?? [];
    list.push(n);
    byGroup.set(g, list);
  }
  const lows = new Map<string, number>();
  let groupsFailed = 0;
  const queue = [...byGroup.keys()];
  async function worker() {
    for (let g = queue.shift(); g != null; g = queue.shift()) {
      try {
        const res = await fetchImpl(`${TCGCSV_BASE}/${g}/prices`, { headers: { Accept: "application/json", "User-Agent": USER_AGENT }, signal: opts.signal });
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { results?: TcgPrice[] };
        const index = new Map<string, number>();
        for (const r of body.results ?? []) {
          const low = toCents(r.lowPrice);
          if (r.productId && r.subTypeName && low != null) index.set(`${r.productId}|${r.subTypeName}`, low);
        }
        for (const n of byGroup.get(g) ?? []) {
          const prod = tcgProductFor(n)!;
          for (const sub of prod.subTypes) {
            const low = index.get(`${prod.productId}|${sub}`);
            if (low != null) {
              lows.set(n.key, low);
              break;
            }
          }
        }
      } catch {
        groupsFailed++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 6, Math.max(1, queue.length)) }, worker));
  return { lows, groupsFailed, groupsTried: byGroup.size };
}
