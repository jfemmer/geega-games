import { describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import {
  AlertCollector,
  SnapshotBuilder,
  addDays,
  bulkFileLines,
  chooseBaseline,
  decodeSnapshot,
  dropRepeats,
  groupInventory,
  marketFinishOf,
  parseBulkLine,
  priceKindsForFinish,
  riseBetween,
  snapshotDateFromName,
  USD,
  USD_ETCHED,
  USD_FOIL,
  type BulkPrinting,
  type Prices,
} from "../api/_lib/priceWatchCompare";
import { DEFAULT_PRICE_WATCH_SETTINGS, type PriceWatchSettings } from "../src/admin/utils/priceWatch";

// The pure half of the daily price check (api/_lib/priceWatchCompare.ts):
// reading Scryfall's bulk lines, the saved daily price files, and deciding
// which rises are worth an alert.

function card(overrides: Record<string, unknown> = {}) {
  return {
    object: "card",
    id: "11111111-1111-4111-8111-111111111111",
    name: "Sol Ring",
    set: "cmr",
    set_name: "Commander Legends",
    collector_number: "472",
    rarity: "uncommon",
    layout: "normal",
    digital: false,
    games: ["paper", "mtgo"],
    image_uris: { small: "https://cards.scryfall.io/small/front/sol.jpg", normal: "https://cards.scryfall.io/normal/sol.jpg" },
    prices: { usd: "1.50", usd_foil: "4.00", usd_etched: null },
    ...overrides,
  };
}

function printing(id: string, prices: Prices, name = "Card"): BulkPrinting {
  return { id, name, setCode: "CMR", setName: "Commander Legends", collectorNumber: "1", rarity: "rare", imageUrl: null, prices };
}

const settings = (patch: Partial<PriceWatchSettings> = {}): PriceWatchSettings => ({ ...DEFAULT_PRICE_WATCH_SETTINGS, ...patch });

describe("parseBulkLine", () => {
  it("keeps what an alert needs from a paper card", () => {
    expect(parseBulkLine(JSON.stringify(card()))).toEqual({
      id: "11111111-1111-4111-8111-111111111111",
      name: "Sol Ring",
      setCode: "CMR",
      setName: "Commander Legends",
      collectorNumber: "472",
      rarity: "uncommon",
      imageUrl: "https://cards.scryfall.io/small/front/sol.jpg",
      prices: [150, 400, null],
    });
  });

  it("reads JSON-array lines too (trailing commas, brackets)", () => {
    expect(parseBulkLine(`${JSON.stringify(card())},`)?.id).toBe("11111111-1111-4111-8111-111111111111");
    expect(parseBulkLine("[")).toBeNull();
    expect(parseBulkLine("]")).toBeNull();
    expect(parseBulkLine("")).toBeNull();
    expect(parseBulkLine("{not json")).toBeNull();
  });

  it("uses the front face's image for double-faced cards", () => {
    const dfc = card({ image_uris: undefined, card_faces: [{ image_uris: { small: "https://cards.scryfall.io/small/front/a.jpg" } }, {}] });
    expect(parseBulkLine(JSON.stringify(dfc))?.imageUrl).toBe("https://cards.scryfall.io/small/front/a.jpg");
  });

  it("skips digital-only printings, art series cards, and cards with no USD price", () => {
    expect(parseBulkLine(JSON.stringify(card({ digital: true })))).toBeNull();
    expect(parseBulkLine(JSON.stringify(card({ games: ["arena"] })))).toBeNull();
    expect(parseBulkLine(JSON.stringify(card({ layout: "art_series" })))).toBeNull();
    expect(parseBulkLine(JSON.stringify(card({ prices: { usd: null, usd_foil: null, usd_etched: null } })))).toBeNull();
    expect(parseBulkLine(JSON.stringify(card({ prices: { usd: "0.00" } })))).toBeNull();
    expect(parseBulkLine(JSON.stringify({ object: "error", details: "x" }))).toBeNull();
  });
});

describe("bulkFileLines", () => {
  const stream = (bytes: Buffer, chunk = 7) =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += chunk) controller.enqueue(new Uint8Array(bytes.subarray(i, i + chunk)));
        controller.close();
      },
    });
  const text = `${JSON.stringify(card())}\n${JSON.stringify(card({ id: "b", name: "Mox Opal — ½" }))}\n`;

  it("gunzips Scryfall's gzip file and splits it into lines (even across tiny chunks)", async () => {
    const lines: string[] = [];
    for await (const line of bulkFileLines(stream(gzipSync(Buffer.from(text))))) lines.push(line);
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[1]).name).toBe("Mox Opal — ½");
  });

  it("reads an already-decompressed file as-is", async () => {
    const lines: string[] = [];
    for await (const line of bulkFileLines(stream(Buffer.from(text.trimEnd()), 5))) lines.push(line);
    expect(lines.map((l) => JSON.parse(l).id)).toEqual(["11111111-1111-4111-8111-111111111111", "b"]);
  });

  it("fails on a corrupt gzip file instead of quietly reading nothing", async () => {
    const bad = Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), Buffer.from("garbage garbage garbage")]);
    await expect(async () => {
      for await (const line of bulkFileLines(stream(bad))) void line;
    }).rejects.toThrow();
  });
});

describe("daily price files", () => {
  it("round-trips through the compact gzipped format", () => {
    const b = new SnapshotBuilder();
    b.add("a", [100, null, 300]);
    b.add("b", [null, 250, null]);
    const file = b.encode("2026-12-01", "2026-12-01T09:05:00.000Z");
    const back = decodeSnapshot(file);
    expect(back.date).toBe("2026-12-01");
    expect(back.prices.get("a")).toEqual([100, null, 300]);
    expect(back.prices.get("b")).toEqual([null, 250, null]);
    expect(b.size).toBe(2);
  });

  it("refuses a file it doesn't recognize", () => {
    expect(() => decodeSnapshot(gzipSync(Buffer.from(JSON.stringify({ v: 99, ids: [], prices: [] }))))).toThrow();
  });

  it("names files by price day", () => {
    expect(snapshotDateFromName("2026-12-01.json.gz")).toBe("2026-12-01");
    expect(snapshotDateFromName("notes.txt")).toBeNull();
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("chooseBaseline", () => {
  const saved = ["2026-11-20", "2026-11-24", "2026-11-25", "2026-11-30", "2026-12-01"];

  it("compares with the oldest saved day inside the window", () => {
    expect(chooseBaseline(saved, "2026-12-01", 7)).toBe("2026-11-24");
    expect(chooseBaseline(saved, "2026-12-01", 1)).toBe("2026-11-30");
  });

  it("uses whatever is saved before a full window exists", () => {
    expect(chooseBaseline(["2026-11-30"], "2026-12-01", 7)).toBe("2026-11-30");
  });

  it("falls back to the newest earlier day when a missed check leaves the window empty", () => {
    expect(chooseBaseline(["2026-11-20", "2026-11-28"], "2026-12-01", 1)).toBe("2026-11-28");
  });

  it("never compares a day with itself, and has nothing on the first check", () => {
    expect(chooseBaseline(["2026-12-01"], "2026-12-01", 7)).toBeNull();
    expect(chooseBaseline([], "2026-12-01", 7)).toBeNull();
  });
});

describe("riseBetween", () => {
  it("counts exactly the threshold as a rise", () => {
    expect(riseBetween(1000, 1050, 5, 0)).toEqual({ baselineCents: 1000, currentCents: 1050, changePct: 5 });
    expect(riseBetween(1000, 1049, 5, 0)).toBeNull();
  });

  it("needs the card to be worth the minimum now", () => {
    expect(riseBetween(40, 60, 10, 100)).toBeNull();
    expect(riseBetween(80, 100, 10, 100)).toMatchObject({ changePct: 25 });
  });

  it("ignores missing prices and drops", () => {
    expect(riseBetween(null, 500, 5, 0)).toBeNull();
    expect(riseBetween(500, null, 5, 0)).toBeNull();
    expect(riseBetween(500, 400, 5, 0)).toBeNull();
  });

  it("rounds the percent to two places", () => {
    expect(riseBetween(300, 400, 5, 0)?.changePct).toBe(33.33);
  });
});

describe("finishes", () => {
  it("values a finish the way inventory pricing does", () => {
    expect(priceKindsForFinish("nonfoil")).toEqual([USD]);
    expect(priceKindsForFinish("foil")).toEqual([USD_FOIL, USD]);
    expect(priceKindsForFinish("surge")).toEqual([USD_FOIL, USD]);
    expect(priceKindsForFinish("etched")).toEqual([USD_ETCHED, USD]);
    expect(marketFinishOf("surge")).toBe("foil");
    expect(marketFinishOf("etched")).toBe("etched");
    expect(marketFinishOf("nonfoil")).toBe("nonfoil");
  });

  it("groups inventory lines by printing and finish", () => {
    const groups = groupInventory([
      { scryfallId: "a", finish: "nonfoil", quantity: 2, priceCents: 500 },
      { scryfallId: "a", finish: "nonfoil", quantity: 1, priceCents: 350 },
      { scryfallId: "a", finish: "foil", quantity: 1, priceCents: null },
      { scryfallId: "b", finish: "nonfoil", quantity: 0, priceCents: 100 },
    ]);
    expect(groups.get("a")).toEqual([
      { finish: "nonfoil", quantity: 3, listedMinCents: 350, listedMaxCents: 500 },
      { finish: "foil", quantity: 1, listedMinCents: null, listedMaxCents: null },
    ]);
    expect(groups.has("b")).toBe(false);
  });
});

describe("AlertCollector", () => {
  const baseline = new Map<string, Prices>([
    ["ragavan", [5000, 9000, null]],
    ["bolt", [100, 300, null]],
    ["cheap", [20, null, null]],
    ["foilonly", [null, 1000, null]],
  ]);
  const stock = groupInventory([
    { scryfallId: "ragavan", finish: "nonfoil", quantity: 2, priceCents: 5200 },
    { scryfallId: "bolt", finish: "surge", quantity: 1, priceCents: 320 },
    { scryfallId: "foilonly", finish: "foil", quantity: 1, priceCents: 1000 },
  ]);

  it("finds inventory rises (per listing finish) and market rises (per Scryfall price)", () => {
    const c = new AlertCollector(settings(), baseline, stock);
    c.add(printing("ragavan", [5300, 9100, null], "Ragavan")); // nonfoil +6% (inventory yes, market no); foil +1%
    c.add(printing("bolt", [130, 340, null], "Lightning Bolt")); // usd +30% (market), foil +13.3% (surge listing + market)
    c.add(printing("cheap", [40, null, null], "Cheap")); // +100% but worth under $1
    c.add(printing("new", [999, null, null], "Brand New")); // not in the baseline

    expect(c.inventory.map((a) => [a.printing.id, a.finish, a.changePct, a.inStockQuantity])).toEqual([
      ["ragavan", "nonfoil", 6, 2],
      ["bolt", "surge", 13.33, 1],
    ]);
    expect(c.market.map((a) => [a.printing.id, a.finish, a.changePct, a.inStockQuantity])).toEqual([
      ["bolt", "nonfoil", 30, 0],
      ["bolt", "foil", 13.33, 1],
    ]);
    // A market alert knows what we charge for the copies we have.
    expect(c.market[1]).toMatchObject({ listedMinCents: 320, listedMaxCents: 320 });
  });

  it("never compares a foil price one day with a nonfoil price the next", () => {
    const c = new AlertCollector(settings(), baseline, stock);
    // Foil price vanished today: the foil listing falls back to usd (2000), but
    // the baseline has no usd price, so there is nothing to compare.
    c.add(printing("foilonly", [2000, null, null]));
    expect(c.inventory).toEqual([]);
  });

  it("respects each list being switched off, and does nothing without a baseline", () => {
    const off = new AlertCollector(settings({ inventoryEnabled: false, marketEnabled: false }), baseline, stock);
    off.add(printing("bolt", [500, 900, null]));
    expect(off.inventory).toEqual([]);
    expect(off.market).toEqual([]);

    const first = new AlertCollector(settings(), null, stock);
    first.add(printing("bolt", [500, 900, null]));
    expect(first.inventory).toEqual([]);
    expect(first.market).toEqual([]);
  });
});

describe("dropRepeats", () => {
  it("only re-alerts a card that climbed another N% past its last alert", () => {
    const c = new AlertCollector(settings(), new Map([["a", [1000, null, null]], ["b", [1000, null, null]]]), new Map());
    c.add(printing("a", [1200, null, null]));
    c.add(printing("b", [1200, null, null]));
    const peaks = new Map([
      ["market|a|nonfoil", 1150], // alerted at $11.50 — $12.00 is only +4.3% more
      ["market|b|nonfoil", 1050], // alerted at $10.50 — $12.00 is +14% more
    ]);
    const kept = dropRepeats(c.market, peaks, () => 10);
    expect(kept.map((k) => k.printing.id)).toEqual(["b"]);
  });
});
