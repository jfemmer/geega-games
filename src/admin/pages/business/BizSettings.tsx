import { useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { useToast } from "../../hooks/useToast";
import { BUCKET_LABELS, localDate, money, type BizCategory, type BizSettings, type Bucket, type Position } from "../../utils/business";
import { bizAction, dayLabel, useBizView } from "./bizApi";
import { MoneyField, Muted } from "./BizBits";

interface SettingsData {
  settings: BizSettings;
  updatedAt: string | null;
  categories: BizCategory[];
  resets: {
    id: string;
    reset_at: string;
    status: string;
    starting_cash_cents: number;
    starting_capital_cents: number;
    inventory_cost_basis_cents: number;
    liquidation_planned: boolean;
    expected_liquidation_cents: number | null;
    note: string | null;
    created_at: string;
  }[];
  accounts: { id: string; name: string; kind: string; counts_as_cash: boolean }[];
  inventory: Position["inventory"];
  reset: Position["reset"];
  rates: { effective_from: string; hourly_target_cents: number }[];
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function BizSettings({ onGo }: { onGo: (key: string) => void }) {
  const { data, error, reload, setData } = useBizView<SettingsData>("settings");
  if (error && !data) {
    return (
      <SectionCard title="Settings">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Settings">
        <TableSkeleton rows={6} cols={3} />
      </SectionCard>
    );
  }
  return (
    <div className="gg-biz-stack">
      <ResetCard data={data} setData={setData} onGo={onGo} />
      <SettingsForm key={data.updatedAt ?? "x"} data={data} setData={setData} />
      <CategoriesCard data={data} setData={setData} />
    </div>
  );
}

/* ------------------------------ targets ------------------------------ */

function SettingsForm({ data, setData }: { data: SettingsData; setData: (d: SettingsData) => void }) {
  const toast = useToast();
  const [s, setS] = useState<BizSettings>(data.settings);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof BizSettings>(k: K, v: BizSettings[K]) => setS((prev) => ({ ...prev, [k]: v }));
  const centsField = (k: keyof BizSettings, label: string, hint?: string) => (
    <MoneyField label={label} cents={s[k] as number} onChange={(v) => v != null && set(k, v as never)} hint={hint} />
  );
  const intField = (k: keyof BizSettings, label: string, opts: { min: number; max: number; suffix?: string; hint?: string; scale?: number }) => {
    const scale = opts.scale ?? 1;
    return (
      <div className="gg-field">
        <label className="gg-field__label" htmlFor={`biz-set-${k}`}>{label}</label>
        <div className="gg-biz-money">
          <input
            id={`biz-set-${k}`}
            className="gg-input"
            type="number"
            min={opts.min}
            max={opts.max}
            step={scale === 1 ? 1 : 0.01}
            value={(s[k] as number) / scale}
            onChange={(e) => set(k, Math.round(Number(e.target.value) * scale) as never)}
          />
          {opts.suffix && <span aria-hidden="true">{opts.suffix}</span>}
        </div>
        {opts.hint && <p className="gg-field__hint">{opts.hint}</p>}
      </div>
    );
  };
  const allocSum = s.allocRevenuePct + s.allocDevelopmentPct + s.allocAdminPct;

  async function save() {
    setBusy(true);
    try {
      setData(await bizAction<SettingsData>("settings.save", { settings: s }));
      toast.success("Settings saved.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard title="Targets and rules" action={<Button variant="primary" size="sm" loading={busy} disabled={allocSum !== 100} onClick={() => void save()}>Save</Button>}>
      <h3 className="gg-biz-subhead">Pay</h3>
      <div className="gg-form-grid">
        {centsField("hourlyTargetCents", "Target hourly pay", "A goal and performance measure — changing it never rewrites past weeks.")}
        <div className="gg-field">
          <label className="gg-field__label" htmlFor="biz-set-payday">Payday</label>
          <select id="biz-set-payday" className="gg-input" value={s.paydayWeekday} onChange={(e) => set("paydayWeekday", Number(e.target.value))}>
            {WEEKDAYS.map((d, i) => (
              <option key={d} value={i}>{d}</option>
            ))}
          </select>
          <p className="gg-field__hint">Each pay week runs payday to payday (Central time) and is reviewed on the next payday.</p>
        </div>
        {centsField("weeklyHouseholdGoalCents", "Weekly household goal")}
        {centsField("monthlyHouseholdGoalCents", "Monthly household goal")}
      </div>

      <h3 className="gg-biz-subhead">Protecting the business</h3>
      <div className="gg-form-grid">
        {centsField("protectedCapitalCents", "Protected operating capital", "Cash + inventory at cost, less what's owed. A draw never takes it below this.")}
        {centsField("minCashReserveCents", "Minimum cash reserve", "Always kept in the bank, whatever's in inventory.")}
        {centsField("purchaseFundTargetCents", "Collection purchase fund", "Extra cash kept free for buying collections (0 = none).")}
        {intField("taxReserveBps", "Estimated income-tax reserve", { min: 0, max: 60, suffix: "%", scale: 100, hint: "Of year-to-date net profit. An estimate for planning, not your actual tax bill." })}
        {intField("obligationsHorizonDays", "Look ahead for bills", { min: 7, max: 120, suffix: "days" })}
        {intField("balanceStaleDays", "Balances go out of date after", { min: 1, max: 60, suffix: "days", hint: "An older cash balance withholds the payday recommendation." })}
      </div>

      <h3 className="gg-biz-subhead">Time tracking</h3>
      <div className="gg-form-grid">
        {intField("inactivityMinutes", "Idle limit", { min: 1, max: 60, suffix: "min", hint: "No dashboard activity this long: time stops counting until you confirm it." })}
        {intField("maxOfflineHours", "Longest offline session", { min: 1, max: 16, suffix: "h", hint: "Offline timers longer than this hold the extra for confirmation." })}
        <label className="gg-check-inline">
          <input type="checkbox" checked={s.autoTrack} onChange={(e) => set("autoTrack", e.target.checked)} /> Track dashboard work automatically
        </label>
      </div>
      <div className="gg-form-grid">
        {intField("allocRevenuePct", "Revenue generation target", { min: 0, max: 100, suffix: "%" })}
        {intField("allocDevelopmentPct", "Business development target", { min: 0, max: 100, suffix: "%" })}
        {intField("allocAdminPct", "Administration target", { min: 0, max: 100, suffix: "%" })}
      </div>
      {allocSum !== 100 && <p className="gg-field__error">Allocation targets add up to {allocSum}% — they need to total 100%.</p>}
      {Object.keys(s.pageCategories).length > 0 && (
        <>
          <p className="gg-field__label">Remembered page categories</p>
          <ul className="gg-biz-list">
            {Object.entries(s.pageCategories).map(([page, cat]) => (
              <li key={page}>
                <span>
                  {page} → {data.categories.find((c) => c.key === cat)?.label ?? cat}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const next = { ...s.pageCategories };
                    delete next[page];
                    set("pageCategories", next);
                  }}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}

      <h3 className="gg-biz-subhead">Purchasing and fees</h3>
      <div className="gg-form-grid">
        {intField("minMarginBps", "Minimum profit margin", { min: 0, max: 90, suffix: "%", scale: 100, hint: "Margin = profit ÷ sale price (30% margin ≈ 43% markup)." })}
        {centsField("minHourlyProfitCents", "Minimum profit per hour of labor")}
        {intField("estFeeBps", "Estimated card fee (until verified)", { min: 0, max: 20, suffix: "%", scale: 100 })}
        {centsField("estFeeFixedCents", "Estimated fixed fee per payment")}
      </div>

      {data.rates.length > 1 && (
        <>
          <p className="gg-field__label">Hourly target history</p>
          <ul className="gg-biz-list">
            {data.rates.map((r) => (
              <li key={r.effective_from}>
                <span>{r.effective_from.startsWith("2000-") ? "Starting rate" : `From ${dayLabel(r.effective_from)}`}</span>
                <span>{money(r.hourly_target_cents)}/h</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </SectionCard>
  );
}

/* ------------------------------ categories ------------------------------ */

function CategoriesCard({ data, setData }: { data: SettingsData; setData: (d: SettingsData) => void }) {
  const toast = useToast();
  const [editing, setEditing] = useState<Partial<BizCategory> | null>(null);
  const [busy, setBusy] = useState(false);
  const groups: Record<Bucket, BizCategory[]> = { revenue: [], development: [], admin: [] };
  for (const c of data.categories) groups[c.bucket].push(c);
  return (
    <SectionCard title="Work categories" action={<Button size="sm" icon="plus" onClick={() => setEditing({ bucket: "revenue", tracking: "offline", active: true, label: "" })}>Add</Button>}>
      <p className="gg-muted">"Dashboard" categories stop counting after the idle limit; "offline" ones (sorting, driving, streaming, coding elsewhere) don't, but long sessions are held for confirmation.</p>
      <div className="gg-biz-three">
        {(Object.keys(groups) as Bucket[]).map((b) => (
          <div key={b}>
            <h3 className="gg-biz-subhead">{BUCKET_LABELS[b]}</h3>
            <ul className="gg-biz-list">
              {groups[b].map((c) => (
                <li key={c.key} className={c.active ? "" : "gg-biz-inactive"}>
                  <span>
                    {c.label} <Muted>{c.tracking}</Muted>
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(c)}>Edit</Button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <Modal
        open={editing != null}
        onClose={() => setEditing(null)}
        title={editing?.key ? "Edit category" : "Add category"}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!editing?.label?.trim()}
              onClick={async () => {
                if (!editing) return;
                setBusy(true);
                try {
                  setData(await bizAction<SettingsData>("category.save", { key: editing.key, label: editing.label, bucket: editing.bucket, tracking: editing.tracking, active: editing.active }));
                  toast.success("Saved.");
                  setEditing(null);
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Couldn't save.");
                } finally {
                  setBusy(false);
                }
              }}
            >
              Save
            </Button>
          </>
        }
      >
        {editing && (
          <div className="gg-biz-form">
            <label className="gg-field__label" htmlFor="biz-cat-label">Name</label>
            <input id="biz-cat-label" className="gg-input" value={editing.label ?? ""} maxLength={60} onChange={(e) => setEditing({ ...editing, label: e.target.value })} />
            <label className="gg-field__label" htmlFor="biz-cat-bucket">Group</label>
            <select id="biz-cat-bucket" className="gg-input" value={editing.bucket} onChange={(e) => setEditing({ ...editing, bucket: e.target.value as Bucket })}>
              {(Object.keys(BUCKET_LABELS) as Bucket[]).map((b) => (
                <option key={b} value={b}>{BUCKET_LABELS[b]}</option>
              ))}
            </select>
            <label className="gg-field__label" htmlFor="biz-cat-track">Tracking</label>
            <select id="biz-cat-track" className="gg-input" value={editing.tracking} onChange={(e) => setEditing({ ...editing, tracking: e.target.value as BizCategory["tracking"] })}>
              <option value="dashboard">Dashboard work (idle limit applies)</option>
              <option value="offline">Away from the dashboard</option>
            </select>
            <label className="gg-check-inline">
              <input type="checkbox" checked={editing.active !== false} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} /> Active
            </label>
          </div>
        )}
      </Modal>
    </SectionCard>
  );
}

/* ------------------------------ financial reset ------------------------------ */

function ResetCard({ data, setData, onGo }: { data: SettingsData; setData: (d: SettingsData) => void; onGo: (k: string) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const cashAccounts = data.accounts.filter((a) => a.counts_as_cash);
  const reserveAccounts = data.accounts.filter((a) => a.kind === "reserve");
  const s = data.settings;
  const [form, setForm] = useState({
    resetOn: localDate(),
    cashAccountId: cashAccounts[0]?.id ?? "",
    startingCashCents: null as number | null,
    startingCapitalCents: s.protectedCapitalCents as number | null,
    inventoryCostBasisCents: data.inventory.costedCostCents as number | null,
    obligationsCents: 0 as number | null,
    taxReserveCents: 0 as number | null,
    taxReserveAccountId: reserveAccounts[0]?.id ?? "",
    hourlyTargetCents: s.hourlyTargetCents as number | null,
    weeklyGoalCents: s.weeklyHouseholdGoalCents as number | null,
    monthlyGoalCents: s.monthlyHouseholdGoalCents as number | null,
    protectedCapitalCents: s.protectedCapitalCents as number | null,
    liquidationPlanned: false,
    expectedLiquidationCents: null as number | null,
    note: "",
  });
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));
  const ready =
    form.cashAccountId && form.startingCashCents != null && form.startingCapitalCents != null && form.inventoryCostBasisCents != null && form.hourlyTargetCents != null && form.weeklyGoalCents != null && form.monthlyGoalCents != null && form.protectedCapitalCents != null;

  return (
    <SectionCard title="Financial reset" action={<Button size="sm" variant={data.reset ? "secondary" : "primary"} onClick={() => setOpen(true)} disabled={cashAccounts.length === 0}>{data.reset ? "New reset" : "Set up"}</Button>}>
      {cashAccounts.length === 0 && (
        <p className="gg-biz-flag">
          Add your business bank account first (Money → Cash & capital).{" "}
          <Button size="sm" variant="ghost" onClick={() => onGo("money")}>Open Money</Button>
        </p>
      )}
      {data.reset ? (
        <p>
          Reporting restarted <strong>{dayLabel(data.reset.resetAt)}</strong> with {money(data.reset.startingCashCents)} cash, {money(data.reset.startingCapitalCents)} operating capital and {money(data.reset.inventoryCostBasisCents)} of inventory at cost.
          {data.reset.liquidationPlanned && " A liquidation is planned — record it as a Liquidation sale under Money once it has actually happened."}
        </p>
      ) : (
        <p>
          Sets a clean starting point — cash, operating capital and the cost of the inventory you still hold — without deleting anything. Pages then show performance since the reset; earlier history is kept.
          Right now only {data.inventory.lines - data.inventory.uncostedLines} of {data.inventory.lines} inventory lines have a cost ({money(data.inventory.costedCostCents)}), listed at {money(data.inventory.retailCents)} in total.
        </p>
      )}
      {data.resets.length > 0 && (
        <ul className="gg-biz-list">
          {data.resets.map((r) => (
            <li key={r.id}>
              <span>
                {dayLabel(r.reset_at)} <Muted>cash {money(r.starting_cash_cents)} · capital {money(r.starting_capital_cents)} · inventory {money(r.inventory_cost_basis_cents)}{r.note ? ` · ${r.note}` : ""}</Muted>
              </span>
              <Badge tone={r.status === "active" ? "success" : "neutral"}>{r.status}</Badge>
            </li>
          ))}
        </ul>
      )}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Financial reset"
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!ready}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await bizAction<{ settings: SettingsData }>("reset.apply", {
                    ...form,
                    taxReserveAccountId: form.taxReserveCents ? form.taxReserveAccountId || null : null,
                    expectedLiquidationCents: form.liquidationPlanned ? form.expectedLiquidationCents : null,
                  });
                  setData(res.settings);
                  toast.success("Financial reset saved. Nothing was deleted.");
                  setOpen(false);
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Couldn't save the reset.");
                } finally {
                  setBusy(false);
                }
              }}
            >
              Save reset
            </Button>
          </>
        }
      >
        <div className="gg-biz-form">
          <p className="gg-muted">Enter what's true on the reset date. Orders, transactions and time before it are kept and still show in all-time views.</p>
          <div className="gg-form-grid">
            <div>
              <label className="gg-field__label" htmlFor="biz-reset-date">Reset date</label>
              <input id="biz-reset-date" type="date" className="gg-input" value={form.resetOn} max={localDate()} onChange={(e) => set("resetOn", e.target.value)} />
            </div>
            <div>
              <label className="gg-field__label" htmlFor="biz-reset-acct">Cash account</label>
              <select id="biz-reset-acct" className="gg-input" value={form.cashAccountId} onChange={(e) => set("cashAccountId", e.target.value)}>
                {cashAccounts.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </div>
            <MoneyField label="Starting cleared cash" cents={form.startingCashCents} onChange={(v) => set("startingCashCents", v)} required hint="The account's balance on the reset date." />
            <MoneyField label="Starting operating capital" cents={form.startingCapitalCents} onChange={(v) => set("startingCapitalCents", v)} required hint="Cash + inventory at cost − what's owed. Growth is measured from here." />
            <MoneyField label="Remaining inventory cost basis" cents={form.inventoryCostBasisCents} onChange={(v) => set("inventoryCostBasisCents", v)} required hint="What you paid for the cards you still hold (0 if liquidated)." />
            <MoneyField label="Outstanding obligations" cents={form.obligationsCents} onChange={(v) => set("obligationsCents", v)} hint="Bills or balances still owed." />
            <MoneyField label="Tax already set aside" cents={form.taxReserveCents} onChange={(v) => set("taxReserveCents", v)} hint="Only money in a separate tax-reserve account." />
            {(form.taxReserveCents ?? 0) > 0 && (
              <div>
                <label className="gg-field__label" htmlFor="biz-reset-res">Tax-reserve account</label>
                <select id="biz-reset-res" className="gg-input" value={form.taxReserveAccountId} onChange={(e) => set("taxReserveAccountId", e.target.value)}>
                  <option value="">Choose (add one under Money first)</option>
                  {reserveAccounts.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
              </div>
            )}
            <MoneyField label="Protected operating capital target" cents={form.protectedCapitalCents} onChange={(v) => set("protectedCapitalCents", v)} required />
            <MoneyField label="Hourly pay target" cents={form.hourlyTargetCents} onChange={(v) => set("hourlyTargetCents", v)} required />
            <MoneyField label="Weekly household goal" cents={form.weeklyGoalCents} onChange={(v) => set("weeklyGoalCents", v)} required />
            <MoneyField label="Monthly household goal" cents={form.monthlyGoalCents} onChange={(v) => set("monthlyGoalCents", v)} required />
          </div>
          <label className="gg-check-inline">
            <input type="checkbox" checked={form.liquidationPlanned} onChange={(e) => set("liquidationPlanned", e.target.checked)} /> I plan to liquidate the existing inventory
          </label>
          {form.liquidationPlanned && (
            <MoneyField label="Expected proceeds (planning only)" cents={form.expectedLiquidationCents} onChange={(v) => set("expectedLiquidationCents", v)} hint="Nothing is recorded until it happens: then add it under Money as a Liquidation sale (with the cost of the cards), and any proceeds you take as a discretionary owner draw." />
          )}
          <label className="gg-field__label" htmlFor="biz-reset-note">Note</label>
          <input id="biz-reset-note" className="gg-input" value={form.note} maxLength={1000} onChange={(e) => set("note", e.target.value)} />
        </div>
      </Modal>
    </SectionCard>
  );
}
