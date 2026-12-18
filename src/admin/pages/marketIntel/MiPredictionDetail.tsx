import { Modal } from "../../components/ui/Modal";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { SELL_REASON_LABELS, STRATEGY_LABELS, addDaysIso, spikeText, type MiSellReason } from "../../utils/marketIntel";
import { useMiView, type PredictionDetail } from "./miApi";
import { CheckpointTable, OutcomeBadge, Pnl, PredictionCard, StageBadge, StrategyBadge } from "./MiBits";
import { day, money } from "./miFormat";

// One prediction's permanent record: what was claimed and when, why the model
// scored it, what happened, and its simulated trade.

const FEATURE_LABELS: [string, string, "pct" | "num"][] = [
  ["c1", "1-day change", "pct"],
  ["c3", "3-day change", "pct"],
  ["c7", "7-day change", "pct"],
  ["c14", "14-day change", "pct"],
  ["c30", "30-day change", "pct"],
  ["up7", "Up days (last 7)", "num"],
  ["down7", "Down days (last 7)", "num"],
  ["jump7", "Biggest 1-day jump", "pct"],
  ["vol14", "Daily noise (14 days)", "pct"],
  ["breadth", "Other printings rising", "num"],
];
/** What the model knew about the card besides its price (recorded from the self-tuning release on). */
const CONTEXT_LABELS: [string, string, "rank" | "num" | "yes"][] = [
  ["edhrecRank", "EDHREC rank", "rank"],
  ["printings", "Printings", "num"],
  ["reserved", "Reserved List", "yes"],
  ["commanderBanned", "Banned in Commander", "yes"],
  ["reprintSoon", "Reprint announced", "yes"],
  ["recentReprint", "Reprinted in the last 60 days", "yes"],
];
/** Score parts; the last three only when the model's weights used them. */
const SCORE_LABELS: [string, string, boolean][] = [
  ["sPersistence", "Persistence", false],
  ["sBreadth", "Breadth", false],
  ["sFinish", "Other finish rising", false],
  ["sAcceleration", "Acceleration", false],
  ["sSteadiness", "Steadiness", false],
  ["sEarly", "Early stage", false],
  ["sDemand", "Popular in Commander", true],
  ["sScarcity", "Scarcity", true],
  ["sBanned", "Banned in Commander", true],
  ["sPenalty", "Penalty", false],
];

function contextValue(v: unknown, kind: "rank" | "num" | "yes"): string {
  if (v == null) return kind === "rank" ? "Not ranked" : "—";
  if (kind === "yes") return Number(v) === 1 ? "Yes" : "No";
  return kind === "rank" ? `#${Number(v).toLocaleString("en-US")}` : String(v);
}

function Sparkline({ start, cents, entry, target }: { start: string; cents: (number | null)[]; entry: number; target: number }) {
  const pts = cents.map((c, i) => (c == null ? null : { i, c })).filter((p): p is { i: number; c: number } => p != null);
  if (pts.length < 2) return null;
  const w = 300;
  const h = 70;
  const lo = Math.min(entry, ...pts.map((p) => p.c)) * 0.97;
  const hi = Math.max(target, ...pts.map((p) => p.c)) * 1.03;
  const x = (i: number) => (i / Math.max(cents.length - 1, 1)) * w;
  const y = (c: number) => h - ((c - lo) / (hi - lo || 1)) * h;
  return (
    <figure className="gg-mi-spark">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Price from ${day(start)} to ${day(addDaysIso(start, cents.length - 1))}`}>
        <line x1={0} x2={w} y1={y(target)} y2={y(target)} className="gg-mi-spark__target" />
        <line x1={0} x2={w} y1={y(entry)} y2={y(entry)} className="gg-mi-spark__entry" />
        <polyline points={pts.map((p) => `${x(p.i)},${y(p.c)}`).join(" ")} className="gg-mi-spark__line" />
      </svg>
      <figcaption className="gg-muted">
        Market price since {day(start)}. Dashed: entry {money(entry)}; dotted: target {money(target)}.
      </figcaption>
    </figure>
  );
}

export function MiPredictionDetail({ id, onClose }: { id: number | null; onClose: () => void }) {
  return (
    <Modal open={id != null} onClose={onClose} title="Prediction record" variant="drawer" size="lg">
      {id != null && <Detail id={id} />}
    </Modal>
  );
}

function Detail({ id }: { id: number }) {
  const { data, error, reload } = useMiView<PredictionDetail>("prediction", { id });
  if (error) return <ErrorState message={error} onRetry={() => void reload()} />;
  if (!data) return <TableSkeleton rows={6} cols={2} />;
  const p = data.prediction;
  const buy = data.trades.find((t) => t.side === "buy");
  const sell = data.trades.find((t) => t.side === "sell");
  const f = p.features;
  return (
    <div className="gg-mi-detail">
      <PredictionCard p={p}>
        <span className="gg-mi-badges">
          <StrategyBadge strategy={p.strategy} />
          <StageBadge stage={p.stage} />
          <OutcomeBadge outcome={p.outcome} />
        </span>
      </PredictionCard>
      {p.spike && (
        <p className="gg-mi-warn" role="note">
          <strong>Unconfirmed spike.</strong> {spikeText(p.spike)} It&rsquo;s kept out of new picks and trends until then; this
          prediction&rsquo;s results use the price as recorded.
        </p>
      )}

      <dl className="gg-mi-dl">
        <dt>Claim</dt>
        <dd>
          At least {money(p.targetCents)} (+{p.targetPct}% on {money(p.entryCents)}) at a checkpoint within {p.windowDays} days of {day(p.priceDate)}.
        </dd>
        <dt>Recorded</dt>
        <dd>{new Date(p.recordedAt).toLocaleString("en-US")} — before any checkpoint&rsquo;s price existed.</dd>
        <dt>Model version</dt>
        <dd>
          {data.modelVersion ? `${STRATEGY_LABELS[data.modelVersion.strategy]} · ${data.modelVersion.code} (#${data.modelVersion.id})` : "—"}
          {p.score != null && ` · score ${p.score.toFixed(1)}`}
        </dd>
        {data.matched && (
          <>
            <dt>{p.strategy === "control" ? "Matched to" : "Control pick"}</dt>
            <dd>
              {data.matched.card_name} ({data.matched.set_code})
            </dd>
          </>
        )}
        <dt>Commitment</dt>
        <dd className="gg-mi-hash" title="SHA-256 of the prediction's terms and recording time, made by the database">
          {data.commitment ?? "—"}
        </dd>
      </dl>

      <h3 className="gg-mi-h3">Checkpoints</h3>
      <CheckpointTable p={p} />
      {data.path && <Sparkline start={data.path.start_date} cents={data.path.market_cents} entry={p.entryCents} target={p.targetCents} />}

      <h3 className="gg-mi-h3">Simulated trade</h3>
      <dl className="gg-mi-dl">
        <dt>Bought</dt>
        <dd>{buy ? `${day(String(buy.trade_date))} at ${money(Number(buy.price_cents))} + ${money(Number(buy.shipping_cents))} shipping` : "—"}</dd>
        <dt>Sells for a profit at</dt>
        <dd>{p.profitPriceCents != null ? `${money(p.profitPriceCents)} or more (after fees, shipping and the minimum margin)` : "—"}</dd>
        <dt>Sold</dt>
        <dd>
          {sell
            ? `${day(String(sell.trade_date))} at ${money(Number(sell.price_cents))} (${SELL_REASON_LABELS[sell.reason as MiSellReason] ?? String(sell.reason)}), ${money(Number(sell.fees_cents))} fees, ${money(Number(sell.shipping_cents))} shipping`
            : "Still held"}
        </dd>
        <dt>Result</dt>
        <dd>
          <Pnl cents={p.netCents} />
        </dd>
      </dl>

      <h3 className="gg-mi-h3">Why</h3>
      <div className="gg-mi-why">
        <dl className="gg-mi-dl gg-mi-dl--compact">
          {FEATURE_LABELS.map(([k, label, kind]) => (
            <div key={k}>
              <dt>{label}</dt>
              <dd>{f[k] == null ? "—" : kind === "pct" ? `${Number(f[k]).toFixed(1)}%` : String(f[k])}</dd>
            </div>
          ))}
          {"printings" in f &&
            CONTEXT_LABELS.map(([k, label, kind]) => (
              <div key={k}>
                <dt>{label}</dt>
                <dd>{contextValue(f[k], kind)}</dd>
              </div>
            ))}
        </dl>
        {p.strategy === "model" && (
          <dl className="gg-mi-dl gg-mi-dl--compact">
            {SCORE_LABELS.filter(([k, , optional]) => !optional || k in f).map(([k, label]) => (
              <div key={k}>
                <dt>{label}</dt>
                <dd>{f[k] == null ? "—" : `${k === "sPenalty" && Number(f[k]) > 0 ? "−" : ""}${Number(f[k]).toFixed(1)}`}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}
