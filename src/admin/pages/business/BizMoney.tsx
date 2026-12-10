import { useMemo, useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import { Modal } from "../../components/ui/Modal";
import { Tabs } from "../../components/ui/Nav";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { useToast } from "../../hooks/useToast";
import {
  EXPENSE_CATEGORIES,
  SALE_CHANNELS,
  TXN_KIND_LABELS,
  expenseCategoryLabel,
  guessMapping,
  kindFitsDirection,
  localDate,
  money,
  parseCsv,
  parseDate,
  parseMoney,
  statementLines,
  type BizSettings,
  type Capital,
  type CsvMapping,
  type Position,
  type StatementLine,
  type TxnKind,
} from "../../utils/business";
import { bizAction, dayLabel, useBizView } from "./bizApi";
import { Flags, MoneyField, Muted, StatusPill } from "./BizBits";

interface Txn {
  id: string;
  occurred_on: string;
  kind: TxnKind;
  amount_cents: number;
  tax_cents: number;
  fee_cents: number;
  shipping_cost_cents: number;
  cogs_cents: number | null;
  cogs_estimated: boolean;
  expense_category: string | null;
  channel: string | null;
  draw_kind: string | null;
  account_id: string | null;
  collection_id: string | null;
  project_id: string | null;
  counterparty: string | null;
  description: string | null;
  status: string;
  needs_review: boolean;
  review_reason: string | null;
  source: string;
  payday_id: string | null;
}

interface Line {
  id: string;
  posted_on: string;
  amount_cents: number;
  description: string;
  suggested_kind: string | null;
  suggested_category: string | null;
  suggestion_reason: string | null;
  account_id: string | null;
}

interface Account {
  id: string;
  name: string;
  kind: string;
  provider: string | null;
  counts_as_cash: boolean;
  active: boolean;
}

interface MoneyData {
  settings: BizSettings;
  position: Position;
  capital: Capital;
  transactions: Txn[];
  reviewLines: Line[];
  reviewTransactions: Txn[];
  recurring: { id: string; name: string; amount_cents: number; cadence: string; next_due_on: string; expense_category: string; active: boolean; account_id: string | null }[];
  obligations: { id: string; direction: string; description: string; amount_cents: number; due_on: string | null; status: string }[];
  rules: { id: string; pattern: string; kind: string; expense_category: string | null; channel: string | null }[];
  batches: { id: string; source: string; filename: string | null; rows_received: number; rows_imported: number; rows_duplicate: number; created_at: string; last_posted_on: string | null }[];
  accounts: Account[];
  sources: { key: string; label: string; status: string; lastSync: string | null; detail: string }[];
  runs: { automation: string; status: string; started_at: string; message: string | null; records: number }[];
}

const TABS = [
  { key: "cash", label: "Cash & capital" },
  { key: "review", label: "Review" },
  { key: "transactions", label: "Transactions" },
  { key: "import", label: "Import" },
  { key: "bills", label: "Bills" },
  { key: "sources", label: "Sources" },
] as const;

const KINDS: TxnKind[] = ["expense", "collection_purchase", "external_sale", "owner_draw", "owner_contribution", "refund_issued", "income_tax_payment", "sales_tax_remittance", "transfer"];

export function BizMoney() {
  const { data, error, reload, setData } = useBizView<MoneyData>("money");
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>("cash");

  if (error && !data) {
    return (
      <SectionCard title="Money">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Money">
        <TableSkeleton rows={6} cols={4} />
      </SectionCard>
    );
  }
  const reviewCount = data.reviewLines.length + data.reviewTransactions.length;

  return (
    <div className="gg-biz-stack">
      <div className="gg-biz-subtabs">
        <Tabs
          items={TABS.map((t) => ({ key: t.key, label: t.label, count: t.key === "review" && reviewCount > 0 ? reviewCount : undefined }))}
          active={tab}
          onChange={(k) => setTab(k as typeof tab)}
          ariaLabel="Money sections"
        />
      </div>
      {tab === "cash" && <CashTab data={data} setData={setData} />}
      {tab === "review" && <ReviewTab data={data} setData={setData} />}
      {tab === "transactions" && <TransactionsTab data={data} setData={setData} />}
      {tab === "import" && <ImportTab data={data} setData={setData} onImported={() => setTab("review")} />}
      {tab === "bills" && <BillsTab data={data} setData={setData} />}
      {tab === "sources" && <SourcesTab data={data} setData={setData} reload={reload} />}
    </div>
  );
}

type TabProps = { data: MoneyData; setData: (d: MoneyData) => void };

function useAct(setData: (d: MoneyData) => void) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function act(action: string, body: Record<string, unknown>, success?: string): Promise<boolean> {
    setBusy(true);
    try {
      const res = await bizAction<MoneyData & { money?: MoneyData }>(action, body);
      setData(res.money ?? res);
      if (success) toast.success(success);
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't work.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { act, busy };
}

/* ------------------------------ Cash & capital ------------------------------ */

function CashTab({ data, setData }: TabProps) {
  const { act, busy } = useAct(setData);
  const [editing, setEditing] = useState<string | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [pending, setPending] = useState<number | null>(0);
  const [newAccount, setNewAccount] = useState<{ name: string; kind: string } | null>(null);
  const c = data.capital;
  const [now] = useState(() => Date.now());

  return (
    <>
      <SectionCard title="Accounts" action={<Button size="sm" icon="plus" onClick={() => setNewAccount({ name: "", kind: "bank" })}>Add account</Button>}>
        {data.position.accounts.length === 0 ? (
          <p className="gg-muted">Add your business checking account (and any PayPal, Whatnot or cash you track) so payday knows how much cash there really is. The Stripe balance is added and updated automatically.</p>
        ) : (
          <ul className="gg-biz-accounts">
            {data.position.accounts.map((a) => {
              const age = a.asOf ? (now - new Date(a.asOf).getTime()) / 86400000 : null;
              const stale = age != null && age > data.settings.balanceStaleDays;
              return (
                <li key={a.id} className="gg-biz-account">
                  <div className="gg-biz-account__main">
                    <strong>{a.name}</strong>{" "}
                    <Muted>
                      {a.kind}
                      {a.kind === "reserve" ? " · tax reserve (not spendable)" : a.countsAsCash ? "" : " · not counted as cash"}
                    </Muted>
                    <div className="gg-muted">
                      {a.asOf ? `As of ${dayLabel(a.asOf)}${a.source === "api" ? " (automatic)" : a.source === "csv" ? " (statement)" : ""}` : "No balance yet"}{" "}
                      {stale && <Badge tone="warning">out of date</Badge>}
                    </div>
                  </div>
                  <div className="gg-biz-account__bal">
                    {a.availableCents == null ? "—" : money(a.availableCents)}
                    {(a.pendingCents ?? 0) > 0 && <div className="gg-muted">+{money(a.pendingCents)} pending</div>}
                  </div>
                  {a.provider !== "stripe" && (
                    <Button
                      size="sm"
                      variant={stale || a.asOf == null ? "primary" : "secondary"}
                      onClick={() => {
                        setEditing(a.id);
                        setBalance(a.availableCents);
                        setPending(a.pendingCents ?? 0);
                      }}
                    >
                      Update
                    </Button>
                  )}
                  {editing === a.id && (
                    <div className="gg-biz-inline-form">
                      <MoneyField label="Available now" cents={balance} onChange={setBalance} allowNegative />
                      <MoneyField label="Pending (not yet available)" cents={pending} onChange={setPending} />
                      <div className="gg-biz-row">
                        <Button
                          size="sm"
                          variant="primary"
                          loading={busy}
                          disabled={balance == null}
                          onClick={async () => {
                            if (await act("balance.add", { accountId: a.id, availableCents: balance, pendingCents: pending ?? 0 }, "Balance updated.")) setEditing(null);
                          }}
                        >
                          Save balance
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </SectionCard>

      <SectionCard title="Where the money is">
        <Flags blockers={c.blockers} warnings={c.warnings} />
        <dl className="gg-biz-dl">
          <div><dt>Cash available to spend (cleared)</dt><dd>{money(c.cashCents)}</dd></div>
          <div><dt>Pending payouts (not yet cash)</dt><dd>{money(c.pendingPayoutsCents)}</dd></div>
          <div><dt>Held in tax-reserve accounts</dt><dd>{money(c.reserveAccountsCents)}</dd></div>
          <div><dt>Capital tied up in inventory (at cost)</dt><dd>{money(c.inventoryCostCents)}<div className="gg-muted">{c.inventoryCostMethod === "reset_pool" ? "From the reset's cost basis, plus purchases, less cost of goods sold" : "Only cards with a recorded cost"}</div></dd></div>
          <div><dt>Estimated inventory value (list prices — not cash)</dt><dd>{money(c.inventoryRetailCents)}</dd></div>
          <div><dt>Owed to the business</dt><dd>{money(c.receivablesCents)}</dd></div>
          <div><dt>Sales tax collected, not yet paid</dt><dd>{money(c.salesTaxLiabilityCents)}</dd></div>
          <div><dt>Income-tax reserve (estimate)</dt><dd>{money(c.incomeTaxReserveCents)}<div className="gg-muted">{data.settings.taxReserveBps / 100}% of year-to-date profit, less estimated payments made — an estimate, not your actual tax bill</div></dd></div>
          <div><dt>Store credit owed to customers</dt><dd>{money(c.storeCreditCents)}</dd></div>
          <div><dt>Open bills</dt><dd>{money(c.payablesOpenCents)}</dd></div>
          <div><dt>Net operating capital</dt><dd><strong>{money(c.netOperatingCapitalCents)}</strong><div className="gg-muted">Target to protect: {money(c.protectedCapitalCents)}</div></dd></div>
          <div><dt>Purchasing power (free for collections)</dt><dd><strong>{money(c.purchasingPowerCents)}</strong></dd></div>
        </dl>
      </SectionCard>

      <Modal
        open={newAccount != null}
        onClose={() => setNewAccount(null)}
        title="Add an account"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setNewAccount(null)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!newAccount?.name.trim()}
              onClick={async () => {
                if (newAccount && (await act("account.save", { name: newAccount.name, kind: newAccount.kind, countsAsCash: newAccount.kind !== "reserve" && newAccount.kind !== "marketplace" }, "Account added."))) setNewAccount(null);
              }}
            >
              Add
            </Button>
          </>
        }
      >
        {newAccount && (
          <div className="gg-biz-form">
            <label className="gg-field__label" htmlFor="biz-acct-name">Name</label>
            <input id="biz-acct-name" className="gg-input" value={newAccount.name} maxLength={80} placeholder="Business checking" onChange={(e) => setNewAccount({ ...newAccount, name: e.target.value })} />
            <label className="gg-field__label" htmlFor="biz-acct-kind">Type</label>
            <select id="biz-acct-kind" className="gg-input" value={newAccount.kind} onChange={(e) => setNewAccount({ ...newAccount, kind: e.target.value })}>
              <option value="bank">Bank account (counts as cash)</option>
              <option value="processor">Payment processor balance (counts as cash)</option>
              <option value="cash">Cash on hand (counts as cash)</option>
              <option value="marketplace">Marketplace balance, e.g. Whatnot (pending, not cash)</option>
              <option value="reserve">Tax reserve savings (set aside, not spendable)</option>
              <option value="other">Other</option>
            </select>
          </div>
        )}
      </Modal>
    </>
  );
}

/* ------------------------------ Review ------------------------------ */

function ReviewTab({ data, setData }: TabProps) {
  const { act, busy } = useAct(setData);
  if (data.reviewLines.length === 0 && data.reviewTransactions.length === 0) {
    return (
      <SectionCard title="Review">
        <p className="gg-muted">Nothing to review. Imported statement lines that need a decision show up here — everything else is categorized and reconciled automatically.</p>
      </SectionCard>
    );
  }
  return (
    <>
      {data.reviewLines.length > 0 && (
        <SectionCard title={`Statement lines (${data.reviewLines.length})`}>
          <p className="gg-muted">Each line is matched to something already recorded, recorded as a new transaction, or ignored (transfers between your own accounts and processor payouts — those sales are already in your orders).</p>
          <ul className="gg-biz-lines">
            {data.reviewLines.map((l) => (
              <LineRow key={l.id} line={l} data={data} busy={busy} act={act} />
            ))}
          </ul>
        </SectionCard>
      )}
      {data.reviewTransactions.length > 0 && (
        <SectionCard title="Flagged transactions">
          <ul className="gg-biz-list">
            {data.reviewTransactions.map((t) => (
              <li key={t.id}>
                <span>
                  {t.occurred_on} · {TXN_KIND_LABELS[t.kind]} · {t.description ?? ""} <Muted>{t.review_reason}</Muted>
                </span>
                <span>{money(t.amount_cents)}</span>
              </li>
            ))}
          </ul>
        </SectionCard>
      )}
    </>
  );
}

function defaultPattern(description: string): string {
  const words = description.replace(/[^A-Za-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 1 && !/^\d+$/.test(w));
  return words.slice(0, 2).join(" ").toLowerCase();
}

function LineRow({ line, data, busy, act }: { line: Line; data: MoneyData; busy: boolean; act: (a: string, b: Record<string, unknown>, s?: string) => Promise<boolean> }) {
  const moneyIn = line.amount_cents > 0;
  const suggested = (line.suggested_kind && line.suggested_kind !== "ignore" ? line.suggested_kind : moneyIn ? "external_sale" : "expense") as TxnKind;
  const [kind, setKind] = useState<TxnKind>(kindFitsDirection(suggested, line.amount_cents) ? suggested : moneyIn ? "owner_contribution" : "expense");
  const [category, setCategory] = useState(line.suggested_kind === "expense" && line.suggested_category ? line.suggested_category : "other");
  const [channel, setChannel] = useState(line.suggested_kind === "external_sale" && line.suggested_category ? line.suggested_category : "other");
  const [drawKind, setDrawKind] = useState("hourly");
  const [remember, setRemember] = useState(false);
  const [pattern, setPattern] = useState(defaultPattern(line.description));
  const candidates = useMemo(() => {
    const day = new Date(`${line.posted_on}T12:00:00Z`).getTime();
    return data.transactions.filter(
      (t) => t.status !== "verified" && t.amount_cents === Math.abs(line.amount_cents) && Math.abs(new Date(`${t.occurred_on}T12:00:00Z`).getTime() - day) <= 6 * 86400000 && kindFitsDirection(t.kind, line.amount_cents),
    );
  }, [data.transactions, line]);
  const kinds = KINDS.filter((k) => kindFitsDirection(k, line.amount_cents));

  return (
    <li className="gg-biz-line">
      <div className="gg-biz-line__head">
        <span>
          <strong>{line.description}</strong>
          <div className="gg-muted">
            {line.posted_on}
            {line.suggestion_reason ? ` · Suggested: ${line.suggestion_reason}` : ""}
          </div>
        </span>
        <span className={moneyIn ? "gg-biz-in" : "gg-biz-out"}>{moneyIn ? "+" : "−"}{money(Math.abs(line.amount_cents))}</span>
      </div>
      {candidates.length > 0 && (
        <div className="gg-biz-row">
          <Muted>Matches:</Muted>
          {candidates.map((t) => (
            <Button key={t.id} size="sm" variant="secondary" disabled={busy} onClick={() => void act("line.resolve", { id: line.id, resolution: "match", matchType: "transaction", matchId: t.id }, "Matched and verified.")}>
              {TXN_KIND_LABELS[t.kind]} {t.occurred_on}
            </Button>
          ))}
        </div>
      )}
      <div className="gg-biz-line__form">
        <select className="gg-input" aria-label="What this is" value={kind} onChange={(e) => setKind(e.target.value as TxnKind)}>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {k === "transfer" ? "Transfer / payout (no effect)" : TXN_KIND_LABELS[k]}
            </option>
          ))}
        </select>
        {kind === "expense" && (
          <select className="gg-input" aria-label="Expense category" value={category} onChange={(e) => setCategory(e.target.value)}>
            {EXPENSE_CATEGORIES.map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
        )}
        {kind === "external_sale" && (
          <select className="gg-input" aria-label="Sales channel" value={channel} onChange={(e) => setChannel(e.target.value)}>
            {SALE_CHANNELS.map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
        )}
        {kind === "owner_draw" && (
          <select className="gg-input" aria-label="Kind of draw" value={drawKind} onChange={(e) => setDrawKind(e.target.value)}>
            <option value="hourly">Hourly-target pay</option>
            <option value="discretionary">Discretionary</option>
          </select>
        )}
      </div>
      <div className="gg-biz-row">
        <label className="gg-check-inline">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Remember for descriptions containing
        </label>
        <input className="gg-input gg-biz-pattern" aria-label="Matching text" value={pattern} maxLength={80} disabled={!remember} onChange={(e) => setPattern(e.target.value)} />
      </div>
      <div className="gg-biz-row">
        <Button
          size="sm"
          variant="primary"
          disabled={busy}
          onClick={() =>
            void act(
              "line.resolve",
              { id: line.id, resolution: "create", kind, expenseCategory: category, channel, drawKind, remember, pattern },
              kind === "transfer" ? "Marked as a transfer." : "Recorded.",
            )
          }
        >
          {kind === "transfer" ? "Mark as transfer" : "Record"}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act("line.resolve", { id: line.id, resolution: "ignore", remember, pattern }, "Ignored.")}>
          Ignore
        </Button>
      </div>
    </li>
  );
}

/* ------------------------------ Transactions ------------------------------ */

function TransactionsTab({ data, setData }: TabProps) {
  const { act, busy } = useAct(setData);
  const [editing, setEditing] = useState<Partial<Txn> | null>(null);
  const [voiding, setVoiding] = useState<Txn | null>(null);
  const [reason, setReason] = useState("");
  const account = (id: string | null) => data.accounts.find((a) => a.id === id)?.name;

  return (
    <SectionCard title="Transactions (last 90 days)" action={<Button size="sm" variant="primary" icon="plus" onClick={() => setEditing({ kind: "expense", occurred_on: localDate(), expense_category: "supplies" })}>Add</Button>}>
      <p className="gg-muted">Website and register sales come straight from your orders and aren't entered here. Record everything else: expenses, collection buys without a buying lead, other-channel sales, owner draws and contributions, and tax payments.</p>
      {data.transactions.length === 0 ? (
        <p className="gg-muted">Nothing recorded in the last 90 days.</p>
      ) : (
        <div className="gg-table-wrap">
          <table className="gg-table gg-biz-table">
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">What</th>
                <th scope="col" className="gg-right">Amount</th>
                <th scope="col">Status</th>
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {data.transactions.map((t) => (
                <tr key={t.id}>
                  <td>{t.occurred_on}</td>
                  <td>
                    {TXN_KIND_LABELS[t.kind]}
                    {t.kind === "expense" && ` · ${expenseCategoryLabel(t.expense_category)}`}
                    {t.kind === "external_sale" && t.channel && ` · ${SALE_CHANNELS.find(([k]) => k === t.channel)?.[1] ?? t.channel}`}
                    {t.kind === "owner_draw" && t.draw_kind && ` · ${t.draw_kind}`}
                    <div className="gg-muted">{[t.description, account(t.account_id), t.kind === "external_sale" && t.fee_cents ? `fees ${money(t.fee_cents)}` : null, t.cogs_cents != null ? `cost ${money(t.cogs_cents)}${t.cogs_estimated ? " (est.)" : ""}` : null].filter(Boolean).join(" · ")}</div>
                  </td>
                  <td className={`gg-right ${["external_sale", "owner_contribution"].includes(t.kind) ? "gg-biz-in" : "gg-biz-out"}`}>{money(t.amount_cents)}</td>
                  <td><StatusPill status={t.status} /></td>
                  <td className="gg-right gg-biz-actions">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(t)}>Edit</Button>
                    <Button size="sm" variant="ghost" onClick={() => { setVoiding(t); setReason(""); }}>Void</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <TxnModal data={data} initial={editing} busy={busy} onClose={() => setEditing(null)} onSave={async (body) => { if (await act("txn.save", body, "Saved.")) setEditing(null); }} />}
      <Modal
        open={voiding != null}
        onClose={() => setVoiding(null)}
        title="Void this transaction?"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setVoiding(null)}>Cancel</Button>
            <Button variant="danger" loading={busy} disabled={!reason.trim()} onClick={async () => { if (voiding && (await act("txn.void", { id: voiding.id, reason }, "Voided."))) setVoiding(null); }}>
              Void
            </Button>
          </>
        }
      >
        <p>It stays in the audit trail but stops counting.{voiding?.payday_id ? " Its payday goes back to approved (not paid)." : ""}</p>
        <label className="gg-field__label" htmlFor="biz-void-reason">Why?</label>
        <input id="biz-void-reason" className="gg-input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      </Modal>
    </SectionCard>
  );
}

function TxnModal({ data, initial, busy, onClose, onSave }: { data: MoneyData; initial: Partial<Txn>; busy: boolean; onClose: () => void; onSave: (b: Record<string, unknown>) => void }) {
  const [kind, setKind] = useState<TxnKind>(initial.kind ?? "expense");
  const [occurredOn, setOccurredOn] = useState(initial.occurred_on ?? localDate());
  const [amount, setAmount] = useState<number | null>(initial.amount_cents ?? null);
  const [tax, setTax] = useState<number | null>(initial.tax_cents ?? 0);
  const [fee, setFee] = useState<number | null>(initial.fee_cents ?? 0);
  const [ship, setShip] = useState<number | null>(initial.shipping_cost_cents ?? 0);
  const [cogs, setCogs] = useState<number | null>(initial.cogs_estimated ? null : (initial.cogs_cents ?? null));
  const [category, setCategory] = useState(initial.expense_category ?? "supplies");
  const [channel, setChannel] = useState(initial.channel ?? "whatnot");
  const [drawKind, setDrawKind] = useState(initial.draw_kind ?? "hourly");
  const [accountId, setAccountId] = useState(initial.account_id ?? "");
  const [description, setDescription] = useState(initial.description ?? "");
  return (
    <Modal
      open
      onClose={onClose}
      title={initial.id ? "Edit transaction" : "Add transaction"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={amount == null || amount <= 0}
            onClick={() =>
              onSave({
                id: initial.id,
                kind,
                occurredOn,
                amountCents: amount,
                taxCents: tax ?? 0,
                feeCents: fee ?? 0,
                shippingCostCents: ship ?? 0,
                cogsCents: cogs,
                expenseCategory: category,
                channel,
                drawKind,
                accountId: accountId || null,
                description,
                status: initial.status === "verified" ? "verified" : "manual",
              })
            }
          >
            Save
          </Button>
        </>
      }
    >
      <div className="gg-biz-form">
        <div className="gg-form-grid">
          <div>
            <label className="gg-field__label" htmlFor="biz-txn-kind">What is it?</label>
            <select id="biz-txn-kind" className="gg-input" value={kind} onChange={(e) => setKind(e.target.value as TxnKind)}>
              {KINDS.map((k) => (
                <option key={k} value={k}>{TXN_KIND_LABELS[k]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="gg-field__label" htmlFor="biz-txn-date">Date</label>
            <input id="biz-txn-date" type="date" className="gg-input" value={occurredOn} max={localDate()} onChange={(e) => setOccurredOn(e.target.value)} />
          </div>
        </div>
        <MoneyField label={kind === "external_sale" ? "Sale amount (before tax)" : "Amount"} cents={amount} onChange={setAmount} required />
        {kind === "expense" && (
          <>
            <label className="gg-field__label" htmlFor="biz-txn-cat">Category</label>
            <select id="biz-txn-cat" className="gg-input" value={category} onChange={(e) => setCategory(e.target.value)}>
              {EXPENSE_CATEGORIES.map(([k, l]) => (
                <option key={k} value={k}>{l}</option>
              ))}
            </select>
          </>
        )}
        {kind === "external_sale" && (
          <>
            <label className="gg-field__label" htmlFor="biz-txn-ch">Channel</label>
            <select id="biz-txn-ch" className="gg-input" value={channel} onChange={(e) => setChannel(e.target.value)}>
              {SALE_CHANNELS.map(([k, l]) => (
                <option key={k} value={k}>{l}</option>
              ))}
            </select>
            <div className="gg-form-grid">
              <MoneyField label="Sales tax collected" cents={tax} onChange={setTax} />
              <MoneyField label="Fees withheld" cents={fee} onChange={setFee} />
              <MoneyField label="Postage paid" cents={ship} onChange={setShip} />
              <MoneyField label="Cost of the cards (if known)" cents={cogs} onChange={setCogs} hint="Leave empty to estimate from the inventory cost ratio." />
            </div>
          </>
        )}
        {kind === "owner_draw" && (
          <>
            <label className="gg-field__label" htmlFor="biz-txn-draw">Kind of draw</label>
            <select id="biz-txn-draw" className="gg-input" value={drawKind} onChange={(e) => setDrawKind(e.target.value)}>
              <option value="hourly">Hourly-target pay</option>
              <option value="discretionary">Discretionary (beyond the hourly target)</option>
            </select>
          </>
        )}
        <label className="gg-field__label" htmlFor="biz-txn-acct">Account</label>
        <select id="biz-txn-acct" className="gg-input" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
          <option value="">—</option>
          {data.accounts.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
        <label className="gg-field__label" htmlFor="biz-txn-desc">Description</label>
        <input id="biz-txn-desc" className="gg-input" value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
        {kind === "owner_draw" && <p className="gg-muted">An owner draw is money paid to you. It's never a business expense.</p>}
        {kind === "collection_purchase" && <p className="gg-muted">For cards bought without a buying lead. Purchases through Buying Leads are counted from the lead's purchase amount — don't enter those twice.</p>}
      </div>
    </Modal>
  );
}

/* ------------------------------ Import ------------------------------ */

type ImportMode = "statement" | "sales";
interface SalesMapping {
  date: number;
  gross: number;
  ref?: number;
  fee?: number;
  shipping?: number;
  tax?: number;
  description?: number;
}

function ImportTab({ data, setData, onImported }: TabProps & { onImported: () => void }) {
  const toast = useToast();
  const { busy } = useAct(setData);
  const [mode, setMode] = useState<ImportMode>("statement");
  const [rows, setRows] = useState<string[][] | null>(null);
  const [filename, setFilename] = useState("");
  const [hasHeader, setHasHeader] = useState(true);
  const [accountId, setAccountId] = useState(data.accounts.find((a) => a.kind === "bank")?.id ?? data.accounts[0]?.id ?? "");
  const [mapping, setMapping] = useState<Partial<CsvMapping>>({});
  const [sales, setSales] = useState<Partial<SalesMapping>>({});
  const [channel, setChannel] = useState("whatnot");
  const [sending, setSending] = useState(false);
  const header = rows?.[0] ?? [];

  async function onFile(file: File) {
    if (file.size > 3_000_000) return toast.error("That file is too large (3 MB max). Export a shorter date range.");
    const text = await file.text();
    const parsed = parseCsv(text);
    if (parsed.length < 2) return toast.error("That file doesn't look like a CSV with rows.");
    setRows(parsed);
    setFilename(file.name);
    const g = guessMapping(parsed[0]);
    setMapping(g);
    const h = parsed[0].map((x) => x.toLowerCase());
    const find = (re: RegExp) => {
      const i = h.findIndex((x) => re.test(x));
      return i >= 0 ? i : undefined;
    };
    setSales({
      date: g.date,
      gross: find(/^(gross|subtotal|item price|sale price|sold price|total sale|amount)/),
      ref: find(/order( id| number| #)?$|order id|transaction id/),
      fee: find(/fee/),
      shipping: find(/shipping (cost|label)|postage|label cost/),
      tax: find(/tax/),
      description: find(/title|item|product|description|name/),
    });
  }

  const preview: { lines: StatementLine[]; errors: string[] } | null = useMemo(() => {
    if (!rows || mode !== "statement" || mapping.date == null || mapping.description == null || (mapping.amount == null && mapping.debit == null && mapping.credit == null)) return null;
    return statementLines(rows, mapping as CsvMapping, hasHeader);
  }, [rows, mapping, hasHeader, mode]);

  const salesPreview = useMemo(() => {
    if (!rows || mode !== "sales" || sales.date == null || sales.gross == null) return null;
    const out: { date: string; grossCents: number; ref: string | null; feeCents: number; shippingCostCents: number; taxCents: number; description: string | null }[] = [];
    const errors: string[] = [];
    rows.slice(hasHeader ? 1 : 0).forEach((r, i) => {
      const date = parseDate(r[sales.date!]);
      const gross = parseMoney(r[sales.gross!]);
      if (!date || gross == null) return void errors.push(`Row ${i + (hasHeader ? 2 : 1)}: unreadable date or amount.`);
      if (gross <= 0) return;
      const num = (idx?: number) => (idx == null ? 0 : Math.abs(parseMoney(r[idx]) ?? 0));
      out.push({
        date,
        grossCents: gross,
        ref: sales.ref != null ? (r[sales.ref] ?? "").trim() || null : null,
        feeCents: num(sales.fee),
        shippingCostCents: num(sales.shipping),
        taxCents: num(sales.tax),
        description: sales.description != null ? (r[sales.description] ?? "").trim().slice(0, 500) || null : null,
      });
    });
    return { rows: out, errors };
  }, [rows, sales, hasHeader, mode]);

  async function send() {
    setSending(true);
    try {
      if (mode === "statement" && preview) {
        const res = await bizAction<{ imported: number; duplicates: number; money: MoneyData }>("import.statement", { accountId, filename, source: "bank_csv", lines: preview.lines });
        setData(res.money);
        toast.success(`${res.imported} new line${res.imported === 1 ? "" : "s"} imported${res.duplicates ? `, ${res.duplicates} already imported (skipped)` : ""}.`);
        setRows(null);
        if (res.imported > 0) onImported();
      } else if (mode === "sales" && salesPreview) {
        const res = await bizAction<{ imported: number; duplicates: number; money: MoneyData }>("import.sales", { channel, filename, accountId: null, rows: salesPreview.rows });
        setData(res.money);
        toast.success(`${res.imported} sale${res.imported === 1 ? "" : "s"} imported${res.duplicates ? `, ${res.duplicates} already imported (skipped)` : ""}.`);
        setRows(null);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Import failed.");
    } finally {
      setSending(false);
    }
  }

  const colSelect = (label: string, value: number | undefined, onChange: (v: number | undefined) => void, optional = false) => (
    <div>
      <label className="gg-field__label">{label}</label>
      <select className="gg-input" value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}>
        <option value="">{optional ? "— none —" : "Choose a column"}</option>
        {header.map((h, i) => (
          <option key={i} value={i}>{hasHeader ? h || `Column ${i + 1}` : `Column ${i + 1}: ${h}`}</option>
        ))}
      </select>
    </div>
  );

  return (
    <>
      <SectionCard title="Import a CSV">
        <div className="gg-biz-seg" role="group" aria-label="What you're importing">
          <button type="button" className={`gg-biz-seg__btn ${mode === "statement" ? "is-active" : ""}`} aria-pressed={mode === "statement"} onClick={() => setMode("statement")}>Bank or card statement</button>
          <button type="button" className={`gg-biz-seg__btn ${mode === "sales" ? "is-active" : ""}`} aria-pressed={mode === "sales"} onClick={() => setMode("sales")}>Sales report (Whatnot, TCGplayer…)</button>
        </div>
        <p className="gg-muted">
          {mode === "statement"
            ? "Export a CSV from your bank. Lines are added to the review queue with suggested categories; importing the same file again never duplicates anything, and a running-balance column updates the account balance."
            : "Export your sales/orders report as a CSV and map its columns. Each row becomes a verified sale (by order number, so re-importing never duplicates). Whatnot doesn't offer a connection Geega Games can use, so a CSV export is the reliable route."}
        </p>
        <input
          type="file"
          accept=".csv,text/csv"
          aria-label="CSV file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void onFile(f);
            e.target.value = "";
          }}
        />
        {rows && (
          <div className="gg-biz-form">
            <label className="gg-check-inline">
              <input type="checkbox" checked={hasHeader} onChange={(e) => setHasHeader(e.target.checked)} /> First row is column names
            </label>
            {mode === "statement" ? (
              <>
                <label className="gg-field__label" htmlFor="biz-imp-acct">Account</label>
                <select id="biz-imp-acct" className="gg-input" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                  {data.accounts.length === 0 && <option value="">Add an account first (Cash & capital)</option>}
                  {data.accounts.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
                <div className="gg-form-grid">
                  {colSelect("Date", mapping.date, (v) => setMapping({ ...mapping, date: v }))}
                  {colSelect("Description", mapping.description, (v) => setMapping({ ...mapping, description: v }))}
                  {colSelect("Amount (signed)", mapping.amount, (v) => setMapping({ ...mapping, amount: v }), true)}
                  {colSelect("Running balance", mapping.balance, (v) => setMapping({ ...mapping, balance: v }), true)}
                  {colSelect("Money out (if separate)", mapping.debit, (v) => setMapping({ ...mapping, debit: v }), true)}
                  {colSelect("Money in (if separate)", mapping.credit, (v) => setMapping({ ...mapping, credit: v }), true)}
                </div>
                <label className="gg-check-inline">
                  <input type="checkbox" checked={!!mapping.invertSign} onChange={(e) => setMapping({ ...mapping, invertSign: e.target.checked })} /> Positive amounts are money out (some credit-card exports)
                </label>
                {preview && (
                  <>
                    <p>
                      <strong>{preview.lines.length}</strong> lines ready
                      {preview.errors.length > 0 && `, ${preview.errors.length} skipped`}.
                    </p>
                    {preview.errors.slice(0, 5).map((e) => (
                      <p key={e} className="gg-field__error">{e}</p>
                    ))}
                    <ul className="gg-biz-list">
                      {preview.lines.slice(0, 8).map((l, i) => (
                        <li key={i}>
                          <span>{l.postedOn} · {l.description}</span>
                          <span className={l.amountCents > 0 ? "gg-biz-in" : "gg-biz-out"}>{money(l.amountCents)}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <Button variant="primary" loading={sending || busy} disabled={!preview || preview.lines.length === 0 || !accountId} onClick={() => void send()}>
                  Import {preview?.lines.length ?? 0} lines
                </Button>
              </>
            ) : (
              <>
                <label className="gg-field__label" htmlFor="biz-imp-ch">Channel</label>
                <select id="biz-imp-ch" className="gg-input" value={channel} onChange={(e) => setChannel(e.target.value)}>
                  {SALE_CHANNELS.filter(([k]) => k !== "liquidation").map(([k, l]) => (
                    <option key={k} value={k}>{l}</option>
                  ))}
                </select>
                <div className="gg-form-grid">
                  {colSelect("Date", sales.date, (v) => setSales({ ...sales, date: v }))}
                  {colSelect("Sale amount (before tax)", sales.gross, (v) => setSales({ ...sales, gross: v }))}
                  {colSelect("Order number", sales.ref, (v) => setSales({ ...sales, ref: v }), true)}
                  {colSelect("Fees", sales.fee, (v) => setSales({ ...sales, fee: v }), true)}
                  {colSelect("Shipping cost", sales.shipping, (v) => setSales({ ...sales, shipping: v }), true)}
                  {colSelect("Sales tax", sales.tax, (v) => setSales({ ...sales, tax: v }), true)}
                  {colSelect("Item / description", sales.description, (v) => setSales({ ...sales, description: v }), true)}
                </div>
                {salesPreview && (
                  <>
                    <p>
                      <strong>{salesPreview.rows.length}</strong> sales ready, totalling {money(salesPreview.rows.reduce((s, r) => s + r.grossCents, 0))}
                      {salesPreview.errors.length > 0 && `; ${salesPreview.errors.length} rows skipped`}.
                    </p>
                    {sales.ref == null && <p className="gg-biz-flag"><span>Without an order-number column, re-importing an edited file could duplicate sales.</span></p>}
                  </>
                )}
                <Button variant="primary" loading={sending} disabled={!salesPreview || salesPreview.rows.length === 0} onClick={() => void send()}>
                  Import {salesPreview?.rows.length ?? 0} sales
                </Button>
              </>
            )}
          </div>
        )}
      </SectionCard>
      <SectionCard title="Recent imports">
        {data.batches.length === 0 ? (
          <p className="gg-muted">No imports yet.</p>
        ) : (
          <ul className="gg-biz-list">
            {data.batches.map((b) => (
              <li key={b.id}>
                <span>
                  {b.filename ?? b.source} <Muted>{dayLabel(b.created_at)}{b.last_posted_on ? ` · through ${b.last_posted_on}` : ""}</Muted>
                </span>
                <span>
                  {b.rows_imported} new{b.rows_duplicate ? `, ${b.rows_duplicate} duplicate` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </>
  );
}

/* ------------------------------ Bills ------------------------------ */

function BillsTab({ data, setData }: TabProps) {
  const { act, busy } = useAct(setData);
  const [rec, setRec] = useState<{ id?: string; name: string; amount: number | null; cadence: string; nextDueOn: string; category: string; active: boolean } | null>(null);
  const [obl, setObl] = useState<{ direction: string; description: string; amount: number | null; dueOn: string } | null>(null);

  return (
    <>
      <SectionCard title="Recurring expenses" action={<Button size="sm" icon="plus" onClick={() => setRec({ name: "", amount: null, cadence: "monthly", nextDueOn: localDate(), category: "software", active: true })}>Add</Button>}>
        <p className="gg-muted">Subscriptions and other repeating costs. They're set aside from cash before any payday; "Paid" records the expense and moves the due date on.</p>
        {data.recurring.length === 0 ? (
          <p className="gg-muted">None yet.</p>
        ) : (
          <ul className="gg-biz-list">
            {data.recurring.map((r) => (
              <li key={r.id} className={r.active ? "" : "gg-biz-inactive"}>
                <span>
                  {r.name} <Muted>{r.cadence} · next {r.next_due_on} · {expenseCategoryLabel(r.expense_category)}</Muted>
                </span>
                <span className="gg-biz-actions">
                  {money(r.amount_cents)}
                  {r.active && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act("recurring.paid", { id: r.id }, "Recorded as paid.")}>Paid</Button>}
                  <Button size="sm" variant="ghost" onClick={() => setRec({ id: r.id, name: r.name, amount: r.amount_cents, cadence: r.cadence, nextDueOn: r.next_due_on, category: r.expense_category, active: r.active })}>Edit</Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard title="Owed by or to the business" action={<Button size="sm" icon="plus" onClick={() => setObl({ direction: "payable", description: "", amount: null, dueOn: "" })}>Add</Button>}>
        {data.obligations.length === 0 ? (
          <p className="gg-muted">Nothing open. Add one-off bills you owe (for example, a balance still due to a seller) or money owed to the business.</p>
        ) : (
          <ul className="gg-biz-list">
            {data.obligations.map((o) => (
              <li key={o.id}>
                <span>
                  <Badge tone={o.direction === "payable" ? "warning" : "info"}>{o.direction === "payable" ? "owed" : "owed to you"}</Badge> {o.description} <Muted>{o.due_on ? `due ${o.due_on}` : "no due date"}</Muted>
                </span>
                <span className="gg-biz-actions">
                  {money(o.amount_cents)}
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act("obligation.save", { id: o.id, direction: o.direction, description: o.description, amountCents: o.amount_cents, dueOn: o.due_on, status: "settled" }, "Settled.")}>
                    Settled
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <Modal
        open={rec != null}
        onClose={() => setRec(null)}
        title={rec?.id ? "Edit recurring expense" : "Add recurring expense"}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRec(null)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!rec?.name.trim() || !rec?.amount}
              onClick={async () => {
                if (rec && (await act("recurring.save", { id: rec.id, name: rec.name, amountCents: rec.amount, cadence: rec.cadence, nextDueOn: rec.nextDueOn, expenseCategory: rec.category, active: rec.active }, "Saved."))) setRec(null);
              }}
            >
              Save
            </Button>
          </>
        }
      >
        {rec && (
          <div className="gg-biz-form">
            <label className="gg-field__label" htmlFor="biz-rec-name">Name</label>
            <input id="biz-rec-name" className="gg-input" value={rec.name} maxLength={120} onChange={(e) => setRec({ ...rec, name: e.target.value })} />
            <MoneyField label="Amount" cents={rec.amount} onChange={(v) => setRec({ ...rec, amount: v })} required />
            <div className="gg-form-grid">
              <div>
                <label className="gg-field__label" htmlFor="biz-rec-cad">How often</label>
                <select id="biz-rec-cad" className="gg-input" value={rec.cadence} onChange={(e) => setRec({ ...rec, cadence: e.target.value })}>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                  <option value="yearly">Yearly</option>
                </select>
              </div>
              <div>
                <label className="gg-field__label" htmlFor="biz-rec-due">Next due</label>
                <input id="biz-rec-due" type="date" className="gg-input" value={rec.nextDueOn} onChange={(e) => setRec({ ...rec, nextDueOn: e.target.value })} />
              </div>
            </div>
            <label className="gg-field__label" htmlFor="biz-rec-cat">Category</label>
            <select id="biz-rec-cat" className="gg-input" value={rec.category} onChange={(e) => setRec({ ...rec, category: e.target.value })}>
              {EXPENSE_CATEGORIES.map(([k, l]) => (
                <option key={k} value={k}>{l}</option>
              ))}
            </select>
            {rec.id && (
              <label className="gg-check-inline">
                <input type="checkbox" checked={rec.active} onChange={(e) => setRec({ ...rec, active: e.target.checked })} /> Active
              </label>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={obl != null}
        onClose={() => setObl(null)}
        title="Add an amount owed"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setObl(null)}>Cancel</Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={!obl?.description.trim() || !obl?.amount}
              onClick={async () => {
                if (obl && (await act("obligation.save", { direction: obl.direction, description: obl.description, amountCents: obl.amount, dueOn: obl.dueOn || null }, "Saved."))) setObl(null);
              }}
            >
              Save
            </Button>
          </>
        }
      >
        {obl && (
          <div className="gg-biz-form">
            <select className="gg-input" aria-label="Direction" value={obl.direction} onChange={(e) => setObl({ ...obl, direction: e.target.value })}>
              <option value="payable">The business owes this</option>
              <option value="receivable">This is owed to the business</option>
            </select>
            <label className="gg-field__label" htmlFor="biz-obl-desc">Description</label>
            <input id="biz-obl-desc" className="gg-input" value={obl.description} maxLength={300} onChange={(e) => setObl({ ...obl, description: e.target.value })} />
            <MoneyField label="Amount" cents={obl.amount} onChange={(v) => setObl({ ...obl, amount: v })} required />
            <label className="gg-field__label" htmlFor="biz-obl-due">Due (optional)</label>
            <input id="biz-obl-due" type="date" className="gg-input" value={obl.dueOn} onChange={(e) => setObl({ ...obl, dueOn: e.target.value })} />
          </div>
        )}
      </Modal>
    </>
  );
}

/* ------------------------------ Sources ------------------------------ */

function SourcesTab({ data, setData, reload }: TabProps & { reload: () => Promise<void> }) {
  const toast = useToast();
  const { act, busy } = useAct(setData);
  const [syncing, setSyncing] = useState(false);
  return (
    <>
      <SectionCard
        title="Data sources"
        action={
          <Button
            size="sm"
            variant="primary"
            loading={syncing}
            onClick={async () => {
              setSyncing(true);
              try {
                const res = await bizAction<{ results: { automation: string; status: string; message: string }[] }>("sync.run");
                const bad = res.results.filter((r) => r.status === "error");
                if (bad.length) toast.error(bad.map((b) => b.message).join(" "));
                else toast.success(res.results.map((r) => r.message).join(" "));
                await reload();
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Sync failed.");
              } finally {
                setSyncing(false);
              }
            }}
          >
            Sync now
          </Button>
        }
      >
        <ul className="gg-biz-sources">
          {data.sources.map((s) => (
            <li key={s.key}>
              <div>
                <strong>{s.label}</strong> <StatusPill status={s.status} />
                <div className="gg-muted">{s.detail}</div>
              </div>
              <span className="gg-muted">{s.lastSync ? `Last: ${dayLabel(s.lastSync)}` : "Never"}</span>
            </li>
          ))}
        </ul>
        <p className="gg-muted">Fees and the Stripe balance sync automatically twice a day. Bank and Whatnot data come from CSV imports (no direct connection is set up).</p>
      </SectionCard>
      <SectionCard title="Automation runs">
        {data.runs.length === 0 ? (
          <p className="gg-muted">Nothing has run yet.</p>
        ) : (
          <ul className="gg-biz-list">
            {data.runs.map((r, i) => (
              <li key={i}>
                <span>
                  {r.automation.replace(/_/g, " ")} <Muted>{dayLabel(r.started_at)} · {r.message}</Muted>
                </span>
                <StatusPill status={r.status} />
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
      <SectionCard title="Remembered categorizations">
        {data.rules.length === 0 ? (
          <p className="gg-muted">None yet. Tick "Remember" when reviewing a statement line.</p>
        ) : (
          <ul className="gg-biz-list">
            {data.rules.map((r) => (
              <li key={r.id}>
                <span>
                  “{r.pattern}” → {r.kind === "ignore" ? "Ignore" : TXN_KIND_LABELS[r.kind as TxnKind] ?? r.kind}
                  {r.expense_category ? ` · ${expenseCategoryLabel(r.expense_category)}` : ""}
                </span>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act("rule.delete", { id: r.id }, "Rule removed.")}>Remove</Button>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </>
  );
}
