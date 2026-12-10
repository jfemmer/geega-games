import { gunzipSync, gzipSync } from "node:zlib";
import type { Prices } from "./priceWatchCompare.js";

// Market Intelligence's rolling price history: the last HISTORY_DAYS days of
// Scryfall's three USD prices (usd, usd_foil, usd_etched) for every paper
// printing, kept as ONE gzipped binary file in the private price-snapshots
// bucket (market-intel/history-v1.bin.gz, a few MB). The daily job reads it,
// adds today, and writes it back — one download a day instead of 30, and
// nothing in Postgres.
//
// File layout (then gzipped):
//   "MIH1" | u32 header length | header JSON {v, dates, n}
//   | n × 16-byte printing ids
//   | Int32 prices: for each printing, for each of the 3 kinds, one value per
//     date (cents, 0 = no price), delta-encoded along the dates so the long
//     runs of unchanged prices compress to almost nothing.
// Pure apart from zlib: no network or database here.

export const HISTORY_DAYS = 35;
const MAGIC = "MIH1";
const VERSION = 1;
export const KINDS = 3;

export interface PriceHistory {
  /** Ascending YYYY-MM-DD, at most HISTORY_DAYS. */
  dates: string[];
  ids: string[];
  index: Map<string, number>;
  /** [(row * KINDS + kind) * dates.length + day] = cents, 0 = no price. */
  data: Int32Array;
}

export interface HistoryDay {
  date: string;
  prices: Map<string, Prices>;
}

const HEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function writeUuid(id: string, out: Buffer, offset: number): void {
  const hex = id.toLowerCase().replace(/-/g, "");
  out.write(hex, offset, 16, "hex");
}

function readUuid(buf: Buffer, offset: number): string {
  const h = buf.toString("hex", offset, offset + 16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function emptyHistory(): PriceHistory {
  return { dates: [], ids: [], index: new Map(), data: new Int32Array(0) };
}

/** Cents for one printing/kind on dates[day], or null. */
export function historyPrice(h: PriceHistory, row: number, kind: number, day: number): number | null {
  const v = h.data[(row * KINDS + kind) * h.dates.length + day];
  return v > 0 ? v : null;
}

export function encodeHistory(h: PriceHistory): Buffer {
  const n = h.ids.length;
  const d = h.dates.length;
  const header = Buffer.from(JSON.stringify({ v: VERSION, dates: h.dates, n }), "utf8");
  const idBytes = Buffer.alloc(n * 16);
  h.ids.forEach((id, i) => writeUuid(id, idBytes, i * 16));
  const deltas = new Int32Array(n * KINDS * d);
  for (let s = 0; s < n * KINDS; s++) {
    let prev = 0;
    for (let day = 0; day < d; day++) {
      const v = h.data[s * d + day];
      deltas[s * d + day] = v - prev;
      prev = v;
    }
  }
  const head = Buffer.alloc(8);
  head.write(MAGIC, 0, 4, "ascii");
  head.writeUInt32LE(header.length, 4);
  const body = Buffer.concat([head, header, idBytes, Buffer.from(deltas.buffer, deltas.byteOffset, deltas.byteLength)]);
  return gzipSync(body, { level: 6 });
}

export function decodeHistory(gz: Buffer): PriceHistory {
  const buf = gunzipSync(gz);
  if (buf.length < 8 || buf.toString("ascii", 0, 4) !== MAGIC) throw new Error("Not a price history file.");
  const headerLen = buf.readUInt32LE(4);
  const header = JSON.parse(buf.toString("utf8", 8, 8 + headerLen)) as { v: number; dates: string[]; n: number };
  if (header.v !== VERSION || !Array.isArray(header.dates) || !Number.isInteger(header.n)) {
    throw new Error("Unrecognized price history file.");
  }
  const n = header.n;
  const d = header.dates.length;
  let offset = 8 + headerLen;
  const ids: string[] = new Array(n);
  const index = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    ids[i] = readUuid(buf, offset);
    index.set(ids[i], i);
    offset += 16;
  }
  const expected = n * KINDS * d * 4;
  if (buf.length - offset !== expected) throw new Error("Price history file is cut short.");
  // Copy into an aligned array before reading Int32s.
  const raw = new Int32Array(new Uint8Array(buf.subarray(offset)).buffer);
  const data = new Int32Array(n * KINDS * d);
  for (let s = 0; s < n * KINDS; s++) {
    let acc = 0;
    for (let day = 0; day < d; day++) {
      acc += raw[s * d + day];
      data[s * d + day] = acc;
    }
  }
  return { dates: header.dates, ids, index, data };
}

/**
 * The history with `days` merged in (a day already there is replaced), keeping
 * the newest `keep` dates. Printings are those in the NEWEST of `days` (today's
 * file): a printing gone from Scryfall drops out, a new one starts with empty
 * earlier days.
 */
export function mergeHistory(base: PriceHistory | null, days: HistoryDay[], keep = HISTORY_DAYS): PriceHistory {
  if (days.length === 0) return base ?? emptyHistory();
  const added = new Map(days.map((d) => [d.date, d.prices]));
  const dates = [...new Set([...(base?.dates ?? []), ...added.keys()])].sort().slice(-keep);
  const newest = days.reduce((a, b) => (b.date > a.date ? b : a));
  const ids = [...newest.prices.keys()].filter((id) => HEX.test(id));
  const index = new Map(ids.map((id, i) => [id, i]));
  const d = dates.length;
  const data = new Int32Array(ids.length * KINDS * d);
  const baseDay = new Map((base?.dates ?? []).map((date, i) => [date, i]));
  const baseD = base?.dates.length ?? 0;
  // Each printing's row in the old file (-1: new printing), looked up once.
  const baseRows = new Int32Array(ids.length).fill(-1);
  if (base) ids.forEach((id, row) => (baseRows[row] = base.index.get(id) ?? -1));

  for (let day = 0; day < d; day++) {
    const date = dates[day];
    const fresh = added.get(date);
    const fromBase = fresh ? undefined : baseDay.get(date);
    for (let row = 0; row < ids.length; row++) {
      if (fresh) {
        const p = fresh.get(ids[row]);
        if (!p) continue;
        for (let k = 0; k < KINDS; k++) {
          const v = p[k];
          if (v != null && v > 0) data[(row * KINDS + k) * d + day] = v;
        }
      } else if (fromBase != null && base) {
        const baseRow = baseRows[row];
        if (baseRow < 0) continue;
        for (let k = 0; k < KINDS; k++) {
          data[(row * KINDS + k) * d + day] = base.data[(baseRow * KINDS + k) * baseD + fromBase];
        }
      }
    }
  }
  return { dates, ids, index, data };
}

/** The same history keeping only its newest `keep` days. */
export function trimHistory(h: PriceHistory, keep: number): PriceHistory {
  if (h.dates.length <= keep) return h;
  const d = h.dates.length;
  const drop = d - keep;
  const data = new Int32Array(h.ids.length * KINDS * keep);
  for (let s = 0; s < h.ids.length * KINDS; s++) data.set(h.data.subarray(s * d + drop, s * d + d), s * keep);
  return { dates: h.dates.slice(drop), ids: h.ids, index: h.index, data };
}

/**
 * Dates to fetch from the daily price files to fill this history in: every
 * date after its newest (or within `keep` days when it's empty) and before
 * `today`, that a file exists for.
 */
export function missingDates(h: PriceHistory | null, savedDates: string[], today: string, keep = HISTORY_DAYS): string[] {
  const have = new Set(h?.dates ?? []);
  const earliest = new Date(`${today}T00:00:00Z`);
  earliest.setUTCDate(earliest.getUTCDate() - (keep - 1));
  const floor = earliest.toISOString().slice(0, 10);
  const newest = h && h.dates.length > 0 ? h.dates[h.dates.length - 1] : null;
  return savedDates
    .filter((d) => d < today && d >= floor && !have.has(d) && (newest == null || d > newest))
    .sort();
}
