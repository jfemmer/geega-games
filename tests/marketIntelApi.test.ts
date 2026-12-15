import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { PGlite } from "@electric-sql/pglite";
import { createFakeState, createFakeSupabase, fakeResponse, type FakeState } from "./helpers/fakeSupabase";
import type { MiBlob, MiDb } from "../api/_lib/marketIntel";

// /api/admin/market-intel: owner only (staff get 403, customers 401/403),
// every page's view reads through the real database functions (PGlite),
// settings are validated and audited, and "Run now" runs the job. Also the
// cron endpoint: production cron only, plus an opt-in preview run that
// answers with counts and never card names.

let state: FakeState = createFakeState();
vi.mock("../api/_lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => createFakeSupabase(state) }));

const MIGRATION = ["20261209210000_market_intelligence.sql", "20261210180000_market_intel_results_sort.sql", "20261210200000_market_intel_review.sql", "20261215120000_market_intel_self_tuning.sql"]
  .map((f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), "utf8"))
  .join("\n");
let pg: PGlite;
const db: MiDb = {
  async rpc<T>(fn: string, p: Record<string, unknown>): Promise<T> {
    return (await pg.query<{ r: T }>(`select public.${fn}($1::jsonb) as r`, [JSON.stringify(p)])).rows[0].r;
  },
};
const files = new Map<string, Buffer>();
const blob: MiBlob = {
  get: async (path) => files.get(path) ?? null,
  put: async (path, data) => void files.set(path, Buffer.from(data)),
  list: async (folder) => [...files.keys()].filter((k) => k.startsWith(`${folder}/`)).map((k) => k.slice(folder.length + 1)),
  remove: async (paths) => paths.forEach((p) => files.delete(p)),
};
const runMock = vi.fn();
vi.mock("../api/_lib/marketIntel.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/_lib/marketIntel")>();
  return { ...actual, supabaseMiDb: () => db, supabaseBlob: () => blob, runMarketIntel: (...a: unknown[]) => runMock(...a) };
});

const { default: handler } = await import("../api/admin/market-intel.ts");
const { DEFAULT_TUNING, tuningKey } = await import("../src/admin/utils/marketIntel");
const { readChanges } = await import("../api/_lib/marketIntelReview");
const { variantById } = await import("../src/admin/utils/marketIntelReview");
const { default: cron } = await import("../api/market-intel/process.ts");

const OWNER = "owner-token";
const STAFF = "staff-token";
const CUSTOMER = "customer-token";

// oxlint-disable-next-line typescript/no-explicit-any
type Res = ReturnType<typeof fakeResponse> & { body: Record<string, any>; statusCode: number };

async function call(method: string, { body, query = {}, auth = OWNER }: { body?: Record<string, unknown>; query?: Record<string, string>; auth?: string | null } = {}) {
  const res = fakeResponse();
  await handler({ method, body, query, headers: auth ? { authorization: `Bearer ${auth}` } : {} } as never, res as never);
  return res as Res;
}

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users (id uuid primary key);
    create type public.card_condition as enum ('NM'); create type public.card_finish as enum ('nonfoil','foil');
    create type public.inventory_status as enum ('active');
    create table public.inventory_items (id uuid primary key default gen_random_uuid(), scryfall_id uuid, card_name text,
      set_code text, set_name text, collector_number text, image_url text, condition public.card_condition default 'NM',
      finish public.card_finish default 'nonfoil', quantity int, price_cents int, cost_cents int, status public.inventory_status default 'active');
  `);
  await pg.exec(MIGRATION);
  await pg.exec("insert into auth.users (id) values ('00000000-0000-4000-8000-0000000000a1')");
});
afterAll(() => pg?.close());

beforeEach(() => {
  state = createFakeState();
  state.sessions[OWNER] = { id: "00000000-0000-4000-8000-0000000000a1", email: "owner@geega.test", app_metadata: { role: "admin" } };
  state.sessions[STAFF] = { id: "00000000-0000-4000-8000-0000000000a2", email: "staff@geega.test", app_metadata: { role: "staff" } };
  state.sessions[CUSTOMER] = { id: "00000000-0000-4000-8000-0000000000a3", email: "c@x.test", app_metadata: { role: "customer" } };
  state.tables.admin_audit_log = [];
  runMock.mockReset();
});

describe("who can use it", () => {
  it("is owner only", async () => {
    expect((await call("GET", { auth: null })).statusCode).toBe(401);
    expect((await call("GET", { auth: CUSTOMER })).statusCode).toBe(403);
    const staff = await call("GET", { auth: STAFF });
    expect(staff.statusCode).toBe(403);
    expect(staff.body.message).toMatch(/store owner/);
    expect((await call("PUT", { auth: STAFF, body: { settings: {} } })).statusCode).toBe(403);
    expect((await call("POST", { auth: STAFF, body: { action: "run" } })).statusCode).toBe(403);
    expect(runMock).not.toHaveBeenCalled();
    expect((await call("DELETE")).statusCode).toBe(405);
  });
});

describe("views", () => {
  it("answers every page, empty before the first run", async () => {
    for (const view of ["overview", "predictions", "trends", "results", "inventory", "portfolio", "accuracy", "settings"]) {
      const res = await call("GET", { query: { view } });
      expect(res.statusCode, view).toBe(200);
    }
    const overview = await call("GET", { query: { view: "overview" } });
    expect(overview.body).toMatchObject({ priceDate: null, openModelPredictions: 0, runs: [], owned: { cards: 0 } });
    expect(overview.headers["cache-control"] ?? overview.headers["Cache-Control"]).toBe("private, no-store");
    const settings = await call("GET", { query: { view: "settings" } });
    expect(settings.body.settings).toMatchObject({ enabled: true, minPriceCents: 500, useTcgcsv: false, useCardKingdom: true });
  });

  it("results: takes a known sort and a search, and ignores anything else", async () => {
    const res = await call("GET", { query: { view: "results", sort: "gain", q: "  Sol Ring " } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ priceDate: null, total: 0, rows: [], filters: { strategy: "model", sort: "gain", q: "Sol Ring" } });
    const odd = await call("GET", { query: { view: "results", sort: "drop table", q: "" } });
    expect(odd.statusCode).toBe(200);
    expect(odd.body.filters.sort).toBe("newest");
    expect(odd.body.filters.q).toBeUndefined();
    const long = await call("GET", { query: { view: "results", q: "x".repeat(300) } });
    expect(long.body.filters.q).toHaveLength(100);
  });

  it("refuses an unknown view and a missing prediction", async () => {
    expect((await call("GET", { query: { view: "secrets" } })).statusCode).toBe(400);
    expect((await call("GET", { query: { view: "prediction" } })).statusCode).toBe(400);
    expect((await call("GET", { query: { view: "prediction", id: "999" } })).statusCode).toBe(404);
  });
});

describe("settings", () => {
  const valid = {
    enabled: true,
    minPriceCents: 1000,
    targetRisePct: 25,
    predictionsPerDay: 15,
    sellFeePct: 3,
    sellFeeFixedCents: 30,
    shipOutCents: 80,
    buyShipCents: 120,
    minMarginPct: 20,
    useCardKingdom: true,
    useTcgcsv: true,
  };

  it("saves valid settings and audits the change", async () => {
    const res = await call("PUT", { body: { settings: valid } });
    expect(res.statusCode).toBe(200);
    expect(res.body.settings).toEqual({ ...valid, autoTune: true, modelTuning: null });
    expect(state.tables.admin_audit_log).toHaveLength(1);
    expect(state.tables.admin_audit_log[0]).toMatchObject({ action: "market_intel.settings_changed", actor_role: "admin" });
    expect((state.tables.admin_audit_log[0].after as Record<string, unknown>).newModelVersion).toBe(true);
  });

  it("turns self-tuning off and back on (it's on by default)", async () => {
    expect((await call("GET", { query: { view: "settings" } })).body.settings.autoTune).toBe(true);
    const off = await call("PUT", { body: { settings: { ...valid, autoTune: false } } });
    expect(off.statusCode).toBe(200);
    expect(off.body.settings.autoTune).toBe(false);
    expect((await pg.query<{ a: boolean }>("select auto_tune a from public.mi_settings")).rows[0].a).toBe(false);
    expect((await call("PUT", { body: { settings: { ...valid, autoTune: "yes" } } })).statusCode).toBe(400);
    // A form that doesn't know about self-tuning (an older open tab) leaves it as it is.
    expect((await call("PUT", { body: { settings: valid } })).body.settings.autoTune).toBe(false);
    const on = await call("PUT", { body: { settings: { ...valid, autoTune: true } } });
    expect(on.body.settings.autoTune).toBe(true);
  });

  it("says so when the database can't save the self-tuning switch yet", async () => {
    // The site's code deployed before the migration: the rollback puts the database back as it was.
    const sql = (path: string) => readFileSync(new URL(`../supabase/${path}`, import.meta.url), "utf8");
    await pg.exec(sql("rollbacks/20261215120000_market_intel_self_tuning.down.sql"));
    try {
      const s = (await call("GET", { query: { view: "settings" } })).body.settings;
      expect(s.autoTune).toBe(false); // never acts before the database has the switch
      const res = await call("PUT", { body: { settings: { ...valid, autoTune: true } } });
      expect(res.statusCode).toBe(503);
      expect(res.body.message).toMatch(/database needs an update/);
      expect((await call("PUT", { body: { settings: { ...valid, autoTune: false, minMarginPct: 21 } } })).statusCode).toBe(200); // unchanged switch: fine
    } finally {
      await pg.exec(sql("migrations/20261215120000_market_intel_self_tuning.sql"));
    }
    expect((await call("GET", { query: { view: "settings" } })).body.settings.autoTune).toBe(true);
  });

  it("refuses invalid settings with a reason", async () => {
    const res = await call("PUT", { body: { settings: { ...valid, predictionsPerDay: 99 } } });
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(/Predictions per day/);
    expect(state.tables.admin_audit_log).toHaveLength(0);
  });
});

describe("run now", () => {
  it("runs the job and says what happened", async () => {
    runMock.mockResolvedValue({
      status: "completed",
      runId: 1,
      priceDate: "2026-12-09",
      historyDays: 9,
      predictions: { model: 12, momentum: 20, control: 12, recorded: 44, existing: 0 },
      evaluations: 0,
      exits: 0,
      sourcing: "completed",
    });
    const res = await call("POST", { body: { action: "run" } });
    expect(res.statusCode).toBe(200);
    expect(res.body.outcome).toEqual({ status: "completed", message: "Done. 12 predictions recorded, 0 checkpoints checked." });
    expect(runMock.mock.calls[0][0]).toMatchObject({ trigger: "manual" });
    expect(state.tables.admin_audit_log[0]).toMatchObject({ action: "market_intel.run", resource_id: "1" });
  });

  it("reports a failure without hiding the reason", async () => {
    runMock.mockRejectedValue(new Error("Scryfall's bulk data download failed (503)."));
    const res = await call("POST", { body: { action: "run" } });
    expect(res.statusCode).toBe(502);
    expect(res.body.message).toMatch(/503/);
    expect((await call("POST", { body: { action: "nope" } })).statusCode).toBe(400);
  });
});

describe("the cron endpoint", () => {
  const env = { ...process.env };
  afterAll(() => {
    process.env = env;
  });
  const hit = async (query: Record<string, string>, auth?: string) => {
    const res = fakeResponse();
    await cron({ method: "GET", query, headers: auth ? { authorization: auth } : {} } as never, res as never);
    return res as Res;
  };

  it("runs only for Vercel's scheduler on production", async () => {
    process.env.CRON_SECRET = "s3cret";
    process.env.VERCEL_ENV = "production";
    runMock.mockResolvedValue({ status: "skipped", reason: "already_done", priceDate: "2026-12-09" });
    expect((await hit({})).statusCode).toBe(401);
    expect((await hit({ preview: "run" })).statusCode).toBe(401);
    const ok = await hit({}, "Bearer s3cret");
    expect(ok.statusCode).toBe(200);
    expect(runMock.mock.calls.at(-1)?.[0]).toEqual({ trigger: "schedule" });
  });

  it("runs on a preview only when that branch opted in, and answers with counts only", async () => {
    process.env.VERCEL_ENV = "preview";
    delete process.env.MARKET_INTEL_PREVIEW_RUNS;
    expect((await hit({ preview: "run" })).statusCode).toBe(401);
    process.env.MARKET_INTEL_PREVIEW_RUNS = "1";
    runMock.mockResolvedValue({
      status: "completed",
      runId: 3,
      priceDate: "2026-12-09",
      historyDays: 9,
      predictions: { model: 2, momentum: 2, control: 2, recorded: 6, existing: 0 },
      evaluations: 0,
      exits: 0,
      sourcing: "completed",
    });
    const res = await hit({ preview: "run" });
    expect(res.statusCode).toBe(200);
    expect(runMock.mock.calls.at(-1)?.[0]).toEqual({ trigger: "preview" });
    expect(Object.keys(res.body).sort()).toEqual(["evaluations", "exits", "historyDays", "ok", "predictions", "priceDate", "sourcing", "status"]);
    // Without ?preview=run a preview is still skipped like any cron call.
    expect((await hit({}, "Bearer s3cret")).body).toMatchObject({ skipped: "not production" });
  });
});

describe("daily review", () => {
  const reportFor = (date: string, suggestion: boolean) =>
    gzipSync(
      Buffer.from(
        JSON.stringify({
          v: 1,
          date,
          generatedAt: `${date}T15:41:00.000Z`,
          targetPct: 20,
          perDay: 20,
          horizon: 14,
          days: 12,
          cards: 20_000,
          coverage: [],
          upcoming: [],
          groups: [],
          signals: [],
          calibration: [],
          variants: [],
          suggestion: suggestion
            ? {
                variant: "breadth_up",
                label: "More weight on other printings rising",
                description: "Doubles the points for other printings rising.",
                horizon: 14,
                days: 12,
                picks: 240,
                hits: 48,
                currentPicks: 240,
                currentHits: 12,
                pValue: 0.001,
                tuning: variantById("breadth_up")!.apply(DEFAULT_TUNING),
              }
            : null,
          current: { label: "Original model (heuristic-v1)", variant: null, adoptedAt: null, comparingSince: null },
          winners: [],
          misses: [],
          trend: [],
          lessons: ["A lesson."],
        }),
      ),
    );

  it("is empty before the first review, and can't adopt anything", async () => {
    const res = await call("GET", { query: { view: "review" } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ date: null, latest: null, dates: [], report: null, adopted: null });
    const adopt = await call("POST", { body: { action: "adopt", variant: "breadth_up", date: "2026-12-20" } });
    expect(adopt.statusCode).toBe(409);
    expect(state.tables.admin_audit_log).toHaveLength(0);
  });

  it("serves the latest review or a chosen one", async () => {
    files.set("market-intel/review/reports/2026-12-19.json.gz", reportFor("2026-12-19", true));
    files.set("market-intel/review/reports/2026-12-20.json.gz", reportFor("2026-12-20", true));
    const latest = await call("GET", { query: { view: "review" } });
    expect(latest.body).toMatchObject({ date: "2026-12-20", latest: "2026-12-20", dates: ["2026-12-20", "2026-12-19"] });
    expect(latest.body.report.suggestion.variant).toBe("breadth_up");
    expect((await call("GET", { query: { view: "review", date: "2026-12-19" } })).body.date).toBe("2026-12-19");
    expect((await call("GET", { query: { view: "review", date: "1999-01-01" } })).body.date).toBe("2026-12-20");
  });

  it("adopts only the latest review's proven suggestion, owner only", async () => {
    expect((await call("POST", { auth: STAFF, body: { action: "adopt", variant: "breadth_up", date: "2026-12-20" } })).statusCode).toBe(403);
    const stale = await call("POST", { body: { action: "adopt", variant: "breadth_up", date: "2026-12-19" } });
    expect(stale.statusCode).toBe(409);
    expect(stale.body.message).toMatch(/newer Daily Review/);
    expect((await call("POST", { body: { action: "adopt", variant: "early_up", date: "2026-12-20" } })).statusCode).toBe(409);
    expect(state.tables.admin_audit_log).toHaveLength(0);

    const res = await call("POST", { body: { action: "adopt", variant: "breadth_up", date: "2026-12-20" } });
    expect(res.statusCode).toBe(200);
    expect(res.body.outcome.message).toMatch(/^From the next run, the model uses: more weight on other printings rising/);
    expect(res.body.settings.modelTuning).toMatchObject({ variant: "breadth_up", reviewDate: "2026-12-20", evidence: { picks: 240, hits: 48 } });
    expect(res.body.settings.modelTuning.tuning).toEqual(variantById("breadth_up")!.apply(DEFAULT_TUNING));
    expect(state.tables.admin_audit_log[0]).toMatchObject({ action: "market_intel.model_adopted", actor_role: "admin" });
    const row = (await pg.query<{ w: Record<string, unknown> }>("select model_weights w from public.mi_settings")).rows[0];
    expect(row.w).toMatchObject({ variant: "breadth_up", previous: null, previousLabel: "Original model (heuristic-v1)" });
    expect((row.w.changes as string[])[0]).toBe("Other printings rising: 20 → 33 points");
    // Logged to the change history (what self-tuning reads, too).
    const changes = await readChanges(blob);
    expect(changes[0]).toMatchObject({ date: "2026-12-20", kind: "adopted", auto: false, variant: "breadth_up", horizon: 14, rate: 0.2, currentRate: 0.05 });
    expect(changes[0].fromKey).toBe(tuningKey(DEFAULT_TUNING));
    expect(changes[0].details![0]).toBe("Other printings rising: 20 → 33 points");
  });

  it("keeps adopted weights when the settings form is saved, and can go back to the original", async () => {
    const s = (await call("GET", { query: { view: "settings" } })).body.settings;
    const saved = await call("PUT", { body: { settings: { ...s, modelTuning: null, minMarginPct: 25 } } });
    expect(saved.statusCode).toBe(200);
    expect(saved.body.settings.modelTuning.variant).toBe("breadth_up");
    const reset = await call("POST", { body: { action: "reset_model" } });
    expect(reset.statusCode).toBe(200);
    expect(reset.body.settings.modelTuning).toBeNull();
    expect(state.tables.admin_audit_log.map((a) => a.action)).toEqual(["market_intel.settings_changed", "market_intel.model_reset"]);
    expect((await call("POST", { body: { action: "reset_model" } })).statusCode).toBe(409);
    // Self-tuning won't redo what the owner reset for 60 days.
    const [reset1] = await readChanges(blob);
    expect(reset1).toMatchObject({ kind: "reset", auto: false, toKey: tuningKey(DEFAULT_TUNING), fromKey: tuningKey(variantById("breadth_up")!.apply(DEFAULT_TUNING)) });
    expect(reset1.details![0]).toBe("Other printings rising: 33 → 20 points");
  });
});
