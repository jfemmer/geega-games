import { describe, expect, it } from "vitest";
import { addBusinessDays, centralDate, federalHolidays, formatBusinessDate, isBusinessDay } from "../src/store/lib/businessDays";

// Business Days as the consignment agreement defines them: weekdays, not
// U.S. federal holidays (as observed), in Central Time.

describe("federal holidays", () => {
  it("lists 2027's observed holidays", () => {
    expect([...federalHolidays(2027)].sort()).toEqual([
      "2027-01-01", // New Year's Day (Friday)
      "2027-01-18", // MLK Day
      "2027-02-15", // Washington's Birthday
      "2027-05-31", // Memorial Day
      "2027-06-18", // Juneteenth (Saturday, observed Friday)
      "2027-07-05", // Independence Day (Sunday, observed Monday)
      "2027-09-06", // Labor Day
      "2027-10-11", // Columbus Day
      "2027-11-11", // Veterans Day
      "2027-11-25", // Thanksgiving
      "2027-12-24", // Christmas (Saturday, observed Friday)
      "2027-12-31", // New Year's Day 2028 (Saturday, observed Friday)
    ]);
  });
});

describe("business days", () => {
  it("skips weekends and holidays", () => {
    expect(isBusinessDay("2027-01-01")).toBe(false);
    expect(isBusinessDay("2027-01-02")).toBe(false);
    expect(isBusinessDay("2027-01-04")).toBe(true);
  });

  it("counts from the Central Time day, not counting that day", () => {
    // 12:40 AM Thursday, Dec 31, 2026 in St. Louis (06:40 UTC).
    const at = Date.parse("2026-12-31T06:40:00Z");
    expect(centralDate(at)).toBe("2026-12-31");
    expect(addBusinessDays(at, 1)).toBe("2027-01-04");
    expect(addBusinessDays(at, 2)).toBe("2027-01-05");
    // 11 PM Monday in St. Louis is already Tuesday in UTC.
    expect(addBusinessDays(Date.parse("2027-03-09T04:00:00Z"), 2)).toBe("2027-03-10");
  });

  it("formats the date for people", () => {
    expect(formatBusinessDate("2027-01-05")).toBe("Tuesday, January 5");
  });
});
