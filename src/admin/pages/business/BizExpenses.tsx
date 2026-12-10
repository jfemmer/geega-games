import { useMemo, useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import { Modal } from "../../components/ui/Modal";
import { Icon, type IconName } from "../../components/ui/Icon";
import { Tabs } from "../../components/ui/Nav";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { useToast } from "../../hooks/useToast";
import { EXPENSE_CATEGORIES, expenseCategoryLabel, localDate, money, type ExpenseCategory, type Period } from "../../utils/business";
import { bizAction, useBizView } from "./bizApi";
import { Kpi, Meter, MoneyField } from "./BizBits";
import { BizMileage } from "./BizMileage";

// Expenses: everything the business spends — inventory (cards and product),
// gas, supplies, postage, software… Add one in a few taps; see this month and
// this year by category. Inventory is kept apart from expenses: it's what the
// cards cost, taken off profit when they sell (cost of goods), so it's never
// subtracted twice. Purchases recorded on Buying Leads show here read only.
// Saved as biz_transactions (kind expense / collection_purchase) through the
// same txn.save / txn.void actions the Money page uses.

interface ExpenseRow {
  id: string;
  occurred_on: string;
  kind: "expense" | "collection_purchase";
  amount_cents: number;
  expense_category: string | null;
  account_id: string | null;
  description: string | null;
  status: string;
  source: string;
}

interface Summary {
  period: Period;
  expensesCents: number;
  byCategory: Record<string, number>;
  inventoryCents: number;
  inventoryFromLeadsCents: number;
}

interface ExpensesData {
  month: Summary;
  year: Summary;
  expenses: ExpenseRow[];
  leadPurchases: { id: string; occurredOn: string; label: string; purchaseCents: number; costsCents: number }[];
  accounts: { id: string; name: string }[];
}

type PickKey = ExpenseCategory | "inventory";
interface Pick {
  key: PickKey;
  label: string;
  icon: IconName;
}

/** The one-tap choices, most common first. Everything else is under "More". */
const PICKS: Pick[] = [
  { key: "inventory", label: "Inventory", icon: "cards" },
  { key: "fuel", label: "Gas", icon: "truck" },
  { key: "shipping_supplies", label: "Shipping supplies", icon: "package" },
  { key: "postage", label: "Postage", icon: "mail" },
  { key: "supplies", label: "Supplies", icon: "box" },
  { key: "software", label: "Software", icon: "keyboard" },
  { key: "fees", label: "Fees", icon: "tag" },
  { key: "other", label: "Other", icon: "layers" },
];
const MORE = EXPENSE_CATEGORIES.filter(([k]) => !PICKS.some((p) => p.key === k));

const INVENTORY_LABEL = "Inventory (cards & product)";
const labelOf = (key: PickKey) => (key === "inventory" ? INVENTORY_LABEL : expenseCategoryLabel(key));
const pickOf = (row: Pick["key"] | null): Pick | undefined => PICKS.find((p) => p.key === row);
const keyOfRow = (row: ExpenseRow): PickKey => (row.kind === "collection_purchase" ? "inventory" : ((row.expense_category ?? "other") as ExpenseCategory));

const HINTS: Partial<Record<PickKey, string>> = {
  inventory:
    "Cards or product bought to sell. Counted as inventory, not an expense — it comes off profit when those cards sell. Bought through Buying Leads? It's already counted, so don't add it here.",
  fuel: "Gas for business driving. Deducting mileage for this car (Mileage tab)? Then don't log its gas too — the mileage rate already covers it. Also skip gas that's already in a buying lead's costs.",
};

const SHORT_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const shortDate = (ymd: string) => SHORT_DATE.format(new Date(`${ymd}T12:00:00Z`));

const MODES = [
  { key: "expenses", label: "Expenses" },
  { key: "mileage", label: "Mileage" },
] as const;

export function BizExpenses() {
  const [mode, setMode] = useState<(typeof MODES)[number]["key"]>("expenses");
  return (
    <div className="gg-biz-stack">
      <div className="gg-biz-subtabs">
        <Tabs items={MODES.map((m) => ({ key: m.key, label: m.label }))} active={mode} onChange={(k) => setMode(k as typeof mode)} ariaLabel="Expenses or mileage" />
      </div>
      {mode === "expenses" ? <ExpensesPanel /> : <BizMileage />}
    </div>
  );
}

function ExpensesPanel() {
  const { data, error, reload, setData } = useBizView<ExpensesData>("expenses");
  const [editing, setEditing] = useState<ExpenseRow | null>(null);
  const [removing, setRemoving] = useState<ExpenseRow | null>(null);

  if (error && !data) {
    return (
      <SectionCard title="Expenses">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Expenses">
        <TableSkeleton rows={6} cols={3} />
      </SectionCard>
    );
  }

  return (
    <div className="gg-biz-stack">
      <div className="gg-biz-kpis">
        <Kpi
          label={`Spent in ${data.month.period.label}`}
          value={money(data.month.expensesCents + data.month.inventoryCents)}
          caption={`${money(data.month.expensesCents)} expenses · ${money(data.month.inventoryCents)} inventory`}
          icon="dollar"
        />
        <Kpi
          label={`Spent in ${data.year.period.label}`}
          value={money(data.year.expensesCents + data.year.inventoryCents)}
          caption={`${money(data.year.expensesCents)} expenses · ${money(data.year.inventoryCents)} inventory`}
          icon="trends"
        />
      </div>

      <div className="gg-biz-two">
        <AddExpense data={data} onSaved={setData} />
        <Breakdown summary={data.month} />
      </div>

      <RecentList data={data} onEdit={setEditing} onRemove={setRemoving} />

      {editing && <EditModal data={data} row={editing} onClose={() => setEditing(null)} onSaved={setData} />}
      {removing && <RemoveModal row={removing} onClose={() => setRemoving(null)} onSaved={setData} />}
    </div>
  );
}

/* ------------------------------ add ------------------------------ */

function CategoryPicker({ value, onChange }: { value: PickKey; onChange: (k: PickKey) => void }) {
  const inMore = !pickOf(value);
  return (
    <div className="gg-biz-picks" role="radiogroup" aria-label="What was it for?">
      {PICKS.map((p) => (
        <button
          key={p.key}
          type="button"
          role="radio"
          aria-checked={value === p.key}
          className={`gg-biz-pick ${value === p.key ? "gg-biz-pick--on" : ""}`}
          onClick={() => onChange(p.key)}
        >
          <Icon name={p.icon} size={18} />
          <span>{p.label}</span>
        </button>
      ))}
      <select
        className={`gg-input gg-biz-pick-more ${inMore ? "gg-biz-pick--on" : ""}`}
        aria-label="More categories"
        value={inMore ? value : ""}
        onChange={(e) => e.target.value && onChange(e.target.value as ExpenseCategory)}
      >
        <option value="">More…</option>
        {MORE.map(([k, l]) => (
          <option key={k} value={k}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}

function bodyFor(key: PickKey, amount: number | null, occurredOn: string, description: string, accountId: string) {
  return {
    view: "expenses",
    kind: key === "inventory" ? "collection_purchase" : "expense",
    expenseCategory: key === "inventory" ? undefined : key,
    amountCents: amount,
    occurredOn,
    description,
    accountId: accountId || null,
  };
}

function AddExpense({ data, onSaved }: { data: ExpensesData; onSaved: (d: ExpensesData) => void }) {
  const toast = useToast();
  const [key, setKey] = useState<PickKey>("inventory");
  const [amount, setAmount] = useState<number | null>(null);
  const [occurredOn, setOccurredOn] = useState(localDate());
  const [description, setDescription] = useState("");
  const [accountId, setAccountId] = useState("");
  const [busy, setBusy] = useState(false);
  // Remounts the amount field so it clears after a save.
  const [round, setRound] = useState(0);

  async function save() {
    setBusy(true);
    try {
      onSaved(await bizAction<ExpensesData>("txn.save", bodyFor(key, amount, occurredOn, description, accountId)));
      toast.success(`Added ${money(amount)} · ${labelOf(key)}.`);
      setAmount(null);
      setDescription("");
      setRound((n) => n + 1);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard title="Add an expense">
      <div className="gg-biz-form">
        <span className="gg-field__label">What was it for?</span>
        <CategoryPicker value={key} onChange={setKey} />
        {HINTS[key] && <p className="gg-muted">{HINTS[key]}</p>}
        <div className="gg-form-grid">
          <MoneyField key={round} label="Amount" cents={amount} onChange={setAmount} required />
          <div className="gg-field">
            <label className="gg-field__label" htmlFor="biz-exp-date">
              Date
            </label>
            <input id="biz-exp-date" type="date" className="gg-input" value={occurredOn} max={localDate()} onChange={(e) => setOccurredOn(e.target.value)} />
          </div>
        </div>
        <label className="gg-field__label" htmlFor="biz-exp-desc">
          Where / what (optional)
        </label>
        <input
          id="biz-exp-desc"
          className="gg-input"
          value={description}
          maxLength={500}
          placeholder={key === "inventory" ? "e.g. Binder from the Omaha show" : key === "fuel" ? "e.g. Casey's — trip to Lincoln" : "e.g. Uline top loaders"}
          onChange={(e) => setDescription(e.target.value)}
        />
        {data.accounts.length > 1 && (
          <>
            <label className="gg-field__label" htmlFor="biz-exp-acct">
              Paid from (optional)
            </label>
            <select id="biz-exp-acct" className="gg-input" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">—</option>
              {data.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </>
        )}
        <Button variant="primary" icon="plus" loading={busy} disabled={amount == null || amount <= 0} onClick={() => void save()}>
          Add {amount != null && amount > 0 ? money(amount) : "expense"}
        </Button>
      </div>
    </SectionCard>
  );
}

/* ------------------------------ this month by category ------------------------------ */

function Breakdown({ summary }: { summary: Summary }) {
  const rows = useMemo(() => {
    const list: { key: string; label: string; cents: number }[] = Object.entries(summary.byCategory).map(([k, cents]) => ({
      key: k,
      label: expenseCategoryLabel(k),
      cents,
    }));
    if (summary.inventoryCents > 0) list.push({ key: "inventory", label: INVENTORY_LABEL, cents: summary.inventoryCents });
    return list.filter((r) => r.cents > 0).sort((a, b) => b.cents - a.cents);
  }, [summary]);
  const total = rows.reduce((s, r) => s + r.cents, 0);
  return (
    <SectionCard title={`Where it went · ${summary.period.label}`}>
      {rows.length === 0 ? (
        <p className="gg-muted">Nothing spent yet this month.</p>
      ) : (
        <ul className="gg-biz-breakdown">
          {rows.map((r) => (
            <li key={r.key}>
              <div className="gg-biz-breakdown__head">
                <span>{r.label}</span>
                <strong>{money(r.cents)}</strong>
              </div>
              <Meter pct={total > 0 ? (r.cents / total) * 100 : null} label={r.label} />
            </li>
          ))}
        </ul>
      )}
      {summary.inventoryFromLeadsCents > 0 && (
        <p className="gg-muted">Inventory includes {money(summary.inventoryFromLeadsCents)} bought through Buying Leads (purchase plus costs).</p>
      )}
    </SectionCard>
  );
}

/* ------------------------------ recent ------------------------------ */

type ListItem =
  | { type: "row"; date: string; row: ExpenseRow }
  | { type: "lead"; date: string; lead: ExpensesData["leadPurchases"][number] };

function RecentList({ data, onEdit, onRemove }: { data: ExpensesData; onEdit: (r: ExpenseRow) => void; onRemove: (r: ExpenseRow) => void }) {
  const items: ListItem[] = [
    ...data.expenses.map((row) => ({ type: "row" as const, date: row.occurred_on, row })),
    ...data.leadPurchases.map((lead) => ({ type: "lead" as const, date: lead.occurredOn, lead })),
  ].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  return (
    <SectionCard title="Last 90 days">
      {items.length === 0 ? (
        <p className="gg-muted">Nothing recorded in the last 90 days.</p>
      ) : (
        <ul className="gg-biz-explist">
          {items.map((item) => {
            if (item.type === "lead") {
              const l = item.lead;
              return (
                <li key={`lead-${l.id}`} className="gg-biz-exp">
                  <span className="gg-biz-exp__icon" aria-hidden="true">
                    <Icon name="cards" size={18} />
                  </span>
                  <div className="gg-biz-exp__main">
                    <span className="gg-biz-exp__what">Inventory</span>
                    <span className="gg-muted">
                      {shortDate(l.occurredOn)} · {l.label}
                      {l.costsCents > 0 ? ` · incl. ${money(l.costsCents)} costs` : ""}
                    </span>
                  </div>
                  <div className="gg-biz-exp__side">
                    <strong>{money(l.purchaseCents + l.costsCents)}</strong>
                    <Badge tone="neutral">Buying Lead</Badge>
                  </div>
                </li>
              );
            }
            const r = item.row;
            const key = keyOfRow(r);
            return (
              <li key={r.id} className="gg-biz-exp">
                <span className="gg-biz-exp__icon" aria-hidden="true">
                  <Icon name={pickOf(key)?.icon ?? "layers"} size={18} />
                </span>
                <div className="gg-biz-exp__main">
                  <span className="gg-biz-exp__what">{key === "inventory" ? "Inventory" : labelOf(key)}</span>
                  <span className="gg-muted">
                    {shortDate(r.occurred_on)}
                    {r.description ? ` · ${r.description}` : ""}
                  </span>
                </div>
                <div className="gg-biz-exp__side">
                  <strong>{money(r.amount_cents)}</strong>
                  <span className="gg-biz-exp__actions">
                    <Button size="sm" variant="ghost" onClick={() => onEdit(r)} aria-label={`Edit ${labelOf(key)} ${money(r.amount_cents)}`}>
                      Edit
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => onRemove(r)} aria-label={`Remove ${labelOf(key)} ${money(r.amount_cents)}`}>
                      Remove
                    </Button>
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </SectionCard>
  );
}

/* ------------------------------ edit / remove ------------------------------ */

function EditModal({ data, row, onClose, onSaved }: { data: ExpensesData; row: ExpenseRow; onClose: () => void; onSaved: (d: ExpensesData) => void }) {
  const toast = useToast();
  const [key, setKey] = useState<PickKey>(keyOfRow(row));
  const [amount, setAmount] = useState<number | null>(row.amount_cents);
  const [occurredOn, setOccurredOn] = useState(row.occurred_on);
  const [description, setDescription] = useState(row.description ?? "");
  const [accountId, setAccountId] = useState(row.account_id ?? "");
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      title="Edit expense"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={amount == null || amount <= 0}
            onClick={async () => {
              setBusy(true);
              try {
                onSaved(
                  await bizAction<ExpensesData>("txn.save", {
                    ...bodyFor(key, amount, occurredOn, description, accountId),
                    id: row.id,
                    status: row.status === "verified" ? "verified" : "manual",
                  }),
                );
                toast.success("Saved.");
                onClose();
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
      <div className="gg-biz-form">
        <span className="gg-field__label">What was it for?</span>
        <CategoryPicker value={key} onChange={setKey} />
        <div className="gg-form-grid">
          <MoneyField label="Amount" cents={amount} onChange={setAmount} required />
          <div className="gg-field">
            <label className="gg-field__label" htmlFor="biz-exp-edit-date">
              Date
            </label>
            <input id="biz-exp-edit-date" type="date" className="gg-input" value={occurredOn} max={localDate()} onChange={(e) => setOccurredOn(e.target.value)} />
          </div>
        </div>
        <label className="gg-field__label" htmlFor="biz-exp-edit-desc">
          Where / what
        </label>
        <input id="biz-exp-edit-desc" className="gg-input" value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
        {data.accounts.length > 0 && (
          <>
            <label className="gg-field__label" htmlFor="biz-exp-edit-acct">
              Paid from
            </label>
            <select id="biz-exp-edit-acct" className="gg-input" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">—</option>
              {data.accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </>
        )}
      </div>
    </Modal>
  );
}

function RemoveModal({ row, onClose, onSaved }: { row: ExpenseRow; onClose: () => void; onSaved: (d: ExpensesData) => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("Entered by mistake");
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      title={`Remove ${money(row.amount_cents)} · ${labelOf(keyOfRow(row))}?`}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={busy}
            disabled={!reason.trim()}
            onClick={async () => {
              setBusy(true);
              try {
                onSaved(await bizAction<ExpensesData>("txn.void", { view: "expenses", id: row.id, reason }));
                toast.success("Removed.");
                onClose();
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Couldn't remove it.");
              } finally {
                setBusy(false);
              }
            }}
          >
            Remove
          </Button>
        </>
      }
    >
      <p>It stops counting but stays in the audit trail.</p>
      <label className="gg-field__label" htmlFor="biz-exp-why">
        Why?
      </label>
      <input id="biz-exp-why" className="gg-input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
    </Modal>
  );
}
