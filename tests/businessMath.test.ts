import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  addDays,
  allocationAdvice,
  allocationOf,
  bizSubsectionOf,
  buildPayday,
  chicagoMidnight,
  computeCapital,
  detectWork,
  earnedCents,
  jobRateCents,
  mileageCsv,
  mileageRateAt,
  mileageSummary,
  parseMiles,
  tripDeductionCents,
  goalProgress,
  guessMapping,
  hoursLabel,
  kindFitsDirection,
  lineHashInput,
  localDate,
  monthOf,
  nextOccurrence,
  numberify,
  parseCsv,
  parseDate,
  parseMoney,
  payPeriodOf,
  previousPeriod,
  profitOf,
  projectWeekly,
  quarterOf,
  recurringDueWithin,
  runningSeconds,
  settingsFromRow,
  settingsToRow,
  statementLines,
  suggestFor,
  validateSettings,
  type PeriodTotals,
  type Position,
  type TimerView,
} from "../src/admin/utils/business";

// The arithmetic behind the Business pages and the payday recommendation
// (src/admin/utils/business.ts): profit, operating capital, the safe-draw
// rules, Chicago calendar periods, CSV statements and work detection.

function totals(over: Partial<PeriodTotals> = {}): PeriodTotals {
  return {
    start: "2026-06-05T05:00:00.000Z",
    end: "2026-06-12T05:00:00.000Z",
    orders: {
      count: 0,
      merchandiseCents: 0,
      consignedCents: 0,
      shippingIncomeCents: 0,
      salesTaxCents: 0,
      postageCents: 0,
      feesVerifiedCents: 0,
      feesEstimatedCents: 0,
      feesUnverifiedCount: 0,
      cogsCents: 0,
      cogsEstimatedCents: 0,
      cogsMissingCount: 0,
      byChannel: {},
    },
    refundsCents: 0,
    consignmentCommissionCents: 0,
    external: {
      salesCents: 0,
      taxCents: 0,
      feeCents: 0,
      shippingCostCents: 0,
      cogsCents: 0,
      cogsEstimatedCents: 0,
      cogsMissingCount: 0,
      refundsCents: 0,
      byChannel: {},
    },
    expenses: { totalCents: 0, byCategory: {} },
    purchases: { leadCount: 0, leadCents: 0, otherCount: 0, otherCents: 0 },
    owner: { drawsHourlyCents: 0, drawsDiscretionaryCents: 0, contributionsCents: 0, drawCount: 0 },
    taxes: { incomeTaxPaidCents: 0, salesTaxRemittedCents: 0 },
    time: { seconds: 0, targetCents: 0, byBucket: {}, byCategory: {}, pendingCount: 0, running: false },
    ...over,
  };
}

const NOW = new Date("2026-06-12T15:00:00Z"); // Friday 10:00 Chicago

function position(over: Partial<Position> = {}): Position {
  return {
    asOf: NOW.toISOString(),
    accounts: [
      {
        id: "a1",
        name: "Checking",
        kind: "bank",
        provider: null,
        countsAsCash: true,
        availableCents: 300000,
        pendingCents: 0,
        asOf: "2026-06-11T15:00:00Z",
        source: "manual",
      },
    ],
    inventory: { retailCents: 500000, costedCostCents: 0, uncostedRetailCents: 500000, uncostedLines: 400, lines: 400, units: 450 },
    reset: {
      id: "r1",
      resetAt: "2026-06-01T05:00:00Z",
      inventoryCostBasisCents: 100000,
      startingCashCents: 200000,
      startingCapitalCents: 200000,
      obligationsCents: 0,
      taxReserveCents: 0,
      liquidationPlanned: false,
      expectedLiquidationCents: null,
      purchasesSinceCents: 0,
      cogsSinceCents: 0,
      poolRemainingCents: 100000,
    },
    storeCreditOutstandingCents: 0,
    payables: { openCents: 0, dueSoonCents: 0, count: 0 },
    receivablesCents: 0,
    recurring: [],
    salesTax: { collectedCents: 0, remittedCents: 0 },
    review: { importLines: 0, transactions: 0, timeEntries: 0 },
    ...over,
  };
}

describe("profit", () => {
  it("separates sales tax, counts fees, postage, refunds and COGS, and never treats draws or purchases as expenses", () => {
    const p = profitOf(
      totals({
        orders: {
          ...totals().orders,
          count: 3,
          merchandiseCents: 20000,
          shippingIncomeCents: 1000,
          salesTaxCents: 1650,
          postageCents: 800,
          feesVerifiedCents: 400,
          feesEstimatedCents: 200,
          feesUnverifiedCount: 1,
          cogsCents: 8000,
        },
        refundsCents: 500,
        consignmentCommissionCents: 300,
        external: { ...totals().external, salesCents: 10000, taxCents: 0, feeCents: 1200, shippingCostCents: 500, cogsCents: 4000 },
        expenses: { totalCents: 1500, byCategory: { software: 1500 } },
        purchases: { leadCount: 1, leadCents: 30000, otherCount: 0, otherCents: 0 },
        owner: { drawsHourlyCents: 10000, drawsDiscretionaryCents: 0, contributionsCents: 0, drawCount: 1 },
        time: { seconds: 10 * 3600, targetCents: 20000, byBucket: { revenue: 36000 }, byCategory: {}, pendingCount: 0, running: false },
      }),
    );
    expect(p.revenueCents).toBe(20000 + 1000 + 300 + 10000 - 500);
    expect(p.salesTaxCollectedCents).toBe(1650);
    expect(p.sellingCostsCents).toBe(400 + 200 + 1200 + 800 + 500);
    expect(p.grossProfitCents).toBe(30800 - 12000 - 3100);
    expect(p.netProfitCents).toBe(15700 - 1500);
    expect(p.marginPct).toBeCloseTo((14200 / 30800) * 100, 6);
    expect(p.profitPerHourCents).toBe(1420);
    expect(p.compPerHourCents).toBe(1000);
    expect(p.purchasesCents).toBe(30000);
    expect(p.complete).toBe(true);
    expect(p.notes.join(" ")).toMatch(/estimated/);
  });

  it("flags missing cost of goods and has no margin without revenue", () => {
    const p = profitOf(totals({ orders: { ...totals().orders, count: 2, merchandiseCents: 1000, cogsMissingCount: 2 } }));
    expect(p.complete).toBe(false);
    expect(p.notes.join(" ")).toMatch(/overstated/);
    expect(profitOf(totals()).marginPct).toBeNull();
    expect(profitOf(totals()).profitPerHourCents).toBeNull();
  });
});

describe("operating capital and the safe draw", () => {
  const ytd = profitOf(totals());

  it("limits the draw by cash after reserves and by protected capital, whichever is smaller", () => {
    // Cash $3,000; inventory at cost $1,000 → capital $4,000; protected $2,000 → headroom $2,000.
    // Cash side: $3,000 − $500 minimum = $2,500. Max = $2,000.
    const c = computeCapital({ position: position(), settings: DEFAULT_SETTINGS, ytd, ytdIncomeTaxPaidCents: 0, now: NOW });
    expect(c.blockers).toEqual([]);
    expect(c.netOperatingCapitalCents).toBe(400000);
    expect(c.purchasingPowerCents).toBe(250000);
    expect(c.capitalHeadroomCents).toBe(200000);
    expect(c.maxSafeDrawCents).toBe(200000);
    expect(c.inventoryCostMethod).toBe("reset_pool");
  });

  it("lets operating capital sit in inventory, but protects liquidity", () => {
    // $600 cash + $2,400 inventory at cost: capital is fine ($1,000 headroom), cash isn't ($100 after the floor).
    const pos = position({
      accounts: [{ ...position().accounts[0], availableCents: 60000 }],
      reset: { ...position().reset!, poolRemainingCents: 240000 },
    });
    const c = computeCapital({ position: pos, settings: DEFAULT_SETTINGS, ytd, ytdIncomeTaxPaidCents: 0, now: NOW });
    expect(c.capitalHeadroomCents).toBe(100000);
    expect(c.purchasingPowerCents).toBe(10000);
    expect(c.maxSafeDrawCents).toBe(10000);
  });

  it("never counts inventory market value, and counts each reserve once", () => {
    const pos = position({
      inventory: { ...position().inventory, retailCents: 9_999_999 },
      salesTax: { collectedCents: 5000, remittedCents: 1000 },
      payables: { openCents: 20000, dueSoonCents: 5000, count: 2 },
      storeCreditOutstandingCents: 3000,
      recurring: [{ id: "x", name: "Software", amountCents: 2000, cadence: "monthly", nextDueOn: "2026-06-20", expenseCategory: "software" }],
    });
    const profitable = profitOf(totals({ orders: { ...totals().orders, merchandiseCents: 100000, count: 1 } }));
    const c = computeCapital({ position: pos, settings: DEFAULT_SETTINGS, ytd: profitable, ytdIncomeTaxPaidCents: 5000, now: NOW });
    expect(c.salesTaxLiabilityCents).toBe(4000);
    expect(c.incomeTaxReserveCents).toBe(25000 - 5000);
    expect(c.recurringDueSoonCents).toBe(2000); // Jun 20 only; Jul 20 is past the 30-day look-ahead (Jul 12)
    // Cash: 300000 − 4000 − 20000 − 5000 − 2000 − 50000
    expect(c.purchasingPowerCents).toBe(219000);
    // Capital: 300000 + 100000 − (4000 + 20000 + 20000 + 3000)
    expect(c.netOperatingCapitalCents).toBe(353000);
    expect(c.maxSafeDrawCents).toBe(153000);
  });

  it("nets money already held in a tax-reserve account against the reserve", () => {
    const pos = position({
      accounts: [
        ...position().accounts,
        { id: "t", name: "Tax savings", kind: "reserve", provider: null, countsAsCash: false, availableCents: 15000, pendingCents: 0, asOf: NOW.toISOString(), source: "manual" },
      ],
    });
    const profitable = profitOf(totals({ orders: { ...totals().orders, merchandiseCents: 100000, count: 1 } }));
    const c = computeCapital({ position: pos, settings: DEFAULT_SETTINGS, ytd: profitable, ytdIncomeTaxPaidCents: 0, now: NOW });
    expect(c.incomeTaxReserveCents).toBe(25000);
    expect(c.incomeTaxUnfundedCents).toBe(10000);
    expect(c.reserveAccountsCents).toBe(15000);
  });

  it("withholds the recommendation when balances are missing or stale", () => {
    const stale = position({ accounts: [{ ...position().accounts[0], asOf: "2026-05-30T15:00:00Z" }] });
    expect(computeCapital({ position: stale, settings: DEFAULT_SETTINGS, ytd, ytdIncomeTaxPaidCents: 0, now: NOW }).blockers[0]).toMatch(/13 days old/);
    const missing = position({ accounts: [{ ...position().accounts[0], availableCents: null, asOf: null }] });
    expect(computeCapital({ position: missing, settings: DEFAULT_SETTINGS, ytd, ytdIncomeTaxPaidCents: 0, now: NOW }).blockers[0]).toMatch(/no balance/);
    expect(computeCapital({ position: position({ accounts: [] }), settings: DEFAULT_SETTINGS, ytd, ytdIncomeTaxPaidCents: 0, now: NOW }).blockers[0]).toMatch(
      /No cash account/,
    );
  });

  it("uses known item costs only (conservatively) without a reset", () => {
    const pos = position({ reset: null, inventory: { ...position().inventory, costedCostCents: 6129, uncostedLines: 892, lines: 902 } });
    const c = computeCapital({ position: pos, settings: DEFAULT_SETTINGS, ytd, ytdIncomeTaxPaidCents: 0, now: NOW });
    expect(c.inventoryCostMethod).toBe("item_costs_only");
    expect(c.inventoryCostCents).toBe(6129);
    expect(c.warnings.join(" ")).toMatch(/892 of 902/);
  });

  it("never recommends a negative draw and rounds down to whole dollars", () => {
    const poor = position({ accounts: [{ ...position().accounts[0], availableCents: 30000 }] });
    expect(computeCapital({ position: poor, settings: DEFAULT_SETTINGS, ytd, ytdIncomeTaxPaidCents: 0, now: NOW }).maxSafeDrawCents).toBe(0);
    const odd = position({ accounts: [{ ...position().accounts[0], availableCents: 112345 }], reset: { ...position().reset!, poolRemainingCents: 900000 } });
    expect(computeCapital({ position: odd, settings: DEFAULT_SETTINGS, ytd, ytdIncomeTaxPaidCents: 0, now: NOW }).maxSafeDrawCents).toBe(62300);
  });
});

describe("weekly payday", () => {
  const ytd = profitOf(totals());
  const week = totals({ time: { seconds: 12 * 3600, targetCents: 24000, byBucket: {}, byCategory: {}, pendingCount: 1, running: false } });

  it("recommends the lesser of the unpaid target and the safe maximum", () => {
    const capital = computeCapital({ position: position(), settings: DEFAULT_SETTINGS, ytd, ytdIncomeTaxPaidCents: 0, now: NOW });
    const r = buildPayday({
      period: payPeriodOf(new Date("2026-06-10T15:00:00Z"), 5),
      periodTotals: week,
      capital,
      cumulativeTargetCents: 34000,
      cumulativeHourlyDrawsCents: 0,
      alreadyDecided: null,
    });
    expect(r.unpaidTargetCents).toBe(34000);
    expect(r.carriedOverCents).toBe(10000);
    expect(r.recommendedCents).toBe(34000);
    expect(r.discretionaryRoomCents).toBe(200000 - 34000);
    expect(r.warnings.join(" ")).toMatch(/waiting for confirmation/);
  });

  it("caps at the safe maximum and reports the shortfall", () => {
    const pos = position({
      accounts: [{ ...position().accounts[0], availableCents: 60000 }],
      reset: { ...position().reset!, poolRemainingCents: 240000 },
    });
    const capital = computeCapital({ position: pos, settings: DEFAULT_SETTINGS, ytd, ytdIncomeTaxPaidCents: 0, now: NOW });
    const r = buildPayday({ period: payPeriodOf(NOW, 5), periodTotals: week, capital, cumulativeTargetCents: 24000, cumulativeHourlyDrawsCents: 0, alreadyDecided: null });
    expect(r.recommendedCents).toBe(10000);
    expect(r.shortfallCents).toBe(14000);
  });

  it("withholds when the data can't support a recommendation", () => {
    const capital = computeCapital({ position: position({ accounts: [] }), settings: DEFAULT_SETTINGS, ytd, ytdIncomeTaxPaidCents: 0, now: NOW });
    const r = buildPayday({ period: payPeriodOf(NOW, 5), periodTotals: week, capital, cumulativeTargetCents: 24000, cumulativeHourlyDrawsCents: 0, alreadyDecided: null });
    expect(r.recommendedCents).toBeNull();
    expect(r.retainedProfitCents).toBeNull();
    expect(r.blockers.length).toBeGreaterThan(0);
  });

  it("doesn't recommend paying what's already been paid", () => {
    const capital = computeCapital({ position: position(), settings: DEFAULT_SETTINGS, ytd, ytdIncomeTaxPaidCents: 0, now: NOW });
    const r = buildPayday({ period: payPeriodOf(NOW, 5), periodTotals: week, capital, cumulativeTargetCents: 24000, cumulativeHourlyDrawsCents: 30000, alreadyDecided: null });
    expect(r.unpaidTargetCents).toBe(0);
    expect(r.recommendedCents).toBe(0);
  });
});

describe("Chicago calendar", () => {
  it("finds midnight on both sides of daylight saving time", () => {
    expect(chicagoMidnight("2026-03-07").toISOString()).toBe("2026-03-07T06:00:00.000Z");
    expect(chicagoMidnight("2026-03-08").toISOString()).toBe("2026-03-08T06:00:00.000Z");
    expect(chicagoMidnight("2026-03-09").toISOString()).toBe("2026-03-09T05:00:00.000Z");
    expect(chicagoMidnight("2026-11-01").toISOString()).toBe("2026-11-01T05:00:00.000Z");
    expect(chicagoMidnight("2026-11-02").toISOString()).toBe("2026-11-02T06:00:00.000Z");
  });

  it("builds pay periods that match the database (Friday to Friday)", () => {
    const p = payPeriodOf(new Date("2026-03-11T17:00:00Z"), 5);
    expect(p.start).toBe("2026-03-06T06:00:00.000Z");
    expect(p.end).toBe("2026-03-13T05:00:00.000Z");
    expect(p.label).toBe("Mar 6 – Mar 12");
    // Late Thursday night in Chicago is still the old period, though it's Friday in UTC.
    expect(payPeriodOf(new Date("2026-03-13T04:30:00Z"), 5).end).toBe("2026-03-13T05:00:00.000Z");
    expect(previousPeriod(p, "week").start).toBe("2026-02-27T06:00:00.000Z");
  });

  it("builds months and quarters in local time", () => {
    expect(localDate(new Date("2026-01-01T03:00:00Z"))).toBe("2025-12-31");
    expect(monthOf(new Date("2026-12-31T23:00:00Z")).end).toBe("2027-01-01T06:00:00.000Z");
    expect(quarterOf(new Date("2026-05-15T12:00:00Z")).label).toBe("Q2 2026");
    expect(previousPeriod(monthOf(new Date("2026-03-15T12:00:00Z")), "month").startDate).toBe("2026-02-01");
    expect(addDays("2026-02-27", 2)).toBe("2026-03-01");
  });

  it("projects recurring bills by cadence", () => {
    expect(nextOccurrence("2026-01-31", "monthly")).toBe("2026-02-28");
    expect(nextOccurrence("2026-01-15", "quarterly")).toBe("2026-04-15");
    expect(recurringDueWithin([{ id: "1", name: "x", amountCents: 500, cadence: "weekly", nextDueOn: "2026-06-01", expenseCategory: "software" }], "2026-06-10", 14)).toEqual({
      totalCents: 2000,
      count: 4,
    });
  });
});

describe("settings", () => {
  it("round-trips through the database row", () => {
    expect(settingsFromRow(settingsToRow(DEFAULT_SETTINGS))).toEqual(DEFAULT_SETTINGS);
    expect(settingsFromRow({ protected_capital_cents: "250000", auto_track: false }).protectedCapitalCents).toBe(250000);
  });

  it("validates", () => {
    expect(validateSettings(DEFAULT_SETTINGS).ok).toBe(true);
    expect(DEFAULT_SETTINGS).toMatchObject({ inactivityMinutes: 30, autoTrack: true });
    expect(validateSettings({ ...DEFAULT_SETTINGS, allocRevenuePct: 80 })).toEqual({ ok: false, error: expect.stringMatching(/100%/) });
    expect(validateSettings({ ...DEFAULT_SETTINGS, hourlyTargetCents: 20.5 }).ok).toBe(false);
    expect(validateSettings({ ...DEFAULT_SETTINGS, inactivityMinutes: 0 }).ok).toBe(false);
    expect(validateSettings({ ...DEFAULT_SETTINGS, pageCategories: { inventory: "card_pricing" } }).ok).toBe(true);
    expect(validateSettings({ ...DEFAULT_SETTINGS, pageCategories: { "<x>": "card_pricing" } }).ok).toBe(false);
  });
});

describe("work detection", () => {
  it("maps admin pages to categories, with an open buying lead as the collection", () => {
    expect(detectWork("/admin_dashboard/scanning/abc")).toEqual({ page: "scanning", categoryKey: "card_scanning", collectionId: null });
    expect(detectWork("/admin_dashboard")).toMatchObject({ categoryKey: "business_management" });
    const id = "6f0e3c8a-1b2c-4d5e-8f90-123456789abc";
    expect(detectWork(`/admin_dashboard/buying-leads?submission=${id}`)).toEqual({ page: "buying-lead", categoryKey: "collection_evaluation", collectionId: id });
    expect(detectWork("/admin_dashboard/buying-leads?submission=not-a-uuid").collectionId).toBeNull();
    expect(detectWork("/admin_dashboard/business/money")).toMatchObject({ page: "business-money", categoryKey: "bookkeeping" });
    expect(detectWork("/admin_dashboard/business/expenses")).toMatchObject({ page: "business-expenses", categoryKey: "bookkeeping" });
    expect(bizSubsectionOf("/admin_dashboard/business/expenses")).toBe("expenses");
    expect(detectWork("/admin_dashboard/inventory", { inventory: "card_pricing" }).categoryKey).toBe("card_pricing");
    expect(bizSubsectionOf("/admin_dashboard/business/payday?x=1")).toBe("payday");
    expect(bizSubsectionOf("/admin_dashboard/business/nope")).toBe("overview");
  });
});

describe("CSV statements", () => {
  it("parses quoted CSV and messy money and dates", () => {
    expect(parseCsv('﻿Date,Description,Amount\r\n06/01/2026,"ADOBE, INC ""CC""",-12.99\n\n')).toEqual([
      ["Date", "Description", "Amount"],
      ["06/01/2026", 'ADOBE, INC "CC"', "-12.99"],
    ]);
    expect(parseMoney("$1,234.56")).toBe(123456);
    expect(parseMoney("(12.00)")).toBe(-1200);
    expect(parseMoney("-$5")).toBe(-500);
    expect(parseMoney("12.5")).toBe(1250);
    expect(parseMoney("40.00 DR")).toBe(-4000);
    expect(parseMoney("abc")).toBeNull();
    expect(parseMoney("1.234")).toBeNull();
    expect(parseDate("6/1/26")).toBe("2026-06-01");
    expect(parseDate("2026-06-01T10:00:00")).toBe("2026-06-01");
    expect(parseDate("Jun 1, 2026")).toBe("2026-06-01");
    expect(parseDate("1 Jun 2026")).toBe("2026-06-01");
    expect(parseDate("02/30/2026")).toBeNull();
  });

  it("maps columns and numbers identical lines so re-imports never duplicate", () => {
    const rows = parseCsv(
      "Posting Date,Description,Debit,Credit,Balance\n06/01/2026,USPS PO 123,4.50,,995.50\n06/01/2026,USPS PO 123,4.50,,991.00\n06/02/2026,STRIPE TRANSFER,,120.00,1111.00\n06/03/2026,bad,,,\n",
    );
    const m = guessMapping(rows[0]);
    expect(m).toMatchObject({ date: 0, description: 1, debit: 2, credit: 3, balance: 4 });
    const { lines, errors } = statementLines(rows, { date: 0, description: 1, debit: 2, credit: 3, balance: 4 }, true);
    expect(errors).toEqual(["Line 5: unreadable amount."]);
    expect(lines.map((l) => [l.postedOn, l.amountCents, l.occurrence, l.balanceCents])).toEqual([
      ["2026-06-01", -450, 1, 99550],
      ["2026-06-01", -450, 2, 99100],
      ["2026-06-02", 12000, 1, 111100],
    ]);
    expect(lineHashInput("acct", lines[0])).not.toBe(lineHashInput("acct", lines[1]));
    expect(lineHashInput("acct", lines[0])).toBe(lineHashInput("acct", { ...lines[0], description: "  usps   po 123 " }));
  });

  it("suggests categories, owner rules first, and checks direction", () => {
    expect(suggestFor("USPS PO 123", -450, [])).toMatchObject({ kind: "expense", expenseCategory: "postage" });
    expect(suggestFor("STRIPE TRANSFER", 12000, [])).toMatchObject({ kind: "transfer" });
    expect(suggestFor("WHATNOT PAYOUT", 5000, [])).toMatchObject({ kind: "external_sale", channel: "whatnot" });
    expect(suggestFor("CASEYS #3021 OMAHA", -4012, [])).toMatchObject({ kind: "expense", expenseCategory: "fuel" });
    expect(suggestFor("Random Diner", -2000, [])).toBeNull();
    expect(
      suggestFor("Random Diner", -2000, [
        { pattern: "random", kind: "expense", expenseCategory: "other", channel: null },
        { pattern: "random diner", kind: "owner_draw", expenseCategory: null, channel: null },
      ]),
    ).toMatchObject({ kind: "owner_draw" });
    expect(kindFitsDirection("expense", -100)).toBe(true);
    expect(kindFitsDirection("expense", 100)).toBe(false);
    expect(kindFitsDirection("owner_contribution", 100)).toBe(true);
    expect(kindFitsDirection("transfer", 100)).toBe(true);
  });
});

describe("goals, allocation and projections", () => {
  it("measures allocation and only advises on meaningful gaps", () => {
    const alloc = allocationOf({ revenue: 4 * 3600, development: 5 * 3600, admin: 3600 }, DEFAULT_SETTINGS);
    expect(alloc.map((a) => Math.round(a.pct ?? -1))).toEqual([40, 50, 10]);
    const advice = allocationAdvice(alloc);
    expect(advice).toHaveLength(2);
    expect(advice[0]).toMatch(/Only 40%/);
    expect(allocationAdvice(allocationOf({ development: 3600 }, DEFAULT_SETTINGS))).toEqual([]);
  });

  it("projects only with enough history, and never as a promise", () => {
    expect(projectWeekly([100, 200, 300])).toEqual({ sampleWeeks: 3, conservativeCents: null, expectedCents: null, optimisticCents: null });
    expect(projectWeekly([100, 400, 200, 300])).toEqual({ sampleWeeks: 4, conservativeCents: 175, expectedCents: 250, optimisticCents: 325 });
  });

  it("works out what's left of a household goal", () => {
    expect(goalProgress(25000, 10000, { marginPct: 25, profitPerHourCents: 1500 })).toEqual({
      goalCents: 25000,
      paidCents: 10000,
      pct: 40,
      remainingCents: 15000,
      salesNeededCents: 60000,
      hoursNeeded: 10,
    });
    expect(goalProgress(25000, 0, { marginPct: -5, profitPerHourCents: null })).toMatchObject({ salesNeededCents: null, hoursNeeded: null });
  });
});

describe("timer helpers", () => {
  const view: TimerView = {
    state: "running",
    entry: { id: "e", startedAt: "2026-06-12T15:00:00.000Z", categoryKey: "card_pricing", collectionId: null, projectId: null, note: null, source: "timer", rateCents: 2000 },
    pausedContext: null,
    pausedAt: null,
    lastActivityAt: "2026-06-12T15:10:00.000Z",
    notice: null,
    serverNow: "2026-06-12T15:20:00.000Z",
    pendingCount: 0,
    todaySeconds: 1200,
    todayTargetCents: 667,
  };

  it("counts elapsed time on the server's clock", () => {
    const now = new Date("2026-06-12T15:30:00.000Z").getTime();
    expect(runningSeconds(view, now, 0)).toBe(1800);
    expect(runningSeconds(view, now, 60_000)).toBe(1860);
    expect(runningSeconds({ ...view, state: "paused" }, now, 0)).toBe(0);
  });

  it("prices work at the job's own rate, else the default", () => {
    const cats = [
      { key: "order_fulfillment", rateCents: 1500 },
      { key: "card_pricing", rateCents: null },
    ];
    expect(jobRateCents(cats, "order_fulfillment", 2000)).toBe(1500);
    expect(jobRateCents(cats, "card_pricing", 2000)).toBe(2000);
    expect(jobRateCents(cats, "unknown", 2000)).toBe(2000);
    expect(jobRateCents(null, "order_fulfillment", 2000)).toBe(2000);
  });

  it("formats", () => {
    expect(hoursLabel(3 * 3600 + 25 * 60)).toBe("3h 25m");
    expect(hoursLabel(59)).toBe("1m");
    expect(earnedCents(5400, 2000)).toBe(3000);
    expect(numberify<{ a: number; b: { c: number[] } }>({ a: 1, b: { c: [2] } })).toEqual({ a: 1, b: { c: [2] } });
  });
});

describe("mileage", () => {
  // The IRS business rates, including 2026's mid-year change.
  const rates = [
    { effectiveFrom: "2025-01-01", centsPerMile: 70 },
    { effectiveFrom: "2026-07-01", centsPerMile: 76 },
    { effectiveFrom: "2026-01-01", centsPerMile: 72.5 },
  ];

  it("prices each trip at the rate in effect on its date", () => {
    expect(mileageRateAt(rates, "2024-12-31")).toBeNull();
    expect(mileageRateAt(rates, "2025-06-01")).toBe(70);
    expect(mileageRateAt(rates, "2026-06-30")).toBe(72.5);
    expect(mileageRateAt(rates, "2026-07-01")).toBe(76);
    expect(mileageRateAt(rates, "2027-03-01")).toBe(76); // until the 2027 rate is added
    expect(tripDeductionCents(42.3, 76)).toBe(3215); // $32.148 → $32.15
    expect(tripDeductionCents(0.1, 72.5)).toBe(7);
  });

  it("adds a year that spans a rate change exactly, rounding once", () => {
    const trips = [
      { tripOn: "2026-03-02", miles: 12.5 },
      { tripOn: "2026-06-30", miles: 0.3 },
      { tripOn: "2026-07-01", miles: 100 },
      { tripOn: "2026-12-09", miles: 33.3 },
      { tripOn: "2020-01-01", miles: 5 },
    ];
    const s = mileageSummary(trips, rates);
    // 12.8 mi × 72.5¢ = 928¢; 133.3 mi × 76¢ = 10,130.8¢ → 11,058.8¢ → $110.59
    expect(s).toEqual({
      trips: 5,
      miles: 151.1,
      deductionCents: 11059,
      unratedTrips: 1,
      byRate: [
        { centsPerMile: 72.5, miles: 12.8 },
        { centsPerMile: 76, miles: 133.3 },
      ],
    });
    // Floating point never creeps in: a thousand 0.1-mile trips are exactly 100 miles.
    expect(mileageSummary(Array.from({ length: 1000 }, () => ({ tripOn: "2026-08-01", miles: 0.1 })), rates)).toMatchObject({ miles: 100, deductionCents: 7600 });
  });

  it("reads typed miles to a tenth and refuses what isn't a trip", () => {
    expect(parseMiles("12")).toBe(12);
    expect(parseMiles(" 1,204.26 ")).toBe(1204.3);
    expect(parseMiles(42.25)).toBe(42.3);
    for (const bad of ["", "abc", 0, -3, 0.04, 2000.1, null, undefined]) expect(parseMiles(bad)).toBeNull();
  });

  it("exports a log a tax preparer can open, oldest first, safe from spreadsheet formulas", () => {
    const csv = mileageCsv(
      [
        { id: "b", tripOn: "2026-07-02", miles: 40, purpose: "=HYPERLINK(\"x\")", destination: "Lincoln, NE" },
        { id: "a", tripOn: "2026-06-01", miles: 10.5, purpose: 'Bought a "binder"', destination: null },
      ],
      rates,
    );
    expect(csv.split("\r\n")).toEqual([
      '"Date","Miles","Business purpose","Destination","Rate (cents per mile)","Deduction ($)"',
      '"2026-06-01",10.5,"Bought a ""binder""","",72.5,"7.61"',
      '"2026-07-02",40,"\'=HYPERLINK(""x"")","Lincoln, NE",76,"30.40"',
      '"Total",50.5,"","","","38.01"',
      "",
    ]);
  });
});
