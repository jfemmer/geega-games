// Business Days as the consignment agreement defines them: Monday to Friday,
// excluding U.S. federal holidays (as observed: one on a Saturday is observed
// the Friday before, one on a Sunday the Monday after), in Central Time.
// Used to tell a consignor, and staff, when a channel's listings come down
// (agreement Section 3.3: within 2 Business Days).
//
// Pure module: no React, browser or Supabase imports.

const TIME_ZONE = "America/Chicago";
const DAY_MS = 86_400_000;

const ymdFormat = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** The Central Time calendar date of an instant, as "YYYY-MM-DD". */
export function centralDate(ms: number): string {
  return ymdFormat.format(new Date(ms));
}

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** The nth (1-based) given weekday (0 = Sunday) of a month; n = -1 for the last. */
function nthWeekday(year: number, month: number, weekday: number, n: number): number {
  if (n > 0) {
    const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  }
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const last = new Date(Date.UTC(year, month - 1, lastDay)).getUTCDay();
  return lastDay - ((last - weekday + 7) % 7);
}

/** A fixed-date holiday, moved to the weekday it's observed on. */
function observed(year: number, month: number, day: number): string {
  const t = Date.UTC(year, month - 1, day);
  const dow = new Date(t).getUTCDay();
  const shifted = dow === 6 ? t - DAY_MS : dow === 0 ? t + DAY_MS : t;
  return new Date(shifted).toISOString().slice(0, 10);
}

const holidayCache = new Map<number, Set<string>>();

/** U.S. federal holidays observed in a year, as "YYYY-MM-DD". */
export function federalHolidays(year: number): Set<string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;
  const days = new Set<string>([
    observed(year, 1, 1), // New Year's Day
    iso(year, 1, nthWeekday(year, 1, 1, 3)), // Martin Luther King Jr. Day
    iso(year, 2, nthWeekday(year, 2, 1, 3)), // Washington's Birthday
    iso(year, 5, nthWeekday(year, 5, 1, -1)), // Memorial Day
    observed(year, 6, 19), // Juneteenth
    observed(year, 7, 4), // Independence Day
    iso(year, 9, nthWeekday(year, 9, 1, 1)), // Labor Day
    iso(year, 10, nthWeekday(year, 10, 1, 2)), // Columbus Day
    observed(year, 11, 11), // Veterans Day
    iso(year, 11, nthWeekday(year, 11, 4, 4)), // Thanksgiving
    observed(year, 12, 25), // Christmas
  ]);
  // New Year's Day on a Saturday is observed on Dec 31 of the year before.
  const nextNewYear = observed(year + 1, 1, 1);
  if (nextNewYear.startsWith(String(year))) days.add(nextNewYear);
  holidayCache.set(year, days);
  return days;
}

/** Whether a "YYYY-MM-DD" date is a Business Day. */
export function isBusinessDay(ymd: string): boolean {
  const [y, m, d] = ymd.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return dow !== 0 && dow !== 6 && !federalHolidays(y).has(ymd);
}

/**
 * The Central Time date `count` Business Days after the day of `fromMs`
 * ("YYYY-MM-DD"). The starting day itself doesn't count.
 */
export function addBusinessDays(fromMs: number, count: number): string {
  const [y, m, d] = centralDate(fromMs).split("-").map(Number);
  let t = Date.UTC(y, m - 1, d);
  let counted = 0;
  while (counted < count) {
    t += DAY_MS;
    if (isBusinessDay(new Date(t).toISOString().slice(0, 10))) counted += 1;
  }
  return new Date(t).toISOString().slice(0, 10);
}

/** "Friday, January 2" for a "YYYY-MM-DD" date. */
export function formatBusinessDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" });
}
