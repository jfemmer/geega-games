import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import {
  BUCKET_LABELS,
  hoursLabel,
  money,
  moneyWhole,
  type Allocation,
  type BizSettings,
  type Capital,
  type GoalProgress,
  type Indicator,
  type Period,
  type Position,
  type Profit,
  type Projection,
  type TimerView,
} from "../../utils/business";
import { useBizView } from "./bizApi";
import { Delta, Flags, IndicatorList, Kpi, Meter, Muted } from "./BizBits";

interface PeriodBlock {
  period: Period;
  profit: Profit;
  previous: Profit;
}

interface OverviewData {
  generatedAt: string;
  settings: BizSettings;
  timer: TimerView;
  today: { period: Period; seconds: number; targetCents: number; profit: Profit };
  periods: { week: PeriodBlock; month: PeriodBlock; quarter: PeriodBlock; year: PeriodBlock };
  allocation: Allocation[];
  allocationAdvice: string[];
  capital: Capital;
  position: Pick<Position, "reset" | "inventory" | "review" | "salesTax">;
  payday: {
    period: Period;
    recommendedCents: number | null;
    maxSafeDrawCents: number;
    unpaidTargetCents: number;
    blockers: string[];
    decided: null | { status: string; approvedHourlyCents: number; approvedDiscretionaryCents: number };
    isPayday: boolean;
  };
  household: { weekly: GoalProgress; monthly: GoalProgress; projection: Projection; projectionBasis: string };
  indicators: Indicator[];
  upcoming: { id: string; name: string; amountCents: number; nextDueOn: string; totalCents: number }[];
}

const PERIOD_ROWS: { key: keyof OverviewData["periods"]; label: string; vs: string }[] = [
  { key: "week", label: "This pay week", vs: "last week" },
  { key: "month", label: "This month", vs: "last month" },
  { key: "quarter", label: "This quarter", vs: "last quarter" },
  { key: "year", label: "This year", vs: "last year" },
];

export function BizOverview({ onGo }: { onGo: (key: string) => void }) {
  const { data, error, reload } = useBizView<OverviewData>("overview");

  if (error && !data) {
    return (
      <SectionCard title="Overview">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Overview">
        <TableSkeleton rows={6} cols={4} />
      </SectionCard>
    );
  }

  const { capital, periods, household, payday, position, settings } = data;
  const week = periods.week.profit;
  const noCash = capital.blockers.some((b) => /No cash account|no balance/.test(b));
  const setup = [
    { done: !noCash, text: "Add your business bank account and its current balance", go: "money" },
    { done: !!position.reset, text: "Do the financial reset to set your starting cash, capital and inventory cost", go: "settings" },
  ];
  const decided = payday.decided;

  return (
    <div className="gg-biz-stack">
      {setup.some((s) => !s.done) && (
        <SectionCard title="Get set up">
          <ol className="gg-biz-setup">
            {setup.map((s) => (
              <li key={s.text} className={s.done ? "gg-biz-setup--done" : ""}>
                <span>{s.done ? "✓ " : ""}{s.text}</span>
                {!s.done && (
                  <Button size="sm" variant="secondary" onClick={() => onGo(s.go)}>
                    Open
                  </Button>
                )}
              </li>
            ))}
          </ol>
          <p className="gg-muted">Until then, payday recommendations are withheld and profit can't include the cost of the cards sold.</p>
        </SectionCard>
      )}

      {(payday.isPayday || payday.unpaidTargetCents > 0) && !decided && (
        <div className={`gg-card gg-biz-callout ${payday.recommendedCents ? "gg-biz-callout--good" : ""}`}>
          <div>
            <strong>{payday.isPayday ? "It's payday." : "Payday review"}</strong>{" "}
            {payday.recommendedCents != null
              ? `Recommended owner draw for ${payday.period.label}: ${money(payday.recommendedCents)}.`
              : `A recommendation for ${payday.period.label} is withheld: ${payday.blockers[0] ?? "data is missing"}.`}
          </div>
          <Button variant="primary" onClick={() => onGo("payday")}>
            Review payday
          </Button>
        </div>
      )}

      <div className="gg-biz-kpis">
        <Kpi label="Today" icon="clock" value={hoursLabel(data.today.seconds)} caption={`${money(data.today.targetCents)} target pay`} onClick={() => onGo("time")} />
        <Kpi label="This pay week" icon="clock" value={hoursLabel(week.hours * 3600)} caption={`${money(week.targetCents)} target pay earned`} onClick={() => onGo("time")} />
        <Kpi
          label="Household this week"
          icon="dollar"
          value={moneyWhole(household.weekly.paidCents)}
          caption={`of ${moneyWhole(household.weekly.goalCents)} goal`}
          tone={household.weekly.goalCents > 0 && household.weekly.paidCents >= household.weekly.goalCents ? "good" : "default"}
        />
        <Kpi
          label="Next payday"
          icon="briefcase"
          value={decided ? (decided.status === "skipped" ? "Skipped" : money(decided.approvedHourlyCents + decided.approvedDiscretionaryCents)) : payday.recommendedCents != null ? money(payday.recommendedCents) : "Withheld"}
          caption={decided ? `${decided.status} · ${payday.period.label}` : `Safe maximum ${money(payday.maxSafeDrawCents)}`}
          tone={decided ? "good" : payday.recommendedCents == null ? "warn" : "brand"}
          onClick={() => onGo("payday")}
        />
        <Kpi label="Purchasing power" icon="cards" value={moneyWhole(capital.purchasingPowerCents)} caption="Cash free for collections after reserves" tone={capital.purchasingPowerCents < 0 ? "bad" : "default"} onClick={() => onGo("money")} />
        <Kpi label="In inventory (at cost)" icon="inventory" value={moneyWhole(capital.inventoryCostCents)} caption={`Listed at ${moneyWhole(capital.inventoryRetailCents)} — not cash`} />
        <Kpi
          label="Operating capital"
          icon="layers"
          value={moneyWhole(capital.netOperatingCapitalCents)}
          caption={`Protected target ${moneyWhole(capital.protectedCapitalCents)}`}
          tone={capital.capitalHeadroomCents < 0 ? "bad" : "good"}
        />
        <Kpi label="Net profit this week" icon="trends" value={money(week.netProfitCents)} caption={<Delta now={week.netProfitCents} before={periods.week.previous.netProfitCents} label="last week" />} tone={week.netProfitCents < 0 ? "bad" : "default"} />
        <Kpi label="Profit per hour" icon="target" value={week.profitPerHourCents == null ? "—" : money(week.profitPerHourCents)} caption={`Target ${money(settings.hourlyTargetCents)}/h`} />
        <Kpi label="Your pay per hour" icon="user" value={week.compPerHourCents == null ? "—" : money(week.compPerHourCents)} caption="Owner draws ÷ hours this week" />
        <Kpi label="Sales this week" icon="orders" value={money(week.revenueCents)} caption={<Delta now={week.revenueCents} before={periods.week.previous.revenueCents} label="last week" />} />
        <Kpi label="Tax reserves" icon="box" value={money(capital.salesTaxLiabilityCents + capital.incomeTaxReserveCents)} caption={`${settings.taxReserveBps / 100}% estimate + sales tax owed`} />
        <Kpi label={`Bills due in ${settings.obligationsHorizonDays} days`} icon="mail" value={money(capital.payablesDueSoonCents + capital.recurringDueSoonCents)} caption={`${capital.recurringDueSoonCount} recurring`} onClick={() => onGo("money")} />
      </div>

      <Flags warnings={[...capital.warnings, ...week.notes]} />

      <div className="gg-biz-two">
        <SectionCard title="How the business is doing">
          <IndicatorList items={data.indicators} />
        </SectionCard>

        <SectionCard title="Where your time went this week">
          {data.allocation.every((a) => a.seconds === 0) ? (
            <p className="gg-muted">No confirmed time this pay week yet. Use the timer at the top, or just work in the dashboard — it's tracked automatically.</p>
          ) : (
            <div className="gg-biz-alloc">
              {data.allocation.map((a) => (
                <div key={a.bucket} className="gg-biz-alloc__row">
                  <div className="gg-biz-alloc__head">
                    <span>{BUCKET_LABELS[a.bucket]}</span>
                    <span>
                      {hoursLabel(a.seconds)} · <strong>{a.pct == null ? "—" : `${a.pct.toFixed(0)}%`}</strong> <Muted>/ {a.targetPct}% target</Muted>
                    </span>
                  </div>
                  <Meter pct={a.pct} target={a.targetPct} label={BUCKET_LABELS[a.bucket]} />
                </div>
              ))}
              {data.allocationAdvice.map((t) => (
                <p key={t} className="gg-biz-advice">
                  {t}
                </p>
              ))}
            </div>
          )}
        </SectionCard>
      </div>

      <SectionCard title="Compared with before">
        <div className="gg-table-wrap">
          <table className="gg-table gg-biz-table">
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col" className="gg-right">Sales</th>
                <th scope="col" className="gg-right">Net profit</th>
                <th scope="col" className="gg-right">Hours</th>
                <th scope="col" className="gg-right">Profit / hour</th>
                <th scope="col" className="gg-right">Paid to you</th>
              </tr>
            </thead>
            <tbody>
              {PERIOD_ROWS.map(({ key, label, vs }) => {
                const p = periods[key];
                return (
                  <tr key={key}>
                    <th scope="row">
                      {label}
                      <div className="gg-muted">{p.period.label}</div>
                    </th>
                    <td className="gg-right">
                      {money(p.profit.revenueCents)}
                      <div>
                        <Delta now={p.profit.revenueCents} before={p.previous.revenueCents} label={vs} />
                      </div>
                    </td>
                    <td className="gg-right">
                      {money(p.profit.netProfitCents)}
                      {!p.profit.complete && <span title="Cost of goods incomplete"> *</span>}
                      <div>
                        <Delta now={p.profit.netProfitCents} before={p.previous.netProfitCents} label={vs} />
                      </div>
                    </td>
                    <td className="gg-right">{hoursLabel(p.profit.hours * 3600)}</td>
                    <td className="gg-right">{p.profit.profitPerHourCents == null ? "—" : money(p.profit.profitPerHourCents)}</td>
                    <td className="gg-right">{money(p.profit.drawsCents)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="gg-muted">* Profit is overstated where the cost of the cards sold isn't known yet.</p>
      </SectionCard>

      <div className="gg-biz-two">
        <SectionCard title="Household contribution goals">
          {(["weekly", "monthly"] as const).map((k) => {
            const g = household[k];
            return (
              <div key={k} className="gg-biz-goal">
                <div className="gg-biz-alloc__head">
                  <span>{k === "weekly" ? "This pay week" : "This month"}</span>
                  <span>
                    <strong>{moneyWhole(g.paidCents)}</strong> of {moneyWhole(g.goalCents)}
                  </span>
                </div>
                <Meter pct={g.pct} label={`${k} household goal`} />
                {g.remainingCents > 0 && (
                  <p className="gg-muted">
                    {moneyWhole(g.remainingCents)} to go
                    {g.salesNeededCents != null ? ` — about ${moneyWhole(g.salesNeededCents)} more sales at this period's margin` : ""}
                    {g.hoursNeeded != null ? `, or ${g.hoursNeeded.toFixed(1)} hours at this period's profit per hour` : ""}.
                  </p>
                )}
              </div>
            );
          })}
          <div className="gg-biz-projection">
            <strong>Weekly net profit outlook</strong>
            {household.projection.conservativeCents == null ? (
              <p className="gg-muted">
                Not enough history yet ({household.projection.sampleWeeks} of 4 weeks needed, from {household.projectionBasis}). No projection is shown rather than a guess.
              </p>
            ) : (
              <>
                <div className="gg-biz-projection__row">
                  <span>Conservative {moneyWhole(household.projection.conservativeCents)}</span>
                  <span>Expected {moneyWhole(household.projection.expectedCents)}</span>
                  <span>Optimistic {moneyWhole(household.projection.optimisticCents)}</span>
                </div>
                <p className="gg-muted">
                  From {household.projection.sampleWeeks} weeks ({household.projectionBasis}): the 25th, 50th and 75th percentile weeks. History, not a promise.
                  {household.projection.expectedCents != null && settings.weeklyHouseholdGoalCents > 0
                    ? household.projection.expectedCents >= settings.weeklyHouseholdGoalCents
                      ? " A typical week has covered the weekly household goal."
                      : " A typical week hasn't covered the weekly household goal yet."
                    : ""}
                </p>
              </>
            )}
          </div>
        </SectionCard>

        <SectionCard title="Needs your attention">
          <ul className="gg-biz-list">
            <li>
              <span>Time entries waiting for confirmation</span>
              <Button size="sm" variant={position.review.timeEntries ? "primary" : "ghost"} onClick={() => onGo("time")}>
                {position.review.timeEntries}
              </Button>
            </li>
            <li>
              <span>Statement lines to review</span>
              <Button size="sm" variant={position.review.importLines ? "primary" : "ghost"} onClick={() => onGo("money")}>
                {position.review.importLines}
              </Button>
            </li>
            <li>
              <span>Transactions flagged for review</span>
              <Button size="sm" variant={position.review.transactions ? "primary" : "ghost"} onClick={() => onGo("money")}>
                {position.review.transactions}
              </Button>
            </li>
          </ul>
          {data.upcoming.length > 0 && (
            <>
              <h3 className="gg-biz-subhead">Coming up ({settings.obligationsHorizonDays} days)</h3>
              <ul className="gg-biz-list">
                {data.upcoming.map((u) => (
                  <li key={u.id}>
                    <span>
                      {u.name} <Muted>next {u.nextDueOn}</Muted>
                    </span>
                    <span>{money(u.totalCents)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </SectionCard>
      </div>
      <p className="gg-muted gg-biz-foot">
        Figures are worked out from your recorded orders, transactions, balances and confirmed time — no estimates are hidden: estimated fees, cost of goods and taxes are labelled. Tax figures are estimates for planning, not tax advice.
      </p>
    </div>
  );
}
