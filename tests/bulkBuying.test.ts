import { describe, expect, it } from "vitest";
import {
  NO_BULK_RATES,
  bulkEstimateCents,
  bulkQuotePath,
  cardsFromBoxes,
  cardsFromInches,
  cardsFromPounds,
  cleanSellerExtras,
  collectionSizeFor,
  dealCostCents,
  describeSellerExtras,
  expectedProfitCents,
  netAfterPostageCents,
  packedPounds,
  parseCardCount,
  parsePublicBulkRates,
  realizedProfitCents,
  roundCount,
  shippingBoxes,
} from "../src/store/lib/bulkBuying";

describe("counting cards without counting them", () => {
  it("turns weight, length and boxes into a count", () => {
    expect(cardsFromPounds(4)).toBe(1000);
    expect(cardsFromInches(12.5)).toBe(1000);
    expect(cardsFromBoxes(3, 5000, 80)).toBe(12000);
  });

  it("never goes negative, infinite or over 100% full", () => {
    expect(cardsFromPounds(-4)).toBe(0);
    expect(cardsFromInches(Number.NaN)).toBe(0);
    expect(cardsFromBoxes(1, 5000, 250)).toBe(5000);
    expect(cardsFromPounds(1e12)).toBe(5_000_000);
  });

  it("rounds to a figure nobody would take as exact", () => {
    expect(roundCount(57)).toBe(57);
    expect(roundCount(1234)).toBe(1200);
    expect(roundCount(12_345)).toBe(12_500);
    expect(roundCount(123_456)).toBe(123_000);
  });

  it("works out weight and boxes to ship", () => {
    expect(packedPounds(1000)).toBe(4);
    expect(packedPounds(10_000)).toBe(44);
    expect(shippingBoxes(10_000)).toBe(2);
    expect(shippingBoxes(0)).toBe(0);
  });

  it("shows when postage eats the offer", () => {
    expect(netAfterPostageCents(5000, 500, 2000)).toBe(500);
    expect(netAfterPostageCents(1000, 500, 2000)).toBe(-1500);
  });

  it("carries the count into the sell form", () => {
    expect(collectionSizeFor(0)).toBe("");
    expect(collectionSizeFor(4999)).toBe("1000_to_5000");
    expect(collectionSizeFor(40_000)).toBe("10000_plus");
    expect(bulkQuotePath(12_000)).toBe("/sell-bulk-mtg-cards?cards=12000#quick-quote");
    expect(bulkQuotePath()).toBe("/sell-bulk-mtg-cards#quick-quote");
  });
});

describe("what a seller tells us", () => {
  it("reads a typed count", () => {
    expect(parseCardCount("12,000")).toBe(12000);
    expect(parseCardCount("about 500 cards")).toBe(500);
    expect(parseCardCount("loads")).toBeNull();
    expect(parseCardCount("999999999999")).toBeNull();
  });

  it("keeps good answers and drops odd ones", () => {
    expect(
      cleanSellerExtras({ estimatedCardCount: 40000, sortedState: "unsorted", overallCondition: "mixed", askingPriceCents: 25000 }),
    ).toEqual({ estimatedCardCount: 40000, sortedState: "unsorted", overallCondition: "mixed", askingPriceCents: 25000 });
    expect(cleanSellerExtras({ sortedState: "<script>", askingPriceCents: -5, overallCondition: 7 })).toEqual({
      estimatedCardCount: null,
      sortedState: null,
      overallCondition: null,
      askingPriceCents: null,
    });
    expect(cleanSellerExtras(null).sortedState).toBeNull();
  });

  it("says it in words", () => {
    expect(
      describeSellerExtras({ estimatedCardCount: 40000, sortedState: "unsorted", overallCondition: null, askingPriceCents: 25000 }),
    ).toEqual(["About 40,000 cards", "Sorted? Unsorted", "Asking price: $250.00"]);
  });
});

describe("bulk rates", () => {
  it("shows nothing unless the owner turned it on with a real rate", () => {
    expect(parsePublicBulkRates(null)).toEqual(NO_BULK_RATES);
    expect(parsePublicBulkRates({ estimatorEnabled: true, rates: [] }).estimatorEnabled).toBe(false);
    expect(parsePublicBulkRates({ estimatorEnabled: true, rates: [{ category: "gold", ratePerThousandCents: 5 }] }).rates).toEqual([]);
  });

  it("adds up an estimate from the rates set", () => {
    const rates = [
      { category: "commons_uncommons" as const, ratePerThousandCents: 400 },
      { category: "rares" as const, ratePerThousandCents: 5000 },
    ];
    expect(bulkEstimateCents(rates, { commons_uncommons: 5000, rares: 200, foils: 9999 })).toBe(3000);
  });
});

describe("deal math", () => {
  const deal = {
    offerValueCents: 30000,
    purchaseAmountCents: null,
    acquisitionCostCents: 4000,
    expectedResaleCents: 60000,
    realizedRevenueCents: null,
  };

  it("goes by the offer until something's bought", () => {
    expect(dealCostCents(deal)).toBe(34000);
    expect(expectedProfitCents(deal)).toBe(26000);
    expect(realizedProfitCents(deal)).toBeNull();
  });

  it("goes by what was paid once it is", () => {
    const bought = { ...deal, purchaseAmountCents: 28000, realizedRevenueCents: 20000 };
    expect(dealCostCents(bought)).toBe(32000);
    expect(expectedProfitCents(bought)).toBe(28000);
    expect(realizedProfitCents(bought)).toBe(-12000);
  });

  it("doesn't guess with a number missing", () => {
    expect(expectedProfitCents({ ...deal, expectedResaleCents: null })).toBeNull();
    expect(dealCostCents({ ...deal, offerValueCents: null })).toBeNull();
  });
});
