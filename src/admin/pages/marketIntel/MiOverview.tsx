import { useState } from "react";
import { SectionCard, StatCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { DataTable, type Column } from "../../components/ui/DataTable";
import { EmptyState, ErrorState, TableSkeleton } from "../../components/ui/States";
import { useToast } from "../../hooks/useToast";
import { formatCents } from "../../utils/format";
import { MI_MIN_SAMPLE, STRATEGY_LABELS, formatRate, type MiPrediction, type MiStrategy } from "../../utils/marketIntel";
import { runNow, useMiView, type OverviewData } from "./miApi";
import { Change, Muted, Pnl, PredictionCard, RunLine, StageBadge } from "./MiBits";
import { day, money } from "./miFormat";

const STRATEGIES: MiStrategy[] = ["model", "momentum", "control"];

export function MiOverview({ onGo }: { onGo: (key: string) => void }) {
  const toast = useToast();
  const { data, error, reload } = useMiView<OverviewData>("overview");
  const [running, setRunning] = useState(false);

  async function run() {
    setRunning(true);
    try {
      const res = await runNow();
      toast.success(res.outcome.message);
      await reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The run failed.");
      await reload();
    } finally {
      setRunning(false);
    }
  }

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
        <TableSkeleton rows={5} cols={4} />
      </SectionCard>
    );
  }

  const at = (s: MiStrategy, h: number) => data.accuracy.byHorizon.find((b) => b.strategy === s && b.horizonDays === h);
  const m7 = at("model", 7);
  const c7 = at("control", 7);
  const model = data.portfolio.find((p) => p.strategy === "model");

  const columns: Column<MiPrediction>[] = [
    { key: "card", header: "Card", render: (p) => <PredictionCard p={p} /> },
    {
      key: "stage",
      header: "Signal",
      render: (p) => (
        <span className="gg-mi-stack">
          <StageBadge stage={p.stage} />
          <Muted>Score {p.score?.toFixed(0) ?? "—"}</Muted>
        </span>
      ),
    },
    {
      key: "price",
      header: "Now → predicted",
      align: "right",
      render: (p) => (
        <span className="gg-mi-stack gg-mi-right">
          <span>
            {money(p.entryCents)} → <strong>{money(p.targetCents)}</strong>
          </span>
          <Muted>7-day rise {p.features.c7 != null ? `${Number(p.features.c7).toFixed(0)}%` : "—"}</Muted>
        </span>
      ),
    },
  ];

  return (
    <>
      <div className="gg-statgrid">
        <StatCard label="Open predictions" value={String(data.openModelPredictions)} icon="target" caption={data.priceDate ? `As of ${day(data.priceDate)}` : "No runs yet"} onClick={() => onGo("predictions")} />
        <StatCard
          label="Model hit rate at 7 days"
          value={m7 ? formatRate(m7.hits, m7.n) : "—"}
          icon="trends"
          accent="purple"
          caption={
            !m7
              ? "Checked once predictions are a week old"
              : `${m7.hits} of ${m7.n}; random control ${c7 ? formatRate(c7.hits, c7.n) : "—"}${m7.n < MI_MIN_SAMPLE ? " · early days" : ""}`
          }
          onClick={() => onGo("accuracy")}
        />
        <StatCard
          label="Simulated profit (model)"
          value={model ? `${model.realizedCents >= 0 ? "" : "−"}${formatCents(Math.abs(model.realizedCents))}` : "—"}
          icon="dollar"
          caption={model ? `${model.closedPositions} sold · open positions ${model.unrealizedCents >= 0 ? "+" : "−"}${formatCents(Math.abs(model.unrealizedCents))} on paper` : "No positions yet"}
          onClick={() => onGo("portfolio")}
        />
        <StatCard
          label="Your cards predicted to rise"
          value={String(data.owned.cards)}
          icon="inventory"
          accent="gold"
          caption={
            !data.owned.cards
              ? "None right now"
              : data.owned.potentialIncreaseCents > 0
                ? `${data.owned.copies} copies · up to +${formatCents(data.owned.potentialIncreaseCents)} in value`
                : `${data.owned.copies} copies · already at the predicted price`
          }
          onClick={() => onGo("inventory")}
        />
      </div>

      <SectionCard
        title="Daily run"
        action={
          <Button variant="primary" size="sm" icon="trends" loading={running} disabled={running} onClick={() => void run()}>
            {running ? "Running…" : "Run now"}
          </Button>
        }
      >
        <RunLine run={data.runs[0]} running={running} />
      </SectionCard>

      <SectionCard title={data.todaysPredictions[0] ? `Newest predictions (${day(data.todaysPredictions[0].priceDate)})` : "Newest predictions"}>
        {data.todaysPredictions.length === 0 ? (
          <EmptyState
            icon="target"
            title="No predictions yet"
            message="The first run saves the price history; predictions start as soon as there's a week of prices (from day one here, using your price alerts' saved days)."
          />
        ) : (
          <>
            <DataTable columns={columns} rows={data.todaysPredictions} rowKey={(p) => String(p.id)} caption="Newest model predictions" />
            <div className="gg-mi-more">
              <Button variant="ghost" size="sm" iconRight="chevronRight" onClick={() => onGo("predictions")}>
                All predicted increases
              </Button>
            </div>
          </>
        )}
      </SectionCard>

      <SectionCard title="How each strategy is doing">
        <div className="gg-mi-tablewrap">
          <table className="gg-table gg-mi-mini">
            <caption className="gg-visually-hidden">Hit rate and simulated profit by strategy</caption>
            <thead>
              <tr>
                <th scope="col">Strategy</th>
                <th scope="col" className="gg-mi-right">Hit at 7 days</th>
                <th scope="col" className="gg-mi-right">Hit at 30 days</th>
                <th scope="col" className="gg-mi-right">Avg change at 7 days</th>
                <th scope="col" className="gg-mi-right">Simulated profit</th>
              </tr>
            </thead>
            <tbody>
              {STRATEGIES.map((s) => {
                const h7 = at(s, 7);
                const h30 = at(s, 30);
                const pf = data.portfolio.find((p) => p.strategy === s);
                return (
                  <tr key={s}>
                    <th scope="row">{STRATEGY_LABELS[s]}</th>
                    <td className="gg-mi-right">{h7 ? `${formatRate(h7.hits, h7.n)} (${h7.n})` : "—"}</td>
                    <td className="gg-mi-right">{h30 ? `${formatRate(h30.hits, h30.n)} (${h30.n})` : "—"}</td>
                    <td className="gg-mi-right">{h7 ? <Change pct={h7.avgChangePct} /> : "—"}</td>
                    <td className="gg-mi-right">{pf ? <Pnl cents={pf.realizedCents} /> : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="gg-muted gg-mi-foot">
          A hit means the card reached its target ({data.settings.targetRisePct}% above the price when predicted). Numbers in brackets are how many
          predictions have reached that checkpoint. Judge the model only once each group has {MI_MIN_SAMPLE}+.
        </p>
      </SectionCard>

      <SectionCard title="Recent runs">
        {data.runs.length === 0 ? (
          <Muted>None yet.</Muted>
        ) : (
          <ul className="gg-mi-runs">
            {data.runs.map((r) => (
              <li key={r.id}>
                <strong>{day(r.priceDate)}</strong>
                <span className={`gg-mi-runs__status gg-mi-runs__status--${r.status}`}>{r.status === "completed" ? "Done" : r.status === "failed" ? "Failed" : "Running"}</span>
                <span className="gg-muted">
                  {r.status === "failed"
                    ? r.error
                    : `${r.modelPredictions} / ${r.momentumPredictions} / ${r.controlPredictions} picks · ${r.evaluationsRecorded} checks${r.attempts > 1 ? ` · ${r.attempts} tries` : ""}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </>
  );
}
