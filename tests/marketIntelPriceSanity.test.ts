import { describe, expect, it } from "vitest";
import { mergeHistory } from "../api/_lib/marketIntelHistory";
import { spikesFor } from "../api/_lib/marketIntel";
import { analyzeMarket, emergingTrends, modelParamsFrom, selectMomentum, spikeReason, type Features, type PrintingMeta } from "../api/_lib/marketIntelModel";
import { buildInventory, withSpikes, type InventoryLine } from "../api/_lib/marketIntelViews";
import type { Prices } from "../api/_lib/priceWatchCompare";
import { DEFAULT_MI_SETTINGS, addDaysIso, spikeText, tcgplayerProductUrl, type MiPrediction, type MiReport, type MiSpike } from "../src/admin/utils/marketIntel";

// Prices you can check against TCGplayer: links that open the exact version
// priced, and one-sale spikes on cards that rarely sell kept out of picks,
// comparison groups and trends, and labeled wherever they're shown.

const id = (n: number) => `abababab-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const D0 = "2026-12-01";
const day = (i: number) => addDaysIso(D0, i);

function daysOf(n: number, series: Record<string, (i: number) => Prices>) {
  return Array.from({ length: n }, (_, i) => ({
    date: day(i),
    prices: new Map(Object.entries(series).map(([k, f]) => [k, f(i)] as [string, Prices])),
  }));
}

function meta(n: number, extra: Partial<PrintingMeta> = {}): PrintingMeta {
  return {
    id: id(n),
    oracleId: `cdcdcdcd-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
    name: `Card ${n}`,
    setCode: "9ED",
    setName: "Ninth Edition",
    collectorNumber: String(n),
    rarity: "rare",
    tcgplayerId: 2000 + n,
    tcgplayerEtchedId: null,
    predictable: true,
    ...extra,
  };
}

describe("TCGplayer links", () => {
  it("open the exact version priced: regular, foil, or the foil-etched product", () => {
    expect(tcgplayerProductUrl(12895)).toBe("https://www.tcgplayer.com/product/12895");
    expect(tcgplayerProductUrl(12895, "nonfoil")).toBe("https://www.tcgplayer.com/product/12895?Printing=Normal");
    expect(tcgplayerProductUrl(12895, "foil")).toBe("https://www.tcgplayer.com/product/12895?Printing=Foil");
    expect(tcgplayerProductUrl(54321, "etched")).toBe("https://www.tcgplayer.com/product/54321?Printing=Foil");
  });
});

describe("unconfirmed spikes", () => {
  const p = modelParamsFrom(DEFAULT_MI_SETTINGS);
  const f = (o: Partial<Features>): Features => ({
    c1: 0,
    c3: 0,
    c7: 0,
    c14: null,
    c30: null,
    up7: 0,
    down7: 0,
    jump7: 0,
    jumpFromCents: null,
    moves14: 10,
    vol14: null,
    days: 30,
    ...o,
  });

  it("calls a big one-day jump on a card that rarely sells unconfirmed; the same on a busy card is real", () => {
    expect(spikeReason(f({ jump7: 333, moves14: 1 }), 0, p)).toBe("extreme");
    expect(spikeReason(f({ jump7: 73, moves14: 1 }), 0, p)).toBe("thin");
    expect(spikeReason(f({ jump7: 50, moves14: 4 }), 0, p)).toBe("thin");
    expect(spikeReason(f({ jump7: 73, moves14: 5 }), 0, p)).toBeNull(); // trades often enough
    expect(spikeReason(f({ jump7: 49, moves14: 1 }), 0, p)).toBeNull(); // too small to matter
    // A card-wide move (another printing up 50%+ too) is real news, even on a quiet printing.
    expect(spikeReason(f({ jump7: 500, moves14: 1 }), 1, p)).toBeNull();
  });

  // 14 days. 1: a 9th Edition foil that never trades, $11.55 → $49.99 on day 12
  // (Yavimaya Coast). 2: the same card's regular printing ticking up 10% — which
  // used to excuse 1's jump. 3–5: three printings of an unbanned card that
  // barely traded, all up ~6× in a day (Griselbrand). 6: a busy card up 60% in a
  // day that keeps trading. 7–30: quiet filler.
  const series: Record<string, (i: number) => Prices> = {
    [id(1)]: (i) => [null, i < 12 ? 1155 : 4999, null],
    [id(2)]: (i) => [200 + (i >= 7 ? 20 : 0) + (i % 2), null, null],
    [id(3)]: (i) => [i < 12 ? 800 : 5000, null, null],
    [id(4)]: (i) => [i < 12 ? 900 : 5200, null, null],
    [id(5)]: (i) => [i < 12 ? 1800 : 9500, null, null],
    [id(6)]: (i) => [(i < 12 ? 1000 : 1600) + i * 12, null, null],
  };
  for (let n = 7; n <= 30; n++) series[id(n)] = () => [300 + n * 41, null, null];
  const h = mergeHistory(null, daysOf(14, series));
  const metas = new Map<string, PrintingMeta>();
  for (let n = 1; n <= 30; n++) metas.set(id(n), meta(n));
  metas.set(id(2), meta(2, { oracleId: meta(1).oracleId, name: "Card 1" }));
  for (const n of [4, 5]) metas.set(id(n), meta(n, { oracleId: meta(3).oracleId, name: "Card 3" }));
  const today = day(13);
  const cands = analyzeMarket(h, metas, today, p);
  const find = (n: number, finish = "nonfoil") => cands.find((c) => c.meta.id === id(n) && c.finish === finish)!;

  it("no longer lets a lone jump through because another printing ticked up", () => {
    expect(find(2).f.c7).toBeGreaterThan(5);
    expect(find(1, "foil").spike).toEqual({ reason: "extreme", fromCents: 1155, cents: 4999, jumpPct: 332.81, moves14: 1 });
    expect(find(1, "foil").eligible).toBe(false);
  });

  it("keeps a card-wide surge (an unban) and a busy card's jump, and leaves them in", () => {
    for (const n of [3, 4, 5]) {
      expect(find(n).spike).toBeNull();
      expect(find(n).eligible).toBe(true);
    }
    expect(find(6).spike).toBeNull();
    const momentum = selectMomentum(cands, p, new Set(), 5).map((c) => c.meta.id);
    expect(momentum).toContain(id(3));
    expect(momentum).not.toContain(id(1));
    // …and in trends: the unbanned card shows; the one-sale foil never counts toward its set.
    const { cards } = emergingTrends(cands);
    expect(cards.map((c) => c.name)).toContain("Card 3");
    expect(cards.map((c) => c.name)).not.toContain("Card 1");
  });

  it("says what happened, in words", () => {
    expect(spikeText(find(1, "foil").spike!)).toBe(
      "Jumped 333% in a single day ($11.55 → $49.99), and no other printing of the card moved like that. Treat $49.99 as unconfirmed until more sales back it up.",
    );
    expect(spikeText({ reason: "thin", fromCents: 9180, cents: 15898, jumpPct: 73.18, moves14: 1 })).toBe(
      "Jumped 73% in a single day ($91.80 → $158.98) on a card that rarely sells (its price changed on 1 of the last 14 days). One sale at a high asking price can do that, so $158.98 isn't confirmed until the card keeps trading near it.",
    );
  });

  it("lists today's spikes for the cards under test or in stock only", () => {
    const foilKey = `${id(1)}|foil`;
    expect(spikesFor(cands, [foilKey, `${id(3)}|nonfoil`])).toEqual({ [foilKey]: find(1, "foil").spike });
    expect(spikesFor(cands, [`${id(9)}|nonfoil`])).toEqual({});
  });
});

describe("labels on the pages", () => {
  const spike: MiSpike = { reason: "thin", fromCents: 1872, cents: 4849, jumpPct: 159.03, moves14: 1 };
  const pred = (n: number, extra: Partial<MiPrediction> = {}) =>
    ({
      id: n,
      strategy: "model",
      priceDate: day(10),
      scryfallId: id(n).toUpperCase(),
      finish: "foil",
      cardName: `Card ${n}`,
      setCode: "UNH",
      setName: null,
      collectorNumber: String(n),
      tcgplayerId: 37847,
      entryCents: 1872,
      targetCents: 2246,
      stage: "pre_spike",
      score: 60,
      lastCents: 4849,
      lastDate: day(13),
      ...extra,
    }) as MiPrediction;
  const report = { priceDate: day(13), marks: { [`${id(1)}|foil`]: 4849 }, sourcing: {}, spikes: { [`${id(1)}|foil`]: spike } } as unknown as MiReport;

  it("label a prediction only while its latest price is today's spiked one", () => {
    const [labeled, other, stale] = withSpikes([pred(1), pred(2), pred(1, { id: 3, lastDate: day(12) })], report);
    expect(labeled.spike).toEqual(spike);
    expect(other).not.toHaveProperty("spike");
    expect(stale).not.toHaveProperty("spike");
    expect(withSpikes([pred(1)], { ...report, spikes: undefined })[0]).not.toHaveProperty("spike"); // older reports
  });

  it("label the store's own cards too", () => {
    const lines: InventoryLine[] = [
      { id: "l1", scryfall_id: id(1), finish: "foil", quantity: 2, price_cents: 2500, cost_cents: 1000, card_name: "Card 1", set_code: "unh", set_name: null, collector_number: "1" },
    ];
    const { owned, opportunities } = buildInventory(lines, [pred(1)], report, DEFAULT_MI_SETTINGS, day(13));
    expect(owned[0]).toMatchObject({ currentCents: 4849, spike });
    expect(opportunities[0].prediction.spike).toEqual(spike);
  });
});
