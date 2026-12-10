import { SectionCard } from "../../components/ui/Card";
import { Badge } from "../../components/ui/Badge";
import { EmptyState, ErrorState, TableSkeleton } from "../../components/ui/States";
import {
  MI_HORIZONS,
  MI_MIN_SAMPLE,
  OUTCOME_LABELS,
  STAGE_LABELS,
  STRATEGY_LABELS,
  formatRate,
  type MiAccuracy as Accuracy,
  type MiOutcome,
  type MiStage,
  type MiStrategy,
  type RateComparison,
} from "../../utils/marketIntel";
import { useMiView } from "./miApi";
import { Change, Muted, Pnl } from "./MiBits";
import { day } from "./miFormat";

const STRATEGIES: MiStrategy[] = ["model", "momentum", "control"];
const OUTCOMES: MiOutcome[] = ["hit", "rose_then_fell", "failed", "pending"];

function Verdict({ c, against }: { c: RateComparison | null; against: string }) {
  if (!c) return <Muted>—</Muted>;
  const pts = `${c.diffPts > 0 ? "+" : ""}${c.diffPts} pts`;
  if (!c.enoughData) return <Muted>{pts} · needs {MI_MIN_SAMPLE}+ each</Muted>;
  if (c.diffPts > 0 && c.pValue < 0.05) return <Badge tone="success">{pts} · beats {against}</Badge>;
  if (c.diffPts <= 0) return <Badge tone="danger">{pts} · not better</Badge>;
  return <Badge tone="neutral">{pts} · could be chance (p={c.pValue})</Badge>;
}

export function MiAccuracy() {
  const { data, error, reload } = useMiView<Accuracy>("accuracy");
  if (error && !data) {
    return (
      <SectionCard title="Prediction accuracy">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Prediction accuracy">
        <TableSkeleton rows={7} cols={5} />
      </SectionCard>
    );
  }
  if (data.predictions === 0) {
    return (
      <SectionCard title="Prediction accuracy">
        <EmptyState icon="target" title="Nothing to measure yet" message="Accuracy fills in as predictions reach their 1, 2, 3, 7, 14, 30 and 60-day checkpoints." />
      </SectionCard>
    );
  }
  const at = (s: MiStrategy, h: number) => data.byHorizon.find((b) => b.strategy === s && b.horizonDays === h);
  const outcome = (s: MiStrategy, stage: MiStage, o: MiOutcome) => data.outcomes.find((x) => x.strategy === s && x.stage === stage && x.outcome === o)?.n ?? 0;

  return (
    <>
      <p className="gg-muted gg-mi-asof">
        {data.predictions.toLocaleString("en-US")} predictions recorded since {day(data.firstPriceDate)}. A hit means the price was at or above the target that day.
      </p>

      <SectionCard title="Hit rate at each checkpoint">
        <div className="gg-mi-tablewrap">
          <table className="gg-table gg-mi-mini">
            <caption className="gg-visually-hidden">Hit rate by strategy and checkpoint</caption>
            <thead>
              <tr>
                <th scope="col">Checkpoint</th>
                {STRATEGIES.map((s) => (
                  <th key={s} scope="col" className="gg-mi-right">
                    {STRATEGY_LABELS[s]}
                  </th>
                ))}
                <th scope="col">Model vs control</th>
                <th scope="col">Model vs momentum</th>
              </tr>
            </thead>
            <tbody>
              {MI_HORIZONS.map((h) => {
                const cmp = data.comparisons.find((c) => c.horizonDays === h);
                return (
                  <tr key={h}>
                    <th scope="row">{h === 1 ? "1 day" : `${h} days`}</th>
                    {STRATEGIES.map((s) => {
                      const b = at(s, h);
                      return (
                        <td key={s} className="gg-mi-right">
                          {b ? (
                            <span className="gg-mi-stack gg-mi-right">
                              <strong>{formatRate(b.hits, b.n)}</strong>
                              <Muted>
                                {b.hits}/{b.n} · avg <Change pct={b.avgChangePct} />
                              </Muted>
                            </span>
                          ) : (
                            <Muted>—</Muted>
                          )}
                        </td>
                      );
                    })}
                    <td>
                      <Verdict c={cmp?.vsControl ?? null} against="chance" />
                    </td>
                    <td>
                      <Verdict c={cmp?.vsMomentum ?? null} against="momentum" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="gg-muted gg-mi-foot">
          &ldquo;Beats&rdquo; needs at least {MI_MIN_SAMPLE} checked predictions in each group and less than a 5% chance the gap is luck (one-sided
          two-proportion test). Until then, read the numbers as early signs, not proof.
        </p>
      </SectionCard>

      <SectionCard title="Outcomes">
        <div className="gg-mi-tablewrap">
          <table className="gg-table gg-mi-mini">
            <caption className="gg-visually-hidden">Outcomes by strategy and stage</caption>
            <thead>
              <tr>
                <th scope="col">Strategy</th>
                <th scope="col">Stage when predicted</th>
                {OUTCOMES.map((o) => (
                  <th key={o} scope="col" className="gg-mi-right">
                    {OUTCOME_LABELS[o]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {STRATEGIES.flatMap((s) =>
                (["pre_spike", "in_spike"] as MiStage[]).map((stage) => (
                  <tr key={`${s}-${stage}`}>
                    <th scope="row">{STRATEGY_LABELS[s]}</th>
                    <td>{STAGE_LABELS[stage]}</td>
                    {OUTCOMES.map((o) => (
                      <td key={o} className="gg-mi-right">
                        {outcome(s, stage, o)}
                      </td>
                    ))}
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      </SectionCard>

      <div className="gg-grid-2">
        <SectionCard title="Simulated trading">
          <div className="gg-mi-tablewrap">
            <table className="gg-table gg-mi-mini">
              <caption className="gg-visually-hidden">Simulated trades by strategy</caption>
              <thead>
                <tr>
                  <th scope="col">Strategy</th>
                  <th scope="col" className="gg-mi-right">Sold</th>
                  <th scope="col" className="gg-mi-right">At a profit</th>
                  <th scope="col" className="gg-mi-right">Realized</th>
                  <th scope="col" className="gg-mi-right">Return</th>
                </tr>
              </thead>
              <tbody>
                {STRATEGIES.map((s) => {
                  const t = data.trades.find((x) => x.strategy === s);
                  return (
                    <tr key={s}>
                      <th scope="row">{STRATEGY_LABELS[s]}</th>
                      <td className="gg-mi-right">{t ? `${t.closed} of ${t.positions}` : "—"}</td>
                      <td className="gg-mi-right">{t ? `${t.profitable} (${formatRate(t.profitable, t.closed)})` : "—"}</td>
                      <td className="gg-mi-right">{t ? <Pnl cents={t.realizedCents} /> : "—"}</td>
                      <td className="gg-mi-right">{t && t.closedCostCents > 0 ? <Change pct={(t.realizedCents / t.closedCostCents) * 100} /> : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </SectionCard>

        <SectionCard title="Does a higher score mean more hits?">
          {data.calibration.length === 0 ? (
            <Muted>Shows once model predictions finish their 30-day window.</Muted>
          ) : (
            <div className="gg-mi-tablewrap">
              <table className="gg-table gg-mi-mini">
                <caption className="gg-visually-hidden">Hit rate by model score</caption>
                <thead>
                  <tr>
                    <th scope="col">Score</th>
                    <th scope="col" className="gg-mi-right">Finished</th>
                    <th scope="col" className="gg-mi-right">Hit</th>
                    <th scope="col" className="gg-mi-right">Best change</th>
                  </tr>
                </thead>
                <tbody>
                  {data.calibration.map((c) => (
                    <tr key={c.band}>
                      <th scope="row">{c.band}</th>
                      <td className="gg-mi-right">{c.decided}</td>
                      <td className="gg-mi-right">{formatRate(c.hits, c.decided)}</td>
                      <td className="gg-mi-right">
                        <Change pct={c.avgBestChangePct} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>
      </div>

      <SectionCard title="Model versions">
        <ul className="gg-mi-versions">
          {data.versions.map((v) => (
            <li key={v.id}>
              <strong>
                #{v.id} {STRATEGY_LABELS[v.strategy]} · {v.code}
              </strong>{" "}
              <Muted>since {new Date(v.createdAt).toLocaleDateString("en-US")}</Muted>
              <code className="gg-mi-params">{JSON.stringify(v.params)}</code>
            </li>
          ))}
        </ul>
      </SectionCard>
    </>
  );
}
