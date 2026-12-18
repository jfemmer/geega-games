import { describe, expect, it } from "vitest";
import { decodeHistory, encodeHistory, mergeHistory, missingDates, historyPrice } from "../api/_lib/marketIntelHistory";
import {
  analyzeMarket,
  cooldownKey,
  dayLookup,
  emergingTrends,
  modelParamsFrom,
  parseMarketLine,
  priceBand,
  scoreFeatures,
  selectControls,
  selectModel,
  selectMomentum,
  seriesFeatures,
  stageOf,
  type PrintingMeta,
} from "../api/_lib/marketIntelModel";
import { ckQuoteFromRow, fetchCardKingdom, fetchTcgLows, streamArrayItems, tcgProductFor } from "../api/_lib/marketIntelSources";
import { buildInventory, groupOwned, lowestVerified, type InventoryLine } from "../api/_lib/marketIntelViews";
import {
  DEFAULT_MI_SETTINGS,
  addDaysIso,
  changeSincePct,
  compareRates,
  estimatedProfitCents,
  formatChangePct,
  isMiResultSort,
  maxBuyCents,
  miSubsectionOf,
  netSaleCents,
  suggestAction,
  targetProgress,
  validateMiSettings,
  windowDay,
  type MiPrediction,
} from "../src/admin/utils/marketIntel";
import type { Prices } from "../api/_lib/priceWatchCompare";

// The Market Intelligence engine's pure parts: the history file, features
// and scores, the three strategies' picks, trends, purchase-price feeds,
// money math, suggested actions and the inventory cross-reference.

const id = (n: number) => `bbbbbbbb-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const DAY0 = "2026-12-01";
const day = (i: number) => addDaysIso(DAY0, i);

/** Days 0..n-1 of prices: series(i) → [usd, usd_foil, usd_etched] for each printing. */
function daysOf(n: number, series: Record<string, (i: number) => Prices>) {
  return Array.from({ length: n }, (_, i) => ({
    date: day(i),
    prices: new Map(Object.entries(series).map(([k, f]) => [k, f(i)] as [string, Prices])),
  }));
}

function meta(n: number, extra: Partial<PrintingMeta> = {}): PrintingMeta {
  return {
    id: id(n),
    oracleId: `cccccccc-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
    name: `Card ${n}`,
    setCode: "MH2",
    setName: "Modern Horizons 2",
    collectorNumber: String(n),
    rarity: "rare",
    tcgplayerId: 1000 + n,
    tcgplayerEtchedId: null,
    predictable: true,
    ...extra,
  };
}

describe("price history file", () => {
  it("round-trips, keeps the newest days, replaces a re-run day and follows today's printings", () => {
    const days = daysOf(5, {
      [id(1)]: (i) => [100 + i * 10, i % 2 ? 300 : null, null],
      [id(2)]: () => [500, null, null],
    });
    const h1 = mergeHistory(null, days, 4);
    expect(h1.dates).toEqual([day(1), day(2), day(3), day(4)]);
    const back = decodeHistory(encodeHistory(h1));
    expect(back.dates).toEqual(h1.dates);
    expect([...back.data]).toEqual([...h1.data]);
    expect(historyPrice(back, back.index.get(id(1))!, 0, 3)).toBe(140);
    expect(historyPrice(back, back.index.get(id(1))!, 1, 0)).toBe(300);
    expect(historyPrice(back, back.index.get(id(1))!, 1, 1)).toBeNull();

    // Day 4 re-run with a new price, id(2) gone, id(3) new.
    const h2 = mergeHistory(back, [{ date: day(4), prices: new Map([[id(1), [999, null, null] as Prices], [id(3), [50, null, null] as Prices]]) }], 4);
    expect(h2.ids).toEqual([id(1), id(3)]);
    expect(historyPrice(h2, 0, 0, 3)).toBe(999);
    expect(historyPrice(h2, 0, 0, 2)).toBe(130);
    expect(historyPrice(h2, 1, 0, 2)).toBeNull();
    expect(() => decodeHistory(Buffer.from("nope"))).toThrow();
  });

  it("lists the daily files to fill in: after the newest day, inside the window, before today", () => {
    expect(missingDates(null, [day(0), day(1), day(9)], day(9), 35)).toEqual([day(0), day(1)]);
    const h = mergeHistory(null, daysOf(3, { [id(1)]: () => [100, null, null] }));
    expect(missingDates(h, [day(0), day(1), day(2), day(3), day(4), day(6)], day(6))).toEqual([day(3), day(4)]);
    expect(missingDates(null, ["2026-01-01", day(2)], day(5), 35)).toEqual([day(2)]);
  });
});

describe("reading Scryfall's file", () => {
  it("keeps details and prices, and marks tokens and oversized cards as never predicted", () => {
    const card = { object: "card", id: id(1).toUpperCase(), oracle_id: "o-1", name: "Ragavan", set: "mh2", set_name: "MH2", collector_number: "138", rarity: "mythic", games: ["paper"], tcgplayer_id: 240000, prices: { usd: "50.00", usd_foil: "90.10", usd_etched: null } };
    const p = parseMarketLine(`${JSON.stringify(card)},`)!;
    expect(p.meta).toMatchObject({ id: id(1), oracleId: "o-1", setCode: "MH2", tcgplayerId: 240000, predictable: true });
    expect(p.prices).toEqual([5000, 9010, null]);
    expect(parseMarketLine(JSON.stringify({ ...card, layout: "token" }))!.meta.predictable).toBe(false);
    expect(parseMarketLine(JSON.stringify({ ...card, oversized: true }))!.meta.predictable).toBe(false);
    expect(parseMarketLine(JSON.stringify({ ...card, digital: true }))).toBeNull();
    expect(parseMarketLine(JSON.stringify({ ...card, prices: {} }))).toBeNull();
    const dfc = { ...card, oracle_id: undefined, card_faces: [{ oracle_id: "face-1" }] };
    expect(parseMarketLine(JSON.stringify(dfc))!.meta.oracleId).toBe("face-1");
  });
});

describe("features and scores", () => {
  const params = modelParamsFrom(DEFAULT_MI_SETTINGS);

  it("measures the moves over 1, 3, 7 and 14 days, rises and falls, the biggest jump and the noise", () => {
    // 15 days: flat at $10 for 7 days, then +4% a day.
    const price = (i: number) => (i < 7 ? 1000 : Math.round(1000 * 1.04 ** (i - 7)));
    const h = mergeHistory(null, daysOf(15, { [id(1)]: (i) => [price(i), null, null] }));
    const look = dayLookup(h.dates, day(14))!;
    const f = seriesFeatures(h, 0, 0, look)!;
    expect(f.c1).toBeCloseTo(4, 0);
    expect(f.c7).toBeCloseTo(((price(14) - price(7)) / price(7)) * 100, 1);
    expect(f.c14).toBeCloseTo(((price(14) - 1000) / 1000) * 100, 1);
    expect(f.up7).toBe(7);
    expect(f.down7).toBe(0);
    expect(f.jump7).toBeCloseTo(4, 0);
    expect(f.c30).toBeNull();
    expect(f.days).toBe(15);
    expect(seriesFeatures(h, 0, 1, look)).toBeNull(); // no foil price
  });

  it("uses the nearest earlier day when one is missing", () => {
    const h = mergeHistory(null, daysOf(10, { [id(1)]: (i) => [1000 + i * 100, null, null] }).filter((d) => d.date !== day(2)));
    const look = dayLookup(h.dates, day(9))!;
    expect(h.dates[look.back[7]]).toBe(day(1));
  });

  it("scores a steady early climb highly, ignores a card that isn't rising, and calls the stage", () => {
    const steady = { c1: 3, c3: 9, c7: 22, c14: 25, c30: 30, up7: 6, down7: 0, jump7: 4, vol14: 1.5, days: 30 };
    const s = scoreFeatures(steady, { otherPrintingsRising: 2, otherFinishRising: true }, params)!;
    expect(s.score).toBeGreaterThanOrEqual(params.scoreThreshold);
    expect(s.parts.penalty).toBe(0);
    expect(scoreFeatures({ ...steady, c7: 3 }, { otherPrintingsRising: 0, otherFinishRising: false }, params)).toBeNull();
    expect(scoreFeatures({ ...steady, c1: -5 }, { otherPrintingsRising: 0, otherFinishRising: false }, params)).toBeNull();
    const choppy = scoreFeatures({ ...steady, up7: 2, down7: 4, vol14: 12 }, { otherPrintingsRising: 0, otherFinishRising: false }, params)!;
    expect(choppy.score).toBeLessThan(s.score - 30);
    expect(stageOf(steady, params)).toBe("pre_spike");
    expect(stageOf({ c3: 30, c7: 31 }, params)).toBe("in_spike");
    expect(stageOf({ c3: 5, c7: 45 }, params)).toBe("in_spike");
  });
});

describe("the day's picks", () => {
  const params = { ...modelParamsFrom(DEFAULT_MI_SETTINGS), perDay: 2 };
  // 10 days. 1–3: printings of one card climbing ~3%/day (breadth). 4: a
  // card that never trades jumping +60% in one day (one sale: unconfirmed).
  // 5: a one-day +900% glitch. 6–30: flat filler at various prices. 31: a
  // climbing token (never predicted). 32: a card that trades every day
  // jumping +58% in one day (real: it keeps trading).
  const series: Record<string, (i: number) => Prices> = {
    [id(1)]: (i) => [Math.round(800 * 1.03 ** i), Math.round(1600 * 1.03 ** i), null],
    [id(2)]: (i) => [Math.round(900 * 1.03 ** i), null, null],
    [id(3)]: (i) => [Math.round(400 * 1.03 ** i), null, null],
    [id(4)]: (i) => [i < 6 ? 1000 : 1600, null, null],
    [id(5)]: (i) => [i < 9 ? 300 : 3000, null, null],
    [id(31)]: (i) => [Math.round(500 * 1.04 ** i), null, null],
    [id(32)]: (i) => [(i < 6 ? 1000 : 1600) + i * 10, null, null],
  };
  for (let n = 6; n <= 30; n++) series[id(n)] = () => [200 + n * 37, null, null];
  const h = mergeHistory(null, daysOf(10, series));
  const metas = new Map<string, PrintingMeta>();
  for (let n = 1; n <= 32; n++) metas.set(id(n), meta(n));
  // 1, 2, 3 are printings of the same card.
  for (const n of [2, 3]) metas.set(id(n), meta(n, { oracleId: metas.get(id(1))!.oracleId, name: "Card 1" }));
  metas.set(id(31), meta(31, { predictable: false }));
  const today = day(9);
  const cands = analyzeMarket(h, metas, today, params);
  const find = (n: number, finish = "nonfoil") => cands.find((c) => c.meta.id === id(n) && c.finish === finish)!;

  it("flags a lone one-day jump as bad data and never predicts tokens", () => {
    expect(find(5).suspect).toBe(true);
    expect(find(5).eligible).toBe(false);
    expect(find(5).spike).toMatchObject({ reason: "extreme", fromCents: 300, cents: 3000, jumpPct: 900 });
    // A card that rarely sells, up 60% in one day: one sale, not yet a price.
    expect(find(4).spike).toEqual({ reason: "thin", fromCents: 1000, cents: 1600, jumpPct: 60, moves14: 1 });
    expect(find(4).eligible).toBe(false);
    // The same jump on a card that trades every day is real.
    expect(find(32).spike).toBeNull();
    expect(find(32).eligible).toBe(true);
    expect(find(32).f).toMatchObject({ moves14: 9, jumpFromCents: 1050 });
    expect(find(31).eligible).toBe(false);
    expect(find(1).otherPrintingsRising).toBe(2);
    expect(find(1).otherFinishRising).toBe(true);
  });

  it("picks the best scores, at most 2 printings of a card, none in cooldown", () => {
    const { picks, watch } = selectModel(cands, { ...params, perDay: 5 }, new Set());
    const names = picks.map((p) => `${p.meta.id}|${p.finish}`);
    expect(names.filter((k) => k.startsWith(id(1)) || k.startsWith(id(2)) || k.startsWith(id(3))).length).toBeLessThanOrEqual(2);
    expect(picks.every((p) => (p.score ?? 0) >= params.scoreThreshold)).toBe(true);
    expect(watch.some((w) => w.reason === "diversity")).toBe(true);
    const cooled = selectModel(cands, { ...params, perDay: 5 }, new Set([cooldownKey("model", picks[0].meta.id, picks[0].finish)]));
    expect(cooled.picks.map((p) => p.key)).not.toContain(picks[0].key);
    expect(cooled.watch.find((w) => w.key === picks[0].key)?.reason).toBe("cooldown");
  });

  it("momentum takes the biggest 7-day risers, but never an unconfirmed spike", () => {
    const m = selectMomentum(cands, params, new Set(), 2);
    expect(m[0].meta.id).toBe(id(32)); // +66%, trading daily
    expect(m.map((c) => c.meta.id)).not.toContain(id(4)); // +60% on one sale
    expect(m).toHaveLength(2);
  });

  it("matches each model pick with a random card of the same finish, rarity and price band, reproducibly", () => {
    const { picks } = selectModel(cands, params, new Set());
    const taken = new Set(picks.map((p) => p.key));
    const a = selectControls(picks, cands, new Set(), taken, today);
    const b = selectControls(picks, cands, new Set(), taken, today);
    expect(a.map((x) => x.control.key)).toEqual(b.map((x) => x.control.key));
    for (const { control, match } of a) {
      expect(control.finish).toBe(match.finish);
      expect(Math.abs(priceBand(control.cents) - priceBand(match.cents))).toBeLessThanOrEqual(1);
      expect(taken.has(control.key)).toBe(false);
      expect(control.eligible).toBe(true);
    }
    expect(new Set(a.map((x) => x.control.key)).size).toBe(a.length);
    const otherDay = selectControls(picks, cands, new Set(), taken, day(10));
    expect(otherDay).toHaveLength(a.length);
  });

  it("finds cards rising across printings, and sets with several risers", () => {
    const t = emergingTrends(cands);
    expect(t.cards[0]).toMatchObject({ name: "Card 1", printingsRising: 3 });
    expect(t.sets[0]).toMatchObject({ setCode: "MH2" });
    expect(t.sets[0].risers).toBeGreaterThanOrEqual(3);
  });

  it("bands prices by doubling", () => {
    expect([150, 250, 399, 400, 1600].map(priceBand)).toEqual([0, 1, 1, 2, 4]);
  });
});

describe("purchase-price feeds", () => {
  const chunked = async function* (text: string, size: number) {
    for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
  };

  it("streams each object of the data array, however the text is split", async () => {
    const doc = JSON.stringify({
      meta: { base_url: "https://www.cardkingdom.com/", data: ["not this"] },
      data: [{ a: 1, s: 'quote " and } brace', n: { x: [1, { y: 2 }] } }, { b: "[{" }],
      after: [{ c: 3 }],
    });
    for (const size of [1, 3, 7, 1000]) {
      const items: string[] = [];
      for await (const item of streamArrayItems(chunked(doc, size), "data")) items.push(item);
      expect(items.map((t) => JSON.parse(t))).toEqual([{ a: 1, s: 'quote " and } brace', n: { x: [1, { y: 2 }] } }, { b: "[{" }]);
    }
  });

  it("reads Card Kingdom rows: NM price and stock, the cheapest condition in stock, the link", () => {
    const q = ckQuoteFromRow({
      scryfall_id: id(1).toUpperCase(),
      url: "mtg/modern-horizons-2/ragavan",
      is_foil: "false",
      price_retail: "54.99",
      qty_retail: 2,
      condition_values: { nm_price: "54.99", nm_qty: 2, ex_price: "43.99", ex_qty: 1, vg_price: "38.49", vg_qty: 0, g_price: "27.49", g_qty: 0 },
    })!;
    expect(q).toMatchObject({ scryfallId: id(1), foil: false });
    expect(q.quote).toEqual({
      url: "https://www.cardkingdom.com/mtg/modern-horizons-2/ragavan",
      nmCents: 5499,
      nmQty: 2,
      cheapest: { condition: "EX", cents: 4399, qty: 1 },
    });
    expect(ckQuoteFromRow({ scryfall_id: "x", url: "a" })).toBeNull();
    expect(ckQuoteFromRow({ scryfall_id: id(1), url: "https://evil.example/x" })).toBeNull();
  });

  it("fetches only the wanted printings from Card Kingdom's list, preferring the plain printing", async () => {
    const rows = [
      { scryfall_id: id(1), url: "mtg/a-list", variation: "The List", is_foil: "false", price_retail: "9.99", qty_retail: 1 },
      { scryfall_id: id(1), url: "mtg/a", variation: "", is_foil: "false", price_retail: "12.99", qty_retail: 3 },
      { scryfall_id: id(1), url: "mtg/a-foil", variation: "", is_foil: "true", price_retail: "30.00", qty_retail: 0 },
      { scryfall_id: id(9), url: "mtg/z", variation: "", is_foil: "false", price_retail: "1.00", qty_retail: 9 },
    ];
    const body = JSON.stringify({ meta: {}, data: rows });
    const fetchImpl = (async () =>
      new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(body)); c.close(); } }), { status: 200 })) as unknown as typeof fetch;
    const quotes = await fetchCardKingdom(new Set([id(1)]), fetchImpl);
    expect([...quotes.keys()].sort()).toEqual([`${id(1)}|foil`, `${id(1)}|nonfoil`]);
    expect(quotes.get(`${id(1)}|nonfoil`)!.nmCents).toBe(1299);
    const failing = (async () => new Response("blocked", { status: 403 })) as unknown as typeof fetch;
    await expect(fetchCardKingdom(new Set([id(1)]), failing)).rejects.toThrow(/403/);
  });

  it("finds TCGplayer Low by set group, product and sub-type", async () => {
    expect(tcgProductFor({ key: "k", finish: "foil", setCode: "MH2", tcgplayerId: 5, tcgplayerEtchedId: null })).toEqual({ productId: 5, subTypes: ["Foil"] });
    expect(tcgProductFor({ key: "k", finish: "etched", setCode: "MH2", tcgplayerId: 5, tcgplayerEtchedId: 6 })?.productId).toBe(6);
    expect(tcgProductFor({ key: "k", finish: "nonfoil", setCode: "MH2", tcgplayerId: null, tcgplayerEtchedId: null })).toBeNull();
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(String(url));
      if (String(url).endsWith("/sets")) return Response.json({ data: [{ code: "mh2", tcgplayer_id: 2800 }, { code: "neo", tcgplayer_id: 2900 }] });
      if (String(url).endsWith("/2800/prices"))
        return Response.json({ results: [{ productId: 5, subTypeName: "Normal", lowPrice: 4.5 }, { productId: 5, subTypeName: "Foil", lowPrice: 9.99 }] });
      return new Response("down", { status: 500 });
    }) as unknown as typeof fetch;
    const r = await fetchTcgLows(
      [
        { key: "a", finish: "nonfoil", setCode: "MH2", tcgplayerId: 5, tcgplayerEtchedId: null },
        { key: "b", finish: "foil", setCode: "MH2", tcgplayerId: 5, tcgplayerEtchedId: null },
        { key: "c", finish: "nonfoil", setCode: "NEO", tcgplayerId: 7, tcgplayerEtchedId: null },
      ],
      fetchImpl,
    );
    expect(Object.fromEntries(r.lows)).toEqual({ a: 450, b: 999 });
    expect(r).toMatchObject({ groupsTried: 2, groupsFailed: 1 });
    expect(calls.filter((c) => c.includes("2800"))).toHaveLength(1);
  });
});

describe("money and advice", () => {
  const s = DEFAULT_MI_SETTINGS; // 13.25% + $0.30, $1 out, $1 in, 15% margin

  it("works out the sale, the profit and the most worth paying", () => {
    expect(netSaleCents(1200, s)).toBe(1200 - 159 - 30 - 100);
    expect(estimatedProfitCents(800, 1200, s)).toBe(911 - 900);
    const max = maxBuyCents(1200, s);
    expect(max).toBe(Math.floor(911 / 1.15) - 100);
    // Buying at the max still clears the 15% margin on money in.
    expect(netSaleCents(1200, s) / (max + s.buyShipCents)).toBeGreaterThanOrEqual(1.15);
    expect(maxBuyCents(100, s)).toBe(0);
  });

  it("suggests an action without ever acting", () => {
    const base = { stage: "pre_spike" as const, score: 60, entryCents: 1000, targetCents: 1200, currentCents: 1050, ageDays: 2, lowestBuyCents: null, maxBuyCents: 600 };
    expect(suggestAction(base).action).toBe("hold");
    expect(suggestAction({ ...base, currentCents: 1250 }).action).toBe("sell");
    expect(suggestAction({ ...base, ageDays: 8, currentCents: 900 }).action).toBe("monitor");
    expect(suggestAction({ ...base, stage: "in_spike" }).action).toBe("monitor");
    expect(suggestAction({ ...base, score: 80, lowestBuyCents: 550 }).action).toBe("acquire");
    expect(suggestAction({ ...base, score: 80, lowestBuyCents: 650 }).action).toBe("hold");
  });

  it("validates settings", () => {
    expect(validateMiSettings({ ...DEFAULT_MI_SETTINGS }).ok).toBe(true);
    expect(validateMiSettings({ ...DEFAULT_MI_SETTINGS, predictionsPerDay: 0 })).toMatchObject({ ok: false });
    expect(validateMiSettings({ ...DEFAULT_MI_SETTINGS, targetRisePct: 12.5 })).toMatchObject({ ok: false });
    expect(validateMiSettings({ ...DEFAULT_MI_SETTINGS, sellFeePct: 12.345 })).toMatchObject({ ok: true, settings: { sellFeePct: 12.35 } });
    expect(validateMiSettings({ ...DEFAULT_MI_SETTINGS, useTcgcsv: "yes" })).toMatchObject({ ok: false });
    expect(validateMiSettings(null)).toMatchObject({ ok: false });
  });

  it("compares hit rates and says when there isn't enough data", () => {
    const small = compareRates(6, 10, 2, 10)!;
    expect(small.diffPts).toBe(40);
    expect(small.enoughData).toBe(false);
    const big = compareRates(30, 60, 12, 60)!;
    expect(big.enoughData).toBe(true);
    expect(big.pValue).toBeLessThan(0.01);
    expect(compareRates(10, 60, 10, 60)!.pValue).toBeCloseTo(0.5, 1);
    expect(compareRates(0, 0, 1, 1)).toBeNull();
  });

  it("routes subsections", () => {
    expect(miSubsectionOf("/admin_dashboard/market-intel")).toBe("overview");
    expect(miSubsectionOf("/admin_dashboard/market-intel/results?x=1")).toBe("results");
    expect(miSubsectionOf("/admin_dashboard/market-intel/nope")).toBe("overview");
  });
});

describe("cross-referencing inventory", () => {
  const lines: InventoryLine[] = [
    { id: "i1", scryfall_id: id(1), finish: "nonfoil", quantity: 2, price_cents: 1100, cost_cents: 600, card_name: "Card 1", set_code: "mh2", set_name: "MH2", collector_number: "1" },
    { id: "i2", scryfall_id: id(1), finish: "nonfoil", quantity: 1, price_cents: 1000, cost_cents: null, card_name: "Card 1", set_code: "mh2", set_name: "MH2", collector_number: "1" },
    { id: "i3", scryfall_id: id(1), finish: "surge", quantity: 1, price_cents: 3000, cost_cents: 900, card_name: "Card 1", set_code: "mh2", set_name: "MH2", collector_number: "1" },
  ];
  const pred = (n: number, finish: "nonfoil" | "foil", extra: Partial<MiPrediction> = {}): MiPrediction =>
    ({
      id: n,
      strategy: "model",
      priceDate: day(0),
      scryfallId: id(n),
      finish,
      cardName: `Card ${n}`,
      setCode: "MH2",
      setName: "MH2",
      collectorNumber: String(n),
      entryCents: 1000,
      targetCents: 1200,
      stage: "pre_spike",
      score: 75,
      lastCents: 1050,
      ...extra,
    }) as MiPrediction;

  it("groups copies by printing and market finish (special foils count as foil)", () => {
    const g = groupOwned(lines);
    expect(g.get(`${id(1)}|nonfoil`)).toMatchObject({ quantity: 3, costKnownQty: 2, costTotalCents: 1200, listedMinCents: 1000, listedMaxCents: 1100 });
    expect(g.get(`${id(1)}|foil`)?.quantity).toBe(1);
  });

  it("shows owned predicted cards with value, potential gain and advice, and every prediction's buying math", () => {
    const report = {
      marks: { [`${id(1)}|nonfoil`]: 1100 },
      sourcing: {
        [`${id(1)}|nonfoil`]: { tcgplayerId: 1001, tcgMarketCents: 1100, tcgLowCents: 980, ck: { url: "u", nmCents: 1150, nmQty: 2, cheapest: null } },
        [`${id(2)}|nonfoil`]: { tcgplayerId: 1002, tcgMarketCents: 1000, tcgLowCents: null, ck: { url: "u", nmCents: 500, nmQty: 0, cheapest: null } },
      },
    } as never;
    const { owned, opportunities } = buildInventory(lines, [pred(1, "nonfoil"), pred(2, "nonfoil")], report, DEFAULT_MI_SETTINGS, day(3));
    expect(owned).toHaveLength(1);
    expect(owned[0]).toMatchObject({ quantity: 3, avgCostCents: 600, currentCents: 1100, predictedCents: 1200, potentialIncreaseCents: 300, lowestBuyCents: 980 });
    expect(owned[0].advice?.action).toBe("hold");
    expect(opportunities.map((o) => o.prediction.id)).toEqual([1, 2]);
    expect(opportunities[0]).toMatchObject({ ownedQty: 3, lowestBuyCents: 980, lowestBuySource: "tcg_low", profitBasis: "verified" });
    // Card Kingdom out of stock doesn't count as verified.
    expect(opportunities[1]).toMatchObject({ lowestBuyCents: null, profitBasis: "market" });
    expect(lowestVerified(null)).toBeNull();
  });
});

describe("trimming the history", () => {
  it("keeps the newest days, with every value in place", async () => {
    const { trimHistory } = await import("../api/_lib/marketIntelHistory");
    const h = mergeHistory(null, daysOf(6, { [id(1)]: (i) => [100 + i, 200 + i, null], [id(2)]: (i) => [300 + i, null, 7] }));
    const t = trimHistory(h, 4);
    expect(t.dates).toEqual(h.dates.slice(2));
    expect(historyPrice(t, 0, 0, 0)).toBe(102);
    expect(historyPrice(t, 0, 1, 3)).toBe(205);
    expect(historyPrice(t, 1, 2, 2)).toBe(7);
    expect(decodeHistory(encodeHistory(t)).dates).toHaveLength(4);
    expect(trimHistory(h, 10)).toBe(h);
  });
});

describe("reading a prediction's progress (Prediction Results)", () => {
  it("measures the change since the prediction and the way to the target", () => {
    expect(changeSincePct(842, 871)).toBeCloseTo(3.44, 2);
    expect(changeSincePct(842, null)).toBeNull();
    expect(changeSincePct(0, 100)).toBeNull();
    // Predicted $8.42, target $10.11.
    expect(targetProgress(842, 1011, 842)).toBe(0);
    expect(targetProgress(842, 1011, 800)).toBe(0); // below the predicted price: empty, not negative
    expect(targetProgress(842, 1011, 926)).toBeCloseTo(0.497, 3);
    expect(targetProgress(842, 1011, 1200)).toBe(1);
    expect(targetProgress(842, 842, 900)).toBeNull();
  });

  it("counts the day in the window, and when it has closed", () => {
    expect(windowDay("2026-12-09", "2026-12-09", 30)).toEqual({ day: 0, closed: false });
    expect(windowDay("2026-12-09", "2026-12-10", 30)).toEqual({ day: 1, closed: false });
    expect(windowDay("2026-11-09", "2026-12-09", 30)).toEqual({ day: 30, closed: true });
    expect(windowDay("2026-10-01", "2026-12-09", 30)).toEqual({ day: 30, closed: true });
    expect(windowDay("2026-12-09", null, 30)).toBeNull();
  });

  it("knows its sort orders, and signs a change by what's shown", () => {
    expect(isMiResultSort("gain")).toBe(true);
    expect(isMiResultSort("drop table")).toBe(false);
    expect(isMiResultSort(undefined)).toBe(false);
    expect(formatChangePct(-0.2, 0)).toBe("0%");
    expect(formatChangePct(-0.6, 0)).toBe("−1%");
    expect(formatChangePct(-0.04)).toBe("0.0%");
    expect(formatChangePct(7.2)).toBe("+7.2%");
  });
});
