import type { ReactNode } from "react";
import { Badge } from "../../components/ui/Badge";
import { Icon } from "../../components/ui/Icon";
import { formatCents } from "../../utils/format";
import { scryfallCardUrl } from "../../utils/priceWatch";
import { day, money } from "./miFormat";
import {
  ACTION_LABELS,
  FINISH_SHORT,
  MI_HORIZONS,
  OUTCOME_LABELS,
  STAGE_LABELS,
  STRATEGY_LABELS,
  formatChangePct,
  scryfallImageUrl,
  type MiAction,
  type MiFinish,
  type MiOutcome,
  type MiPrediction,
  type MiRun,
  type MiStage,
  type MiStrategy,
} from "../../utils/marketIntel";
import type { BadgeTone } from "../../utils/labels";

// Small pieces shared by the Market Intelligence pages.


export function CardCell({
  scryfallId,
  name,
  setCode,
  setName,
  collectorNumber,
  finish,
  children,
}: {
  scryfallId: string;
  name: string;
  setCode: string;
  setName?: string | null;
  collectorNumber: string;
  finish: MiFinish;
  children?: ReactNode;
}) {
  return (
    <div className="gg-cardcell gg-mi-card">
      <img className="gg-cardcell__img gg-mi-card__img" src={scryfallImageUrl(scryfallId)} alt="" width={34} height={47} loading="lazy" />
      <div className="gg-cardcell__text">
        <a className="gg-cardcell__name" href={scryfallCardUrl(setCode, collectorNumber)} target="_blank" rel="noopener noreferrer" title="Open on Scryfall">
          {name}
        </a>
        <span className="gg-cardcell__set">
          {setName ?? setCode} · #{collectorNumber}
          {finish !== "nonfoil" && <Badge tone="gold">{FINISH_SHORT[finish]}</Badge>}
        </span>
        {children}
      </div>
    </div>
  );
}

export function PredictionCard({ p, children }: { p: MiPrediction; children?: ReactNode }) {
  return (
    <CardCell scryfallId={p.scryfallId} name={p.cardName} setCode={p.setCode} setName={p.setName} collectorNumber={p.collectorNumber} finish={p.finish}>
      {children}
    </CardCell>
  );
}

export function Change({ pct, digits = 1 }: { pct: number | null | undefined; digits?: number }) {
  if (pct == null) return <span className="gg-muted">—</span>;
  const tone: BadgeTone = pct > 0 ? "success" : pct < 0 ? "danger" : "neutral";
  return <Badge tone={tone}>{formatChangePct(pct, digits)}</Badge>;
}

export function StageBadge({ stage }: { stage: MiStage }) {
  return <Badge tone={stage === "pre_spike" ? "purple" : "warning"}>{STAGE_LABELS[stage]}</Badge>;
}

const OUTCOME_TONES: Record<MiOutcome, BadgeTone> = { pending: "neutral", hit: "success", rose_then_fell: "warning", failed: "danger" };
export function OutcomeBadge({ outcome }: { outcome: MiOutcome }) {
  return <Badge tone={OUTCOME_TONES[outcome]} dot>{OUTCOME_LABELS[outcome]}</Badge>;
}

const STRATEGY_TONES: Record<MiStrategy, BadgeTone> = { model: "purple", momentum: "info", control: "neutral" };
export function StrategyBadge({ strategy }: { strategy: MiStrategy }) {
  return <Badge tone={STRATEGY_TONES[strategy]}>{STRATEGY_LABELS[strategy]}</Badge>;
}

const ACTION_TONES: Record<MiAction, BadgeTone> = { hold: "purple", monitor: "neutral", sell: "gold", acquire: "success" };
export function ActionBadge({ action }: { action: MiAction }) {
  return <Badge tone={ACTION_TONES[action]}>{ACTION_LABELS[action]}</Badge>;
}

/** Profit or loss, colored. */
export function Pnl({ cents }: { cents: number | null | undefined }) {
  if (cents == null) return <span className="gg-muted">—</span>;
  const cls = cents > 0 ? "gg-mi-pos" : cents < 0 ? "gg-mi-neg" : "";
  return <span className={cls}>{cents > 0 ? "+" : cents < 0 ? "−" : ""}{formatCents(Math.abs(cents))}</span>;
}

/** The 7 checkpoints as chips: change at each, highlighted when the target was reached. */
export function Checkpoints({ p }: { p: MiPrediction }) {
  return (
    <ol className="gg-mi-checks" aria-label="Checkpoints">
      {MI_HORIZONS.map((h) => {
        const c = p.checkpoints[String(h)];
        const label = h === 1 ? "1d" : `${h}d`;
        if (!c) {
          return (
            <li key={h} className="gg-mi-check gg-mi-check--pending" title={`${label}: not checked yet`}>
              <span className="gg-mi-check__h">{label}</span>
              <span className="gg-mi-check__v">·</span>
            </li>
          );
        }
        const tone = c.hit ? "hit" : c.changePct == null ? "none" : c.changePct > 0 ? "up" : c.changePct < 0 ? "down" : "flat";
        return (
          <li
            key={h}
            className={`gg-mi-check gg-mi-check--${tone}`}
            title={`${label} (${day(c.date)}): ${c.cents == null ? "no price" : `${money(c.cents)}, ${formatChangePct(c.changePct)}`}${c.hit ? " — target reached" : ""}`}
          >
            <span className="gg-mi-check__h">{label}</span>
            <span className="gg-mi-check__v">{c.changePct == null ? "n/a" : formatChangePct(c.changePct, 0)}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** One line about the latest run. */
export function RunLine({ run, running }: { run: MiRun | null | undefined; running?: boolean }) {
  if (running) return <p className="gg-muted">Running: reading today&rsquo;s prices from Scryfall. This takes up to a minute or two.</p>;
  if (!run) {
    return (
      <p className="gg-muted">
        No runs yet. It runs on its own every morning (about 9:40 AM Central, with a retry in the afternoon), or tap Run now.
      </p>
    );
  }
  if (run.status === "running") {
    return (
      <div className="gg-mi-run">
        <Badge tone="info" dot>Running</Badge>
        <span>Prices from {day(run.priceDate)}.</span>
      </div>
    );
  }
  if (run.status === "failed") {
    return (
      <div className="gg-mi-run">
        <Badge tone="danger" dot>Last run failed</Badge>
        <span>
          {day(run.priceDate)}: {run.error ?? "Unknown error."} The afternoon run retries it, or tap Run now.
        </span>
      </div>
    );
  }
  return (
    <div className="gg-mi-run">
      <Badge tone="success" dot>Up to date</Badge>
      <span>
        Prices from {day(run.priceDate)}: {run.modelPredictions} model predictions, {run.momentumPredictions} momentum and{" "}
        {run.controlPredictions} control picks recorded; {run.evaluationsRecorded} checkpoints checked
        {run.exitsRecorded > 0 ? `, ${run.exitsRecorded} simulated sales` : ""}.
        {run.sourcingStatus !== "completed" && run.sourcingNote ? ` ${run.sourcingNote}` : ""}
      </span>
    </div>
  );
}

export function ExperimentNote() {
  return (
    <div className="gg-mi-note" role="note">
      <Icon name="info" size={16} />
      <span>
        <strong>Experimental.</strong> Everything here is informational and uses simulated money. Nothing changes your prices,
        listings, inventory or purchases.
      </span>
    </div>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  return <span className="gg-muted">{children}</span>;
}
