import { useCallback, useEffect, useRef, useState } from "react";
import { adminFetch } from "../../repositories/apiClient";

// The owner-only /api/admin/business endpoint (api/admin/business.ts).
// Response shapes are built in api/_lib/businessData.ts from the types in
// src/admin/utils/business.ts.

export const BIZ_ENDPOINT = "/api/admin/business";

export function bizUrl(view: string, params: Record<string, string | number | undefined | null> = {}): string {
  const q = new URLSearchParams({ view });
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") q.set(k, String(v));
  return `${BIZ_ENDPOINT}?${q.toString()}`;
}

export function bizAction<T>(action: string, body: Record<string, unknown> = {}, opts: { notify?: boolean } = {}): Promise<T> {
  return adminFetch<T>(BIZ_ENDPOINT, { method: "POST", body: { action, ...body }, notify: opts.notify });
}

/**
 * Loads a view, again whenever its parameters change or reload() is called.
 * While a newer request is out, the last data stays on screen (loading is
 * true); a stale answer never overwrites a newer one.
 */
export function useBizView<T>(view: string, params: Record<string, string | number | undefined | null> = {}) {
  const key = bizUrl(view, params);
  const [nonce, setNonce] = useState(0);
  const want = `${key}#${nonce}`;
  const [state, setState] = useState<{ want: string; data: T | null; error: string | null }>({ want: "", data: null, error: null });
  const waiters = useRef<(() => void)[]>([]);

  useEffect(() => {
    let live = true;
    adminFetch<T>(key, { method: "GET" })
      .then(
        (data) => {
          if (live) setState({ want, data, error: null });
        },
        (err: unknown) => {
          if (live) setState((s) => ({ want, data: s.data, error: err instanceof Error ? err.message : "Could not load this page." }));
        },
      )
      .finally(() => {
        if (!live) return;
        const done = waiters.current;
        waiters.current = [];
        done.forEach((resolve) => resolve());
      });
    return () => {
      live = false;
    };
  }, [key, want]);

  const reload = useCallback(
    () =>
      new Promise<void>((resolve) => {
        waiters.current.push(resolve);
        setNonce((n) => n + 1);
      }),
    [],
  );
  const setData = useCallback((data: T) => setState((s) => ({ ...s, data })), []);

  return { data: state.data, setData, error: state.want === want ? state.error : null, loading: state.want !== want, reload };
}

/** Dollars typed by a person ("12", "12.5", "$1,200.00") → cents, or null. */
export function dollarsToCents(input: string): number | null {
  const s = input.trim().replace(/[$,\s]/g, "");
  if (!s) return null;
  if (!/^-?\d+(\.\d{0,2})?$/.test(s)) return null;
  const negative = s.startsWith("-");
  const [whole, frac = ""] = s.replace("-", "").split(".");
  const cents = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  return negative ? -cents : cents;
}

export function centsToDollars(cents: number | null | undefined): string {
  if (cents == null) return "";
  return (cents / 100).toFixed(2);
}

/** A datetime-local input value (Chicago wall time is what the owner types). */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** A datetime-local value typed as Chicago wall time → ISO instant (DST-safe). */
export function fromLocalInput(value: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number);
  for (const offset of [5, 6]) {
    const guess = new Date(Date.UTC(y, mo - 1, d, h + offset, mi));
    if (toLocalInput(guess.toISOString()) === value) return guess.toISOString();
  }
  return null;
}

const TIME_FMT = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });
const DAY_FMT = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric" });
export const timeOfDay = (iso: string | null) => (iso ? TIME_FMT.format(new Date(iso)) : "—");
export const dayLabel = (iso: string | null) => (iso ? DAY_FMT.format(new Date(iso)) : "—");
