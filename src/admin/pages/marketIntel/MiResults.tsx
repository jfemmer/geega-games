import { useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { DataTable, type Column } from "../../components/ui/DataTable";
import { Pagination } from "../../components/ui/Nav";
import { SearchInput, SelectField } from "../../components/ui/Field";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { useDebounced } from "../../hooks/useDebounced";
import {
  DEFAULT_MI_SETTINGS,
  MI_RESULT_SORTS,
  OUTCOME_LABELS,
  SELL_REASON_LABELS,
  STAGE_LABELS,
  STRATEGY_DESCRIPTIONS,
  STRATEGY_LABELS,
  formatChangePct,
  windowDay,
  type MiOutcome,
  type MiPrediction,
  type MiResultSort,
  type MiStage,
  type MiStrategy,
} from "../../utils/marketIntel";
import { useMiView, type ResultsData } from "./miApi";
import { Checkpoints, Muted, OutcomeBadge, Pnl, PredictionCard, StageBadge, TargetProgress } from "./MiBits";
import { day, money } from "./miFormat";
import { MiPredictionDetail } from "./MiPredictionDetail";

const PAGE = 50;
const HELP_KEY = "gg-mi-results-help";

/** The categories the owner asked to tell apart. */
function Summary({ data, strategy }: { data: ResultsData; strategy: MiStrategy }) {
  const count = (stage: MiStage | null, outcomes: MiOutcome[]) =>
    data.outcomes.filter((o) => o.strategy === strategy && (stage == null || o.stage === stage) && outcomes.includes(o.outcome)).reduce((n, o) => n + o.n, 0);
  const trades = data.trades.find((t) => t.strategy === strategy);
  const items = [
    { label: "Called before a spike", value: count("pre_spike", ["hit", "rose_then_fell"]), hint: "Predicted early, then reached the target" },
    { label: "Caught during a spike", value: count("in_spike", ["hit", "rose_then_fell", "failed", "pending"]), hint: "Already jumping when predicted" },
    { label: "Missed", value: count(null, ["failed"]), hint: "30 days passed without reaching the target" },
    { label: "Rose, then fell", value: count(null, ["rose_then_fell"]), hint: "Hit the target, later back below it" },
    { label: "Profitable trades", value: trades?.profitable ?? 0, hint: `of ${trades?.closed ?? 0} simulated sales, after fees and shipping` },
    { label: "Waiting", value: count(null, ["pending"]), hint: "Still inside their 30 days" },
  ];
  return (
    <ul className="gg-mi-summary" aria-label={`${STRATEGY_LABELS[strategy]} totals`}>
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

function readHelpOpen(): boolean {
  try {
    return window.localStorage.getItem(HELP_KEY) !== "closed";
  } catch {
    return true;
  }
}

/** Plain-words guide to the page; open until the owner closes it (remembered on this device). */
function HowToRead({ targetPct, windowDays }: { targetPct: number; windowDays: number }) {
  const [open, setOpen] = useState(readHelpOpen);
  return (
    <details
      className="gg-mi-explain"
      open={open}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        setOpen(next);
        try {
          window.localStorage.setItem(HELP_KEY, next ? "open" : "closed");
        } catch {
          // Private browsing: just don't remember.
        }
      }}
    >
      <summary>How to read these results</summary>
      <dl className="gg-mi-explain__list">
        <div>
          <dt>The prediction</dt>
          <dd>
            Each row is one card picked on the day shown. The claim: its TCGplayer market price will be at least {targetPct}% above the price
            that day (the <strong>target</strong>) at one of the checks within {windowDays} days. It&rsquo;s locked in when it&rsquo;s made.
          </dd>
        </div>
        <div>
          <dt>The checks</dt>
          <dd>
            1, 2, 3, 7, 14, 30 and 60 days later the real market price is recorded. Each chip is how much the price had changed since the
            prediction: <span className="gg-mi-explain__chip">1d +7%</span> means 7% higher one day later. A green chip is at or above the
            target; a dot hasn&rsquo;t been checked yet. Tap <strong>Details</strong> for each check&rsquo;s price and date.
          </dd>
        </div>
        <div>
          <dt>Outcomes</dt>
          <dd>
            <strong>Waiting</strong>: still inside the {windowDays} days. <strong>Hit target</strong>: reached it and was still there at the
            latest check. <strong>Rose, then fell</strong>: reached it, then dropped back below. <strong>Missed</strong>: {windowDays} days
            passed without reaching it.
          </dd>
        </div>
        <div>
          <dt>Is it working?</dt>
          <dd>
            Switch <strong>Strategy</strong> to see the Momentum baseline and the Random control. The model is only useful if it clearly beats
            both; Prediction Accuracy does that comparison once there&rsquo;s enough data.
          </dd>
        </div>
        <div>
          <dt>Simulated trade</dt>
          <dd>
            One pretend copy bought at the predicted price plus shipping. It sells once the price would clear fees, shipping and your margin,
            or when the {windowDays} days are up. A rise isn&rsquo;t profit: after TCGplayer&rsquo;s fees a cheap card needs to climb a lot
            more than {targetPct}%.
          </dd>
        </div>
        <div>
          <dt>Prices and TCGplayer</dt>
          <dd>
            Prices are TCGplayer&rsquo;s market price for the exact version (foil or regular), taken each morning, so a card that&rsquo;s still
            moving can be a day behind. The <strong>TCGplayer</strong> link opens that same version. <strong>Unconfirmed spike</strong> means
            today&rsquo;s price jumped in a single day on a card that rarely sells (or by more than 300%) — often one sale at a high asking
            price. Such cards are kept out of new picks until more sales confirm the price; tap <strong>Details</strong> for the numbers.
          </dd>
        </div>
      </dl>
    </details>
  );
}

/** Where a prediction stands, in words. */
function standing(p: MiPrediction, today: string | null): string {
  const at = (h: number | null) => (h == null ? "" : ` at the ${h}-day check`);
  switch (p.outcome) {
    case "hit":
      return `Reached the target${at(p.firstHitHorizon)}`;
    case "rose_then_fell":
      return `Reached it${at(p.firstHitHorizon)}, then fell back`;
    case "failed":
      return `Not reached in ${p.windowDays} days`;
    default: {
      const w = windowDay(p.priceDate, today, p.windowDays);
      if (w?.day === 0) return "Made today · first check tomorrow";
      const best = p.bestChangePct != null && p.bestChangePct > 0 ? ` · best so far ${formatChangePct(p.bestChangePct)}` : "";
      return w ? `Day ${w.day} of ${p.windowDays}${best}` : `Within ${p.windowDays} days${best}`;
    }
  }
}

export function MiResults() {
  const [strategy, setStrategy] = useState<MiStrategy>("model");
  const [outcome, setOutcome] = useState<MiOutcome | "">("");
  const [stage, setStage] = useState<MiStage | "">("");
  const [sort, setSort] = useState<MiResultSort>("newest");
  const [search, setSearch] = useState("");
  const query = useDebounced(search.trim(), 300);
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<number | null>(null);
  const sorts = MI_RESULT_SORTS.filter((s) => !s.modelOnly || strategy === "model");
  const effectiveSort: MiResultSort = sorts.some((s) => s.value === sort) ? sort : "newest";
  const { data, error, loading, reload } = useMiView<ResultsData>("results", {
    strategy,
    outcome: outcome || undefined,
    stage: stage || undefined,
    sort: effectiveSort === "newest" ? undefined : effectiveSort,
    q: query || undefined,
    limit: PAGE,
    offset: (page - 1) * PAGE,
  });
  const today = data?.priceDate ?? null;
  const targetPct = data?.rows[0]?.targetPct ?? DEFAULT_MI_SETTINGS.targetRisePct;
  const windowDays = data?.rows[0]?.windowDays ?? 30;

  const columns: Column<MiPrediction>[] = [
    {
      key: "card",
      header: "Card",
      render: (p) => (
        <PredictionCard p={p}>
          <Muted>Predicted {day(p.priceDate)}</Muted>
          <span className="gg-mi-phone-only gg-mi-badges">
            <OutcomeBadge outcome={p.outcome} />
          </span>
          <span className="gg-mi-phone-only gg-mi-standing">{standing(p, today)}</span>
          {/* Phones: the price-vs-target column hides, so it shows here at full width. */}
          <div className="gg-mi-phone-progress">
            <TargetProgress p={p} today={today} />
          </div>
        </PredictionCard>
      ),
    },
    { key: "price", header: "Price vs. target", secondary: true, render: (p) => <TargetProgress p={p} today={today} /> },
    {
      key: "outcome",
      header: "Outcome",
      secondary: true,
      render: (p) => (
        <span className="gg-mi-stack">
          <OutcomeBadge outcome={p.outcome} />
          <span className="gg-mi-standing">{standing(p, today)}</span>
          <StageBadge stage={p.stage} />
        </span>
      ),
    },
    { key: "checks", header: "Change since predicted", secondary: true, render: (p) => <Checkpoints p={p} /> },
    {
      key: "trade",
      header: "Simulated trade",
      align: "right",
      secondary: true,
      render: (p) =>
        p.sellDate ? (
          <span className="gg-mi-stack gg-mi-right">
            <Pnl cents={p.netCents} />
            <Muted>{`${p.sellReason ? SELL_REASON_LABELS[p.sellReason] : "Sold"} ${day(p.sellDate)}`}</Muted>
          </span>
        ) : (
          <span className="gg-mi-stack gg-mi-right">
            <span>Holding</span>
            <Muted>{p.profitPriceCents != null ? `sells at ${money(p.profitPriceCents)}+` : "—"}</Muted>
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

  const filtered = Boolean(outcome || stage || query);
  return (
    <SectionCard title="Prediction results">
      <HowToRead targetPct={targetPct} windowDays={windowDays} />
      <div className="gg-filters gg-mi-results-filters">
        <SearchInput
          label="Search predictions"
          placeholder="Search by card or set code"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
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
        <SelectField label="Sort" value={effectiveSort} onChange={(e) => { setSort(e.target.value as MiResultSort); setPage(1); }}>
          {sorts.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </SelectField>
      </div>
      <p className="gg-mi-lead">
        <strong>{STRATEGY_LABELS[strategy]}:</strong> {STRATEGY_DESCRIPTIONS[strategy]}
      </p>
      {error && !data ? (
        <ErrorState message={error} onRetry={() => void reload()} />
      ) : !data ? (
        <TableSkeleton rows={8} cols={4} />
      ) : (
        <>
          <Summary data={data} strategy={strategy} />
          <p className="gg-muted gg-mi-count" aria-live="polite">
            {data.total === 0
              ? "No predictions match."
              : `${data.total} prediction${data.total === 1 ? "" : "s"}${filtered ? " match" : ""}${today ? ` · prices as of ${day(today)}` : ""}`}
          </p>
          <div className={loading ? "gg-mi-loading" : undefined}>
            <DataTable
              columns={columns}
              rows={data.rows}
              rowKey={(p) => String(p.id)}
              caption="Prediction results"
              emptyContent={filtered ? "No predictions match these filters." : "No predictions yet. They appear after the first daily run."}
            />
          </div>
          {data.total > PAGE && <Pagination page={page} pageSize={PAGE} total={data.total} onPage={setPage} />}
          <p className="gg-muted gg-mi-foot">
            Every prediction is recorded before its outcome is known and can&rsquo;t be edited or deleted. Prices are TCGplayer market prices
            as published daily by Scryfall.
          </p>
        </>
      )}
      <MiPredictionDetail id={detail} onClose={() => setDetail(null)} />
    </SectionCard>
  );
}
