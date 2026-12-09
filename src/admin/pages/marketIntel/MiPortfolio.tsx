import { useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { DataTable, type Column } from "../../components/ui/DataTable";
import { Pagination } from "../../components/ui/Nav";
import { SelectField } from "../../components/ui/Field";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { formatCents } from "../../utils/format";
import { SELL_REASON_LABELS, STRATEGY_DESCRIPTIONS, STRATEGY_LABELS, formatRate, type MiPosition, type MiStrategy } from "../../utils/marketIntel";
import { useMiView, type PortfolioData } from "./miApi";
import { CardCell, Muted, Pnl, StrategyBadge } from "./MiBits";
import { day, money } from "./miFormat";

const PAGE = 50;
const STRATEGIES: MiStrategy[] = ["model", "momentum", "control"];

export function MiPortfolio() {
  const [strategy, setStrategy] = useState<MiStrategy | "">("model");
  const [status, setStatus] = useState<"" | "open" | "closed">("");
  const [page, setPage] = useState(1);
  const { data, error, loading, reload } = useMiView<PortfolioData>("portfolio", {
    strategy: strategy || undefined,
    status: status || undefined,
    limit: PAGE,
    offset: (page - 1) * PAGE,
  });

  const columns: Column<MiPosition>[] = [
    {
      key: "card",
      header: "Card",
      render: (p) => (
        <CardCell scryfallId={p.scryfallId} name={p.cardName} setCode={p.setCode} setName={p.setName} collectorNumber={p.collectorNumber} finish={p.finish}>
          {!strategy && <StrategyBadge strategy={p.strategy} />}
          <span className="gg-mi-phone-only gg-muted">
            Bought {money(-p.buyCashCents)} · {day(p.priceDate)}
          </span>
        </CardCell>
      ),
    },
    {
      key: "bought",
      header: "Bought",
      align: "right",
      secondary: true,
      render: (p) => (
        <span className="gg-mi-stack gg-mi-right">
          <span>{money(-p.buyCashCents)}</span>
          <Muted>{day(p.priceDate)} incl. shipping</Muted>
        </span>
      ),
    },
    {
      key: "sold",
      header: "Sold / now",
      align: "right",
      render: (p) =>
        p.sellDate ? (
          <span className="gg-mi-stack gg-mi-right">
            <span>{money(p.sellCashCents)}</span>
            <Muted>
              {p.sellReason ? SELL_REASON_LABELS[p.sellReason] : ""} {day(p.sellDate)} at {money(p.sellPriceCents)}
            </Muted>
          </span>
        ) : (
          <span className="gg-mi-stack gg-mi-right">
            <span>{money(p.markCents)}</span>
            <Muted>if sold at {money(p.lastCents)} ({day(p.lastDate)})</Muted>
          </span>
        ),
    },
    {
      key: "pnl",
      header: "Profit",
      align: "right",
      render: (p) => (p.sellDate ? <Pnl cents={p.netCents} /> : <span className="gg-mi-stack gg-mi-right"><Pnl cents={p.markCents != null ? p.markCents + p.buyCashCents : null} /><Muted>on paper</Muted></span>),
    },
  ];

  return (
    <>
      {error && !data ? (
        <SectionCard title="Simulated portfolio">
          <ErrorState message={error} onRetry={() => void reload()} />
        </SectionCard>
      ) : !data ? (
        <SectionCard title="Simulated portfolio">
          <TableSkeleton rows={6} cols={4} />
        </SectionCard>
      ) : (
        <>
          <div className="gg-mi-strats">
            {STRATEGIES.map((s) => {
              const sum = data.summary.find((x) => x.strategy === s);
              return (
                <section key={s} className="gg-card gg-mi-strat">
                  <h2 className="gg-mi-strat__title">
                    <StrategyBadge strategy={s} />
                  </h2>
                  <p className="gg-muted gg-mi-strat__desc">{STRATEGY_DESCRIPTIONS[s]}</p>
                  {!sum ? (
                    <Muted>No positions yet.</Muted>
                  ) : (
                    <dl className="gg-mi-dl gg-mi-dl--compact">
                      <div>
                        <dt>Realized</dt>
                        <dd>
                          <Pnl cents={sum.realizedCents} />
                        </dd>
                      </div>
                      <div>
                        <dt>Open, on paper</dt>
                        <dd>
                          <Pnl cents={sum.unrealizedCents} />
                        </dd>
                      </div>
                      <div>
                        <dt>Spent</dt>
                        <dd>{formatCents(sum.investedCents)}</dd>
                      </div>
                      <div>
                        <dt>Sold at a profit</dt>
                        <dd>
                          {sum.winners} of {sum.closedPositions} ({formatRate(sum.winners, sum.closedPositions)})
                        </dd>
                      </div>
                      <div>
                        <dt>Open</dt>
                        <dd>{sum.openPositions}</dd>
                      </div>
                    </dl>
                  )}
                </section>
              );
            })}
          </div>
          <SectionCard title="Positions">
            <div className="gg-filters">
              <SelectField label="Strategy" value={strategy} onChange={(e) => { setStrategy(e.target.value as MiStrategy | ""); setPage(1); }}>
                <option value="">All strategies</option>
                {STRATEGIES.map((s) => (
                  <option key={s} value={s}>
                    {STRATEGY_LABELS[s]}
                  </option>
                ))}
              </SelectField>
              <SelectField label="Status" value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setPage(1); }}>
                <option value="">Open and sold</option>
                <option value="open">Open</option>
                <option value="closed">Sold</option>
              </SelectField>
            </div>
            <div className={loading ? "gg-mi-loading" : undefined}>
              <DataTable columns={columns} rows={data.positions} rowKey={(p) => String(p.id)} caption="Simulated positions" emptyContent="No positions match." />
            </div>
            {data.total > PAGE && <Pagination page={page} pageSize={PAGE} total={data.total} onPage={setPage} />}
            <p className="gg-muted gg-mi-foot">
              One copy per prediction, bought at the market price on the day it was predicted (plus shipping to you). It sells the first day its
              price would clear your minimum margin after selling fees and shipping out; otherwise when the 30-day window ends. No real money moves.
            </p>
          </SectionCard>
        </>
      )}
    </>
  );
}
