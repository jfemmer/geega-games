import type Stripe from "stripe";
import { getStripe } from "./stripe.js";
import { optionalEnv } from "./env.js";
import { getPayPalCapture, isPayPalServerConfigured, payPalValueToCents } from "./paypal.js";
import { type Db, rows, rpc } from "./businessData.js";

// The business automations (daily from /api/business/process, or "Sync now"
// in the admin Money page). Each step is idempotent, records what it did in
// biz_automation_runs (so a failure is visible on the Money and Settings
// pages instead of failing silently), and never moves money:
//
//   processor_sync  verify each card order's processing fee with Stripe /
//                   PayPal, and snapshot the Stripe balance
//   cogs            record cost of goods sold for newly paid orders (frozen)
//   timers          settle forgotten timers (closed at the last activity,
//                   the rest held for confirmation)
//   housekeeping    prune old timer-action and run records

export type Trigger = "schedule" | "manual";

export interface StepResult {
  automation: string;
  status: "ok" | "partial" | "error" | "skipped";
  records: number;
  message: string;
}

export interface SyncDeps {
  stripe: () => Pick<Stripe, "paymentIntents" | "balance"> | null;
  paypalCapture: ((id: string) => Promise<{ feeCents: number | null; netCents: number | null }>) | null;
}

export function defaultDeps(): SyncDeps {
  return {
    stripe: () => (optionalEnv("STRIPE_SECRET_KEY") ? getStripe() : null),
    paypalCapture: isPayPalServerConfigured()
      ? async (id) => {
          const c = await getPayPalCapture(id);
          return {
            feeCents: payPalValueToCents(c.seller_receivable_breakdown?.paypal_fee?.value),
            netCents: payPalValueToCents(c.seller_receivable_breakdown?.net_amount?.value),
          };
        }
      : null,
  };
}

async function logged(db: Db, automation: string, trigger: Trigger, fn: () => Promise<Omit<StepResult, "automation">>): Promise<StepResult> {
  const { data: run } = await db.from("biz_automation_runs").insert({ automation, trigger }).select("id").single();
  let result: Omit<StepResult, "automation">;
  try {
    result = await fn();
  } catch (err) {
    console.error(`[business] ${automation} failed`, err);
    result = { status: "error", records: 0, message: err instanceof Error ? err.message.slice(0, 900) : "Unexpected error." };
  }
  if (run?.id) {
    await db
      .from("biz_automation_runs")
      .update({ status: result.status, records: result.records, message: result.message, finished_at: new Date().toISOString() })
      .eq("id", run.id);
  }
  return { automation, ...result };
}

/** Verifies processing fees for up to `limit` card orders paid in the last 120 days. */
export async function syncProcessorFees(db: Db, deps: SyncDeps, limit = 40): Promise<Omit<StepResult, "automation">> {
  const stripe = deps.stripe();
  const since = new Date(Date.now() - 120 * 86400000).toISOString();
  const orders = await rows<{ id: string; payment_provider: string; payment_reference: string | null; biz_order_fees: unknown }>(
    db
      .from("orders")
      .select("id, payment_provider, payment_reference, biz_order_fees(order_id)")
      .not("paid_at", "is", null)
      .gte("paid_at", since)
      .in("payment_provider", ["stripe", "paypal"])
      .not("payment_reference", "is", null)
      .order("paid_at", { ascending: false })
      .limit(500),
  );
  const todo = orders
    .filter((o) => {
      const f = o.biz_order_fees;
      return Array.isArray(f) ? f.length === 0 : f == null;
    })
    .slice(0, limit);

  let written = 0;
  let failed = 0;
  let unsupported = 0;
  for (const o of todo) {
    try {
      let fee: number | null = null;
      let net: number | null = null;
      if (o.payment_provider === "stripe" && stripe && o.payment_reference?.startsWith("pi_")) {
        const pi = await stripe.paymentIntents.retrieve(o.payment_reference, { expand: ["latest_charge.balance_transaction"] });
        const charge = pi.latest_charge as Stripe.Charge | string | null;
        const bt = charge && typeof charge === "object" ? (charge.balance_transaction as Stripe.BalanceTransaction | string | null) : null;
        if (bt && typeof bt === "object") {
          fee = bt.fee;
          net = bt.net;
        }
      } else if (o.payment_provider === "paypal" && deps.paypalCapture && o.payment_reference) {
        const r = await deps.paypalCapture(o.payment_reference);
        fee = r.feeCents;
        net = r.netCents;
      } else {
        unsupported += 1;
        continue;
      }
      if (fee == null) {
        // Not settled yet (Stripe adds the balance transaction a moment after the charge).
        continue;
      }
      const { error } = await db
        .from("biz_order_fees")
        .upsert({ order_id: o.id, provider: o.payment_provider, fee_cents: fee, net_cents: net, external_ref: o.payment_reference }, { onConflict: "order_id" });
      if (error) throw new Error(error.message);
      written += 1;
    } catch (err) {
      failed += 1;
      console.error("[business] fee lookup failed", o.id, err instanceof Error ? err.message : err);
    }
  }

  let balanceNote = "";
  if (stripe) {
    const balance = await stripe.balance.retrieve();
    const sum = (list: { amount: number; currency: string }[]) => list.filter((b) => b.currency === "usd").reduce((s, b) => s + b.amount, 0);
    let { data: account } = await db.from("biz_accounts").select("id").eq("provider", "stripe").maybeSingle();
    if (!account) {
      const created = await db
        .from("biz_accounts")
        .insert({ name: "Stripe balance", kind: "processor", provider: "stripe", counts_as_cash: true, sort: 20 })
        .select("id")
        .single();
      if (created.error) throw new Error(created.error.message);
      account = created.data;
    }
    const { error } = await db.from("biz_balance_snapshots").insert({
      account_id: account!.id,
      as_of: new Date().toISOString(),
      available_cents: sum(balance.available),
      pending_cents: Math.max(sum(balance.pending), 0),
      source: "api",
      note: "Stripe balance (automatic)",
    });
    if (error) throw new Error(error.message);
    balanceNote = " Stripe balance updated.";
  }

  const left = todo.length - written - failed - unsupported;
  return {
    status: failed > 0 ? "partial" : !stripe && !deps.paypalCapture ? "skipped" : "ok",
    records: written,
    message:
      !stripe && !deps.paypalCapture
        ? "Stripe and PayPal aren't configured, so fees stay estimated."
        : `${written} fee${written === 1 ? "" : "s"} verified${failed ? `, ${failed} failed (will retry)` : ""}${left > 0 ? `, ${left} not settled yet` : ""}.${balanceNote}`,
  };
}

export async function recordCogs(db: Db): Promise<Omit<StepResult, "automation">> {
  const r = await rpc<{ written: number; skipped: number }>(db, "biz_record_cogs", { p_limit: 500 });
  return {
    status: r.skipped > 0 ? "partial" : "ok",
    records: r.written,
    message: `${r.written} order${r.written === 1 ? "" : "s"} costed${r.skipped ? `; ${r.skipped} need an inventory cost basis (financial reset)` : ""}.`,
  };
}

export async function settleTimers(db: Db): Promise<Omit<StepResult, "automation"> & { notices: { userId: string; notice: string }[] }> {
  const running = await rows<{ user_id: string }>(db.from("biz_timer_state").select("user_id").in("state", ["running"]));
  const notices: { userId: string; notice: string }[] = [];
  for (const r of running) {
    const v = await rpc<{ state: string; notice: string | null }>(db, "biz_timer_op", { p_user: r.user_id, p_op: "state", p_args: {} });
    // A stopped packing timer can leave a paused one underneath, so "not running" rather than "idle".
    if (v.state !== "running" && v.notice) notices.push({ userId: r.user_id, notice: v.notice });
  }
  return {
    status: "ok",
    records: notices.length,
    message: notices.length ? `${notices.length} timer${notices.length === 1 ? "" : "s"} stopped (quiet packing or past the longest session).` : "No forgotten timers.",
    notices,
  };
}

export async function housekeeping(db: Db): Promise<Omit<StepResult, "automation">> {
  const opsCutoff = new Date(Date.now() - 30 * 86400000).toISOString();
  const runsCutoff = new Date(Date.now() - 180 * 86400000).toISOString();
  const a = await db.from("biz_timer_ops").delete({ count: "exact" }).lt("created_at", opsCutoff);
  const b = await db.from("biz_automation_runs").delete({ count: "exact" }).lt("started_at", runsCutoff);
  if (a.error || b.error) throw new Error((a.error ?? b.error)!.message);
  return { status: "ok", records: (a.count ?? 0) + (b.count ?? 0), message: "Old timer actions and run records pruned." };
}

export async function runBusinessJob(db: Db, trigger: Trigger, deps: SyncDeps = defaultDeps()): Promise<StepResult[]> {
  const out: StepResult[] = [];
  out.push(await logged(db, "processor_sync", trigger, () => syncProcessorFees(db, deps)));
  out.push(await logged(db, "cogs", trigger, () => recordCogs(db)));
  out.push(
    await logged(db, "timers", trigger, async () => {
      const r = await settleTimers(db);
      return { status: r.status, records: r.records, message: r.message };
    }),
  );
  if (trigger === "schedule") out.push(await logged(db, "housekeeping", trigger, () => housekeeping(db)));
  return out;
}
