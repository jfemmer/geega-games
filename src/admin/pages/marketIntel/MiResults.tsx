import { useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { DataTable, type Column } from "../../components/ui/DataTable";
import { Pagination } from "../../components/ui/Nav";
import { SelectField } from "../../components/ui/Field";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { OUTCOME_LABELS, SELL_REASON_LABELS, STAGE_LABELS, STRATEGY_LABELS, type MiOutcome, type MiPrediction, type MiStage, type MiStrategy } from "../../utils/marketIntel";
import { useMiView, type ResultsData } from "./miApi";
import { Checkpoints, Muted, OutcomeBadge, Pnl, PredictionCard, StageBadge } from "./MiBits";
import { day, money } from "./miFormat";
import { MiPredictionDetail } from "./MiPredictionDetail";

const PAGE = 50;

/** The categories the owner asked to tell apart. */
function Summary({ data, strategy }: { data: ResultsData; strategy: MiStrategy }) {
  const count = (stage: MiStage | null, outcomes: MiOutcome[]) =>
    data.outcomes.filter((o) => o.strategy === strategy && (stage == null || o.stage === stage) && outcomes.includes(o.outcome)).reduce((n, o) => n + o.n, 0);
  const trades = data.trades.find((t) => t.strategy === strategy);
  const items = [
    { label: "Called before a spike", value: count("pre_spike", ["hit", "rose_then_fell"]), hint: "Predicted early, then reached the target" },
    { label: "Caught during a spike", value: count("in_spike", ["hit", "rose_then_fell", "failed", "pending"]), hint: "Already jumping when predicted" },
    { label: "Missed", value: count(null, ["failed"]), hint: "No target within 30 days" },
    { label: "Rose, then fell", value: count(null, ["rose_then_fell"]), hint: "Hit the target, later back below it" },
    { label: "Profitable trades", value: trades?.profitable ?? 0, hint: `of ${trades?.closed ?? 0} simulated sales, after fees and shipping` },
    { label: "Waiting", value: count(null, ["pending"]), hint: "Inside the 30-day window" },
  ];
  return (
    <ul className="gg-mi-summary">
      {items.map((i) => (
        <li key={i.label}>
          <span className="gg-mi-summary__value">{i.value}</span>
          <span className="gg-mi-summary__label">{i.label}</span>
          <span className="gg-mi-summary__hint">{i.hint}</span>
        </li>
      ))}
    </ul>
  );
}

export function MiResults() {
  const [strategy, setStrategy] = useState<MiStrategy>("model");
  const [outcome, setOutcome] = useState<MiOutcome | "">("");
  const [stage, setStage] = useState<MiStage | "">("");
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<number | null>(null);
  const { data, error, loading, reload } = useMiView<ResultsData>("results", {
    strategy,
    outcome: outcome || undefined,
    stage: stage || undefined,
    limit: PAGE,
    offset: (page - 1) * PAGE,
  });

  const columns: Column<MiPrediction>[] = [
    {
      key: "card",
      header: "Card",
      render: (p) => (
        <PredictionCard p={p}>
          <Muted>
            {day(p.priceDate)} · {money(p.entryCents)} → {money(p.targetCents)}
          </Muted>
          <span className="gg-mi-phone-only gg-mi-badges">
            <OutcomeBadge outcome={p.outcome} />
          </span>
        </PredictionCard>
      ),
    },
    {
      key: "outcome",
      header: "Outcome",
      secondary: true,
      render: (p) => (
        <span className="gg-mi-stack">
          <OutcomeBadge outcome={p.outcome} />
          <StageBadge stage={p.stage} />
        </span>
      ),
    },
    { key: "checks", header: "Checkpoints", secondary: true, render: (p) => <Checkpoints p={p} /> },
    {
      key: "trade",
      header: "Simulated trade",
      align: "right",
      render: (p) => (
        <span className="gg-mi-stack gg-mi-right">
          <Pnl cents={p.netCents} />
          <Muted>{p.sellReason ? `${SELL_REASON_LABELS[p.sellReason]} ${day(p.sellDate)}` : "Held"}</Muted>
        </span>
      ),
    },
    {
      key: "more",
      header: "",
      align: "right",
      render: (p) => (
        <Button size="sm" variant="ghost" icon="eye" onClick={() => setDetail(p.id)} aria-label={`Details for ${p.cardName}`}>
          <span className="gg-mi-hide-sm">Details</span>
        </Button>
      ),
    },
  ];

  return (
    <SectionCard title="Prediction results">
      <div className="gg-filters">
        <SelectField label="Strategy" value={strategy} onChange={(e) => { setStrategy(e.target.value as MiStrategy); setPage(1); }}>
          {(["model", "momentum", "control"] as MiStrategy[]).map((s) => (
            <option key={s} value={s}>
              {STRATEGY_LABELS[s]}
            </option>
          ))}
        </SelectField>
        <SelectField label="Outcome" value={outcome} onChange={(e) => { setOutcome(e.target.value as MiOutcome | ""); setPage(1); }}>
          <option value="">All outcomes</option>
          {(Object.keys(OUTCOME_LABELS) as MiOutcome[]).map((o) => (
            <option key={o} value={o}>
              {OUTCOME_LABELS[o]}
            </option>
          ))}
        </SelectField>
        <SelectField label="Stage" value={stage} onChange={(e) => { setStage(e.target.value as MiStage | ""); setPage(1); }}>
          <option value="">All stages</option>
          {(Object.keys(STAGE_LABELS) as MiStage[]).map((s) => (
            <option key={s} value={s}>
              {STAGE_LABELS[s]}
            </option>
          ))}
        </SelectField>
      </div>
      {error && !data ? (
        <ErrorState message={error} onRetry={() => void reload()} />
      ) : !data ? (
        <TableSkeleton rows={8} cols={4} />
      ) : (
        <>
          <Summary data={data} strategy={strategy} />
          <div className={loading ? "gg-mi-loading" : undefined}>
            <DataTable columns={columns} rows={data.rows} rowKey={(p) => String(p.id)} caption="Prediction results" emptyContent="No predictions match these filters yet." />
          </div>
          {data.total > PAGE && <Pagination page={page} pageSize={PAGE} total={data.total} onPage={setPage} />}
          <p className="gg-muted gg-mi-foot">
            Every prediction is recorded before its outcome is known and can&rsquo;t be edited or deleted. Checkpoints are 1, 2, 3, 7, 14, 30 and 60 days
            after the price day; a green chip means the price was at or above the target that day.
          </p>
        </>
      )}
      <MiPredictionDetail id={detail} onClose={() => setDetail(null)} />
    </SectionCard>
  );
}
