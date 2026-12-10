import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeState, createFakeSupabase, fakeId, type FakeState } from "./helpers/fakeSupabase";
import { runBusinessJob, syncProcessorFees, type SyncDeps } from "../api/_lib/businessSync";
import type { Db } from "../api/_lib/businessData";

// The daily business job (api/_lib/businessSync.ts): verifies processing fees
// with Stripe and PayPal, snapshots the Stripe balance into an account it
// creates once, records every step in biz_automation_runs (failures
// included, never silently), and stays idempotent.

let state: FakeState;
let db: Db;

function stripeStub(fee = 59, net = 1941) {
  return {
    paymentIntents: {
      retrieve: vi.fn(async () => ({ latest_charge: { balance_transaction: { fee, net } } })),
    },
    balance: {
      retrieve: vi.fn(async () => ({
        available: [{ amount: 12345, currency: "usd" }, { amount: 999, currency: "eur" }],
        pending: [{ amount: 500, currency: "usd" }],
      })),
    },
  };
}

beforeEach(() => {
  state = createFakeState();
  for (const t of ["orders", "biz_order_fees", "biz_accounts", "biz_balance_snapshots", "biz_automation_runs", "biz_timer_state", "biz_timer_ops"]) state.tables[t] = [];
  state.unique.biz_order_fees = [{ columns: ["order_id"] }];
  state.tables.orders = [
    { id: fakeId(), payment_provider: "stripe", payment_reference: "pi_123", paid_at: new Date().toISOString() },
    { id: fakeId(), payment_provider: "paypal", payment_reference: "CAP-9", paid_at: new Date().toISOString() },
  ];
  state.rpc.biz_record_cogs = () => ({ data: { written: 2, skipped: 1 }, error: null });
  db = createFakeSupabase(state) as unknown as Db;
});

describe("processor sync", () => {
  it("verifies Stripe and PayPal fees and snapshots the Stripe balance", async () => {
    const stripe = stripeStub();
    const deps: SyncDeps = { stripe: () => stripe as never, paypalCapture: async () => ({ feeCents: 88, netCents: 2912 }) };
    const r = await syncProcessorFees(db, deps);
    expect(r).toMatchObject({ status: "ok", records: 2 });
    expect(stripe.paymentIntents.retrieve).toHaveBeenCalledWith("pi_123", { expand: ["latest_charge.balance_transaction"] });
    expect(state.tables.biz_order_fees.map((f) => [f.provider, f.fee_cents, f.net_cents]).sort()).toEqual([
      ["paypal", 88, 2912],
      ["stripe", 59, 1941],
    ]);
    expect(state.tables.biz_accounts).toEqual([expect.objectContaining({ name: "Stripe balance", provider: "stripe", counts_as_cash: true })]);
    expect(state.tables.biz_balance_snapshots[0]).toMatchObject({ available_cents: 12345, pending_cents: 500, source: "api" });

    // Again: no duplicate fees, and the same Stripe account.
    await syncProcessorFees(db, deps);
    expect(state.tables.biz_order_fees).toHaveLength(2);
    expect(state.tables.biz_accounts).toHaveLength(1);
  });

  it("leaves fees estimated (and says so) when nothing is configured", async () => {
    const r = await syncProcessorFees(db, { stripe: () => null, paypalCapture: null });
    expect(r.status).toBe("skipped");
    expect(r.message).toMatch(/aren't configured/);
    expect(state.tables.biz_order_fees).toHaveLength(0);
  });

  it("keeps going when one lookup fails, and reports it", async () => {
    const stripe = stripeStub();
    stripe.paymentIntents.retrieve.mockRejectedValueOnce(new Error("rate limited"));
    const r = await syncProcessorFees(db, { stripe: () => stripe as never, paypalCapture: async () => ({ feeCents: 88, netCents: 1 }) });
    expect(r.status).toBe("partial");
    expect(r.message).toMatch(/1 failed/);
    expect(state.tables.biz_order_fees).toHaveLength(1);
  });
});

describe("the daily job", () => {
  it("logs every step, including a failing one", async () => {
    const stripe = stripeStub();
    stripe.balance.retrieve.mockRejectedValueOnce(new Error("Stripe is down"));
    const results = await runBusinessJob(db, "schedule", { stripe: () => stripe as never, paypalCapture: null });
    expect(results.map((r) => [r.automation, r.status])).toEqual([
      ["processor_sync", "error"],
      ["cogs", "partial"],
      ["timers", "ok"],
      ["housekeeping", "ok"],
    ]);
    const runs = state.tables.biz_automation_runs;
    expect(runs.map((r) => r.automation)).toEqual(["processor_sync", "cogs", "timers", "housekeeping"]);
    expect(runs[0]).toMatchObject({ status: "error", message: "Stripe is down" });
    expect(runs.every((r) => r.finished_at)).toBe(true);
  });
});
