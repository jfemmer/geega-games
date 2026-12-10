import { useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { useToast } from "../../hooks/useToast";
import { hoursLabel, localDate, money, type BizSettings, type Capital, type PaydayReview, type Period, type Profit } from "../../utils/business";
import { bizAction, dayLabel, useBizView } from "./bizApi";
import { Flags, MoneyField } from "./BizBits";

// Pay: what you earned last pay week (hours × each job's rate, plus anything
// earned earlier and not paid yet), what's safe to take out of the business
// right now, and one button to record that you paid yourself. Nothing moves
// automatically: it's recorded as an owner draw only once you say the money
// has moved. How "safe" is worked out sits in a collapsed section below.

interface PaydayData {
  settings: BizSettings;
  review: PaydayReview;
  reviewProfit: Profit;
  reviewPaydayId: string | null;
  current: { period: Period; seconds: number; targetCents: number };
  isPayday: boolean;
  capital: Capital;
  history: {
    id: string;
    period_start: string;
    period_end: string;
    status: "approved" | "paid" | "skipped";
    hours: number;
    target_cents: number;
    recommended_cents: number | null;
    approved_hourly_cents: number;
    approved_discretionary_cents: number;
    note: string | null;
    paid_at: string | null;
  }[];
}

const STATUS_WORD = { paid: "Paid", approved: "Approved, not paid", skipped: "Skipped" } as const;
const STATUS_TONE = { paid: "success", approved: "warning", skipped: "neutral" } as const;

/** The last day of a pay week (its end is the next payday at midnight). */
const lastDay = (periodEnd: string) => dayLabel(new Date(new Date(periodEnd).getTime() - 3600000).toISOString());

export function BizPayday({ onGo }: { onGo: (key: string) => void }) {
  const toast = useToast();
  const { data, error, reload, setData } = useBizView<PaydayData>("payday");
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState(false);
  const [markingPaid, setMarkingPaid] = useState<string | null>(null);

  if (error && !data) {
    return (
      <SectionCard title="Pay">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Pay">
        <TableSkeleton rows={6} cols={3} />
      </SectionCard>
    );
  }

  const r = data.review;
  const decided = r.decided;
  const decidedTotal = decided ? decided.approvedHourlyCents + decided.approvedDiscretionaryCents : 0;

  async function run(action: string, body: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      setData(await bizAction<PaydayData>(action, body));
      toast.success(done);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  const details: [string, string, string?][] = [
    ["Cash in the bank (cleared)", money(r.availableCashCents)],
    ["Taxes to set aside", money(r.taxReservesCents), "Sales tax you owe plus an income-tax estimate"],
    ["Bills due soon", money(r.outstandingExpensesCents)],
    ["Kept in the business", money(r.operatingCapitalRequirementCents), "Protected operating capital (Settings)"],
    ["Business profit last week", money(r.realizedProfitCents), r.profitComplete ? undefined : "Some cost of goods is missing, so this is overstated"],
    ["Safe to pay yourself", money(r.maxSafeDrawCents)],
  ];

  return (
    <div className="gg-biz-stack">
      <SectionCard
        title={`Last pay week · ${r.period.label}`}
        action={decided ? <Badge tone={STATUS_TONE[decided.status]}>{STATUS_WORD[decided.status]}</Badge> : undefined}
      >
        <div className="gg-biz-pay">
          <div className="gg-biz-pay__fig">
            <span className="gg-biz-pay__label">You earned</span>
            <span className="gg-biz-pay__value">{money(r.unpaidTargetCents)}</span>
            <span className="gg-muted">
              {hoursLabel(r.hours * 3600)} worked at your job rates
              {r.carriedOverCents > 0 ? `, including ${money(r.carriedOverCents)} still unpaid from earlier weeks` : ""}
            </span>
          </div>
          {decided ? (
            <div className="gg-biz-pay__fig">
              <span className="gg-biz-pay__label">{decided.status === "skipped" ? "You skipped this week" : decided.status === "paid" ? "You paid yourself" : "Approved, not paid yet"}</span>
              <span className="gg-biz-pay__value">{decided.status === "skipped" ? "—" : money(decidedTotal)}</span>
              {decided.status === "paid" && decided.approvedDiscretionaryCents > 0 && (
                <span className="gg-muted">Includes {money(decided.approvedDiscretionaryCents)} beyond what you earned.</span>
              )}
            </div>
          ) : (
            <div className={`gg-biz-pay__fig ${r.recommendedCents == null ? "gg-biz-pay__fig--unsure" : "gg-biz-pay__fig--safe"}`}>
              <span className="gg-biz-pay__label">Safe to pay yourself now</span>
              <span className="gg-biz-pay__value">{r.recommendedCents == null ? "Not sure yet" : money(r.recommendedCents)}</span>
              <span className="gg-muted">
                {r.recommendedCents == null
                  ? "Something below needs updating first."
                  : r.shortfallCents > 0
                    ? `${money(r.shortfallCents)} less than you earned — that's all the business can spare right now.`
                    : "All of it — the business can cover it."}
              </span>
            </div>
          )}
        </div>

        {!decided && <Flags blockers={r.blockers} />}

        <div className="gg-biz-row">
          {!decided && (
            <>
              <Button variant="primary" icon="dollar" disabled={busy} onClick={() => setPaying(true)}>
                I paid myself…
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => void run("payday.skip", { periodEnd: r.period.end }, "Skipped this week.")}>
                Skip this week
              </Button>
              {r.blockers.length > 0 && (
                <Button variant="secondary" onClick={() => onGo("money")}>
                  Update balances
                </Button>
              )}
            </>
          )}
          {decided?.status === "approved" && data.reviewPaydayId && (
            <>
              <Button variant="primary" onClick={() => setMarkingPaid(data.reviewPaydayId)}>
                I've paid myself
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => void run("payday.reopen", { paydayId: data.reviewPaydayId }, "Reopened.")}>
                Reopen
              </Button>
            </>
          )}
          {decided?.status === "skipped" && data.reviewPaydayId && (
            <Button variant="ghost" disabled={busy} onClick={() => void run("payday.reopen", { paydayId: data.reviewPaydayId }, "Reopened.")}>
              Reopen
            </Button>
          )}
        </div>
        {!decided && <p className="gg-muted">Nothing moves automatically. Transfer the money yourself, then record it here.</p>}
      </SectionCard>

      <SectionCard title={`This pay week so far · ${data.current.period.label}`}>
        <p>
          <strong>{hoursLabel(data.current.seconds)}</strong> worked · <strong>{money(data.current.targetCents)}</strong> earned. It shows up here on payday, {dayLabel(data.current.period.end)}.
        </p>
      </SectionCard>

      <details className="gg-card gg-biz-details">
        <summary>How "safe to pay yourself" is worked out</summary>
        <dl className="gg-biz-dl">
          {details.map(([k, v, hint]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>
                {v}
                {hint && <div className="gg-muted">{hint}</div>}
              </dd>
            </div>
          ))}
        </dl>
        <Flags warnings={r.warnings} />
        <ol className="gg-biz-rules">
          {r.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ol>
        <p className="gg-muted">
          Your pay is an owner's draw (single-member LLC, default tax treatment), not a wage or a business expense, and pay you haven't taken yet is a goal — not money the business owes you. Inventory counts at what you paid for it, never at market value, and never as cash.
        </p>
      </details>

      <SectionCard title="Past weeks">
        {data.history.length === 0 ? (
          <p className="gg-muted">Nothing recorded yet.</p>
        ) : (
          <div className="gg-table-wrap">
            <table className="gg-table gg-biz-table">
              <thead>
                <tr>
                  <th scope="col">Week</th>
                  <th scope="col" className="gg-right">Hours</th>
                  <th scope="col" className="gg-right">Earned</th>
                  <th scope="col" className="gg-right">Paid</th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {data.history.map((h) => (
                  <tr key={h.id}>
                    <td>
                      {dayLabel(h.period_start)} – {lastDay(h.period_end)}
                      {h.note && <div className="gg-muted">{h.note}</div>}
                    </td>
                    <td className="gg-right">{Number(h.hours).toFixed(1)}</td>
                    <td className="gg-right">{money(h.target_cents)}</td>
                    <td className="gg-right">{h.status === "skipped" ? "—" : money(h.approved_hourly_cents + h.approved_discretionary_cents)}</td>
                    <td className="gg-right">
                      {h.status === "approved" ? (
                        <Button size="sm" variant="secondary" onClick={() => setMarkingPaid(h.id)}>
                          Mark paid
                        </Button>
                      ) : (
                        <Badge tone={STATUS_TONE[h.status]}>{STATUS_WORD[h.status]}</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {paying && <PayModal review={r} onClose={() => setPaying(false)} onDone={(d) => setData(d)} />}
      {markingPaid && <PaidModal paydayId={markingPaid} onClose={() => setMarkingPaid(null)} onDone={(d) => setData(d)} />}
    </div>
  );
}

/** "I paid myself": the amount and the day the money moved, in one step. */
function PayModal({ review, onClose, onDone }: { review: PaydayReview; onClose: () => void; onDone: (d: PaydayData) => void }) {
  const toast = useToast();
  const [amount, setAmount] = useState<number | null>(review.recommendedCents ?? review.unpaidTargetCents);
  const [paidOn, setPaidOn] = useState(localDate());
  const [note, setNote] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const overSafe = amount != null && (review.recommendedCents == null || amount > review.maxSafeDrawCents);
  const extra = amount != null ? Math.max(amount - review.unpaidTargetCents, 0) : 0;

  async function save() {
    setBusy(true);
    try {
      onDone(
        await bizAction<PaydayData>("payday.record", {
          periodEnd: review.period.end,
          amountCents: amount,
          paidOn,
          note,
          acknowledgeRisk: overSafe && understood,
        }),
      );
      toast.success("Recorded. It'll be matched when your bank statement is imported.");
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title="Record what you paid yourself"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={overSafe ? "danger" : "primary"} loading={busy} disabled={amount == null || amount <= 0 || (overSafe && !understood)} onClick={() => void save()}>
            Record {amount != null && amount > 0 ? money(amount) : "payment"}
          </Button>
        </>
      }
    >
      <div className="gg-biz-form">
        <MoneyField
          label="Amount you transferred to yourself"
          cents={amount}
          onChange={setAmount}
          required
          hint={review.recommendedCents == null ? `You earned ${money(review.unpaidTargetCents)}.` : `You earned ${money(review.unpaidTargetCents)}; ${money(review.recommendedCents)} is safe right now.`}
        />
        <label className="gg-field__label" htmlFor="biz-pay-on">
          Date the money moved
        </label>
        <input id="biz-pay-on" type="date" className="gg-input" value={paidOn} max={localDate()} onChange={(e) => setPaidOn(e.target.value)} />
        <label className="gg-field__label" htmlFor="biz-pay-note">
          Note (optional)
        </label>
        <input id="biz-pay-note" className="gg-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        {extra > 0 && <p className="gg-muted">{money(extra)} is more than you earned; it's recorded as an extra (discretionary) draw.</p>}
        {overSafe && (
          <label className="gg-biz-warncheck">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            <span>
              {review.recommendedCents == null
                ? "There's no safe number right now. I understand this could leave the business short."
                : `This is more than the ${money(review.maxSafeDrawCents)} that's safe. I understand it could leave the business short for taxes, bills or buying.`}
            </span>
          </label>
        )}
        <p className="gg-muted">Only record this once the transfer has actually happened.</p>
      </div>
    </Modal>
  );
}

/** For a week approved earlier (before pay became one step): confirm the money moved. */
function PaidModal({ paydayId, onClose, onDone }: { paydayId: string; onClose: () => void; onDone: (d: PaydayData) => void }) {
  const toast = useToast();
  const [paidOn, setPaidOn] = useState(localDate());
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      title="Confirm you've paid yourself"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                onDone(await bizAction<PaydayData>("payday.paid", { paydayId, paidOn }));
                toast.success("Recorded. It'll be matched when your bank statement is imported.");
                onClose();
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "That didn't work.");
              } finally {
                setBusy(false);
              }
            }}
          >
            Record it
          </Button>
        </>
      }
    >
      <label className="gg-field__label" htmlFor="biz-paid-on">
        Date the money moved
      </label>
      <input id="biz-paid-on" type="date" className="gg-input" value={paidOn} max={localDate()} onChange={(e) => setPaidOn(e.target.value)} />
      <p className="gg-muted">Only confirm once the transfer has actually happened.</p>
    </Modal>
  );
}
