import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeState, createFakeSupabase, fakeId, fakeResponse, type FakeState } from "./helpers/fakeSupabase";

// PUT /api/admin/bulk-rates: bulk rates become public prices, so only the
// owner may set them, nothing half-set can be shown, and changes are audited.

let state: FakeState = createFakeState();
vi.mock("../api/_lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => createFakeSupabase(state) }));

const { default: handler } = await import("../api/admin/bulk-rates.ts");

async function call(body: Record<string, unknown>, auth: string | null = "owner", method = "PUT") {
  const res = fakeResponse();
  await handler({ method, body, headers: auth ? { authorization: `Bearer ${auth}` } : {} } as never, res as never);
  return res;
}

const good = {
  rates: [
    { category: "commons_uncommons", ratePerThousandCents: 400, active: true },
    { category: "rares", ratePerThousandCents: null, active: false },
  ],
  estimatorEnabled: true,
  minimumCards: 1000,
  shippingNote: "  Ask before shipping  ",
};

beforeEach(() => {
  state = createFakeState();
  state.sessions.owner = { id: fakeId(), email: "owner@geega-games.com", app_metadata: { role: "admin" } };
  state.sessions.staff = { id: fakeId(), email: "staff@geega-games.com", app_metadata: { role: "staff" } };
  state.tables.bulk_buy_rates = [];
  state.tables.bulk_buy_settings = [];
  state.tables.admin_audit_log = [];
});

describe("bulk rates", () => {
  it("only lets the owner change public prices", async () => {
    expect((await call(good, null)).statusCode).toBe(401);
    expect((await call(good, "staff")).statusCode).toBe(403);
    expect((await call(good, "owner", "POST")).statusCode).toBe(405);
    expect(state.tables.bulk_buy_rates).toHaveLength(0);
  });

  it("saves rates and settings, and audits it", async () => {
    expect((await call(good)).statusCode).toBe(200);
    expect(state.tables.bulk_buy_rates).toEqual(
      expect.arrayContaining([expect.objectContaining({ category: "commons_uncommons", rate_per_thousand_cents: 400, active: true })]),
    );
    expect(state.tables.bulk_buy_settings[0]).toMatchObject({
      estimator_enabled: true,
      minimum_cards: 1000,
      shipping_note: "Ask before shipping",
    });
    expect(state.tables.admin_audit_log[0]).toMatchObject({ action: "bulk.rates_changed" });
  });

  it.each([
    ["a rate shown before it's set", { ...good, rates: [{ category: "rares", ratePerThousandCents: null, active: true }] }],
    ["an estimate with no rates to use", { ...good, rates: [{ category: "rares", ratePerThousandCents: 400, active: false }] }],
    ["a free rate", { ...good, rates: [{ category: "rares", ratePerThousandCents: 0, active: true }] }],
    ["an unknown kind of bulk", { ...good, rates: [{ category: "pokemon", ratePerThousandCents: 400, active: true }] }],
    ["a fraction of a card", { ...good, minimumCards: 1.5 }],
    ["an essay", { ...good, shippingNote: "x".repeat(401) }],
  ])("refuses %s", async (_what, body) => {
    expect((await call(body)).statusCode).toBe(400);
    expect(state.tables.bulk_buy_rates).toHaveLength(0);
    expect(state.tables.bulk_buy_settings).toHaveLength(0);
  });
});
