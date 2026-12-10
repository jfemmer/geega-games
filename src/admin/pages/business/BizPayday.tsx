import { useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { useToast } from "../../hooks/useToast";
import { hoursLabel, localDate, money, type BizSettings, type Capital, type PaydayReview, type Period, type Profit } from "../../utils/business";
import { bizAction, dayLabel, useBizView } from "./bizApi";
import { Flags, MoneyField, Muted } from "./BizBits";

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

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function BizPayday({ onGo }: { onGo: (key: string) => void }) {
  const toast = useToast();
  const { data, error, reload, setData } = useBizView<PaydayData>("payday");
  const [hourly, setHourly] = useState<number | null>(null);
  const [discretionary, setDiscretionary] = useState<number | null>(0);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [riskPrompt, setRiskPrompt] = useState<string | null>(null);
  const [paying, setPaying] = useState<string | null>(null);

  if (error && !data) {
    return (
      <SectionCard title="Payday">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Payday">
        <TableSkeleton rows={6} cols={3} />
      </SectionCard>
    );
  }

  const r = data.review;
  const hourlyValue = hourly ?? r.recommendedCents ?? 0;
  const total = hourlyValue + (discretionary ?? 0);
  const paydayName = WEEKDAYS[data.settings.paydayWeekday] ?? "payday";

  async function decide(kind: "approve" | "skip", acknowledgeRisk = false) {
    setBusy(true);
    try {
      const next = await bizAction<PaydayData>(kind === "approve" ? "payday.approve" : "payday.skip", {
        periodEnd: r.period.end,
        hourlyCents: hourlyValue,
        discretionaryCents: discretionary ?? 0,
        note,
        acknowledgeRisk,
      });
      setData(next);
      setRiskPrompt(null);
      toast.success(kind === "approve" ? "Approved. Mark it paid once the money has actually moved." : "Payday skipped.");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "That didn't work.";
      if (/Confirm you understand the risk/.test(msg)) setRiskPrompt(msg);
      else toast.error(msg);
    } finally {
      setBusy(false);
    }
  }

  async function reopen(id: string) {
    setBusy(true);
    try {
      setData(await bizAction<PaydayData>("payday.reopen", { paydayId: id }));
      toast.success("Payday reopened.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  const rows: [string, string, string?][] = [
    ["Hours worked (confirmed)", hoursLabel(r.hours * 3600)],
    ["Target pay for the period", money(r.targetCents)],
    ["Unpaid target pay (incl. earlier weeks)", money(r.unpaidTargetCents), r.carriedOverCents > 0 ? `${money(r.carriedOverCents)} carried over` : undefined],
    ["Realized business profit (period)", money(r.realizedProfitCents), r.profitComplete ? undefined : "cost of goods incomplete — overstated"],
    ["Cash available (cleared)", money(r.availableCashCents)],
    ["Tax reserves still to set aside", money(r.taxReservesCents), "sales tax owed + unfunded income-tax estimate"],
    ["Bills due soon", money(r.outstandingExpensesCents)],
    ["Protected operating capital", money(r.operatingCapitalRequirementCents)],
    ["Maximum safe owner draw", money(r.maxSafeDrawCents)],
  ];

  return (
    <div className="gg-biz-stack">
      <div className="gg-biz-two gg-biz-two--wide">
        <SectionCard title={`Payday review · ${r.period.label}`} action={r.decided ? <Badge tone={r.decided.status === "skipped" ? "neutral" : r.decided.status === "paid" ? "success" : "warning"}>{r.decided.status}</Badge> : undefined}>
          <div className={`gg-biz-reco ${r.recommendedCents == null ? "gg-biz-reco--withheld" : ""}`}>
            <span className="gg-biz-reco__label">Recommended owner draw</span>
            <span className="gg-biz-reco__value">{r.recommendedCents == null ? "Withheld" : money(r.recommendedCents)}</span>
            <span className="gg-muted">
              {r.recommendedCents == null
                ? "Not enough current information to say what's safe."
                : r.shortfallCents > 0
                  ? `The lesser of your unpaid target (${money(r.unpaidTargetCents)}) and the safe maximum — ${money(r.shortfallCents)} short of the target.`
                  : "Covers your unpaid target pay in full."}
            </span>
          </div>
          <Flags blockers={r.blockers} warnings={r.warnings} />
          <dl className="gg-biz-dl">
            {rows.map(([k, v, note2]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>
                  {v}
                  {note2 && <div className="gg-muted">{note2}</div>}
                </dd>
              </div>
            ))}
            {r.retainedProfitCents != null && (
              <div>
                <dt>Profit left in the business after this draw</dt>
                <dd>{money(r.retainedProfitCents)}</dd>
              </div>
            )}
          </dl>
          {r.blockers.length > 0 && (
            <Button variant="secondary" onClick={() => onGo("money")}>
              Update balances
            </Button>
          )}
        </SectionCard>

        <SectionCard title={r.decided ? "Decision" : "Approve"}>
          {r.decided ? (
            r.decided.status === "approved" ? (
              <>
                <p>
                  Approved: <strong>{money(r.decided.approvedHourlyCents + r.decided.approvedDiscretionaryCents)}</strong>
                  {r.decided.approvedDiscretionaryCents > 0 && <Muted> ({money(r.decided.approvedHourlyCents)} hourly + {money(r.decided.approvedDiscretionaryCents)} discretionary)</Muted>}
                </p>
                <p className="gg-muted">Nothing has moved. Transfer the money yourself, then confirm it here so it's recorded as an owner draw.</p>
                <div className="gg-biz-row">
                  <Button variant="primary" onClick={() => setPaying(data.reviewPaydayId)}>
                    I've paid myself
                  </Button>
                  <Button variant="ghost" disabled={busy} onClick={() => data.reviewPaydayId && void reopen(data.reviewPaydayId)}>
                    Reopen
                  </Button>
                </div>
              </>
            ) : (
              <p>
                {r.decided.status === "paid" ? "Paid and recorded as an owner draw." : "Skipped this week."}{" "}
                {r.decided.status === "skipped" && data.reviewPaydayId && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void reopen(data.reviewPaydayId!)}>
                    Reopen
                  </Button>
                )}
              </p>
            )
          ) : (
            <>
              <MoneyField label="Hourly-target draw" cents={hourlyValue} onChange={setHourly} hint={`Up to your unpaid target, ${money(r.unpaidTargetCents)}.`} />
              <MoneyField label="Discretionary draw (optional)" cents={discretionary} onChange={setDiscretionary} hint={r.discretionaryRoomCents > 0 ? `${money(r.discretionaryRoomCents)} more is within the safe maximum.` : "Anything beyond your hourly target, kept separate."} />
              <label className="gg-field__label" htmlFor="biz-payday-note">
                Note
              </label>
              <input id="biz-payday-note" className="gg-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
              <p className="gg-biz-total">
                Total <strong>{money(total)}</strong>
                {total > r.maxSafeDrawCents && <Badge tone="danger">over the safe maximum</Badge>}
              </p>
              <div className="gg-biz-row">
                <Button variant="primary" loading={busy} disabled={total <= 0} onClick={() => void decide("approve")}>
                  Approve {money(total)}
                </Button>
                <Button variant="ghost" disabled={busy} onClick={() => void decide("skip")}>
                  Skip this week
                </Button>
              </div>
              <p className="gg-muted">Approving records the decision only. No money moves until you transfer it yourself.</p>
            </>
          )}
        </SectionCard>
      </div>

      <SectionCard title="How the safe maximum is worked out">
        <ol className="gg-biz-rules">
          {r.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ol>
        <p className="gg-muted">
          Owner pay is an owner's draw (single-member LLC, default tax treatment), not a wage or a business expense, and unpaid target pay is a goal — never a debt the business owes you. Inventory counts toward operating capital at cost, never at market value, and never as cash.
        </p>
      </SectionCard>

      <SectionCard title={`This pay week so far · ${data.current.period.label}`}>
        <p>
          {hoursLabel(data.current.seconds)} confirmed · {money(data.current.targetCents)} target pay. It's reviewed next {paydayName}, {dayLabel(data.current.period.end)}.
        </p>
      </SectionCard>

      <SectionCard title="Payday history">
        {data.history.length === 0 ? (
          <p className="gg-muted">No paydays yet.</p>
        ) : (
          <div className="gg-table-wrap">
            <table className="gg-table gg-biz-table">
              <thead>
                <tr>
                  <th scope="col">Pay week</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="gg-right">Hours</th>
                  <th scope="col" className="gg-right">Target</th>
                  <th scope="col" className="gg-right">Recommended</th>
                  <th scope="col" className="gg-right">Approved</th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {data.history.map((h) => (
                  <tr key={h.id}>
                    <td>
                      {dayLabel(h.period_start)} – {dayLabel(new Date(new Date(h.period_end).getTime() - 3600000).toISOString())}
                      {h.note && <div className="gg-muted">{h.note}</div>}
                    </td>
                    <td>
                      <Badge tone={h.status === "paid" ? "success" : h.status === "approved" ? "warning" : "neutral"}>{h.status}</Badge>
                    </td>
                    <td className="gg-right">{Number(h.hours).toFixed(1)}</td>
                    <td className="gg-right">{money(h.target_cents)}</td>
                    <td className="gg-right">{h.recommended_cents == null ? "withheld" : money(h.recommended_cents)}</td>
                    <td className="gg-right">{money(h.approved_hourly_cents + h.approved_discretionary_cents)}</td>
                    <td className="gg-right">
                      {h.status === "approved" && (
                        <Button size="sm" variant="secondary" onClick={() => setPaying(h.id)}>
                          Mark paid
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <Modal
        open={riskPrompt != null}
        onClose={() => setRiskPrompt(null)}
        title="Approve a draw beyond what's safe?"
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setRiskPrompt(null)}>
              Go back
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void decide("approve", true)}>
              Approve anyway
            </Button>
          </>
        }
      >
        <p>{riskPrompt}</p>
        <p className="gg-muted">It may leave the business short of cash for reserves, bills or buying collections. It's recorded as approved over the safe maximum.</p>
      </Modal>

      {paying && <PaidModal paydayId={paying} onClose={() => setPaying(null)} onDone={(d) => setData(d)} />}
    </div>
  );
}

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
                toast.success("Recorded as an owner draw. It'll be matched when your bank statement is imported.");
                onClose();
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "That didn't work.");
              } finally {
                setBusy(false);
              }
            }}
          >
            Record the draw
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
