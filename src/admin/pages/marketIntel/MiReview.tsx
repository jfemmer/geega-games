import { useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { SelectField } from "../../components/ui/Field";
import { EmptyState, ErrorState, TableSkeleton } from "../../components/ui/States";
import { useToast } from "../../hooks/useToast";
import { formatChangePct } from "../../utils/marketIntel";
import {
  EVIDENCE_LABELS,
  REVIEW_MAX_P,
  REVIEW_MIN_GAIN_PTS,
  REVIEW_MIN_PICKS,
  SELF_TUNE_MIN_DAYS,
  UNDO_BLOCK_DAYS,
  VARIANT_STATUS_LABELS,
  pctText,
  type ReviewChange,
  type ReviewReport,
  type ReviewSignalRow,
  type VariantStatus,
} from "../../utils/marketIntelReview";
import type { BadgeTone } from "../../utils/labels";
import { adoptSuggestion, useMiView, type ReviewData } from "./miApi";
import { CardCell, Muted, OutcomeBadge } from "./MiBits";
import { day, money } from "./miFormat";

// Market Intelligence → Daily Review: what made predictions work, learned
// each morning from every card the model scored; whether a different
// weighting (including one fitted to the data) would have picked better; and
// self-tuning: with it on, the model adopts a proven setting itself and goes
// back if a change does worse. Off, a proven setting waits for the owner's
// "Start using it".

const STATUS_TONES: Record<VariantStatus, BadgeTone> = {
  proven: "success",
  better_unproven: "info",
  same: "neutral",
  testing: "neutral",
  worse: "danger",
};

function EvidenceBadge({ s }: { s: ReviewSignalRow }) {
  const tone: BadgeTone = s.evidence === "early" ? "neutral" : s.evidence === "some" ? "warning" : s.lift >= 1 ? "success" : "danger";
  return <Badge tone={tone}>{EVIDENCE_LABELS[s.evidence]}</Badge>;
}

function Reasons({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="gg-mi-reasons" aria-label="Signals that day">
      {items.map((r) => (
        <li key={r}>{r}</li>
      ))}
    </ul>
  );
}

function rate(hits: number, n: number) {
  return n > 0 ? hits / n : null;
}

/** Exactly what a change does to the weights, one line each. */
function ChangeList({ lines, label }: { lines?: string[]; label: string }) {
  if (!lines || lines.length === 0) return null;
  return (
    <ul className="gg-mi-changelist" aria-label={label}>
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

const CHANGE_KINDS: Record<ReviewChange["kind"], string> = {
  adopted: "Changed to",
  reverted: "Went back to",
  reset: "Reset to",
};

/** Self-tuning: on or off, what changed today, what it has learned, and every change so far. */
function SelfTuning({ r }: { r: ReviewReport }) {
  const st = r.selfTuning;
  if (!st) return null;
  const learning = r.learning;
  return (
    <SectionCard
      title="Self-tuning"
      action={<Badge tone={st.on ? "success" : "neutral"}>{st.on ? "On" : "Off"}</Badge>}
      className="gg-mi-selftune"
    >
      {r.autoChange && (
        <div className="gg-mi-callout" role="status">
          <p>
            <strong>{r.autoChange.kind === "reverted" ? "The model went back by itself today." : "The model changed itself today."}</strong> It now
            uses <strong>{r.autoChange.label}</strong> from the next run
            {r.autoChange.rate != null && r.autoChange.currentRate != null
              ? `: ${pctText(r.autoChange.rate)} of its picks reached the target vs ${pctText(r.autoChange.currentRate)}.`
              : "."}
          </p>
          {r.autoChange.details && r.autoChange.details.length > 0 && (
            <>
              <p className="gg-mi-callout__sub">What changed:</p>
              <ChangeList lines={r.autoChange.details} label="What changed today" />
            </>
          )}
        </div>
      )}
      <p>
        {st.on ? (
          <>
            The model adopts a setting the review has proven better by itself, at most once every {SELF_TUNE_MIN_DAYS} days, and goes back to the
            previous weights as soon as they prove better than a change.
            {st.nextPossible && !r.autoChange && ` The next change can happen from ${day(st.nextPossible)}.`}
          </>
        ) : (
          <>Off: proven settings are only suggested, and the model changes when you start one. Turn it on in Settings.</>
        )}
      </p>

      <h3 className="gg-mi-h3">What it has learned</h3>
      {r.learned ? (
        <>
          <p>
            Fitted to {r.learned.examples.toLocaleString("en-US")} graded cards ({r.learned.hits.toLocaleString("en-US")} reached the target) at{" "}
            {r.learned.horizon}-day results
            {r.learned.usedContext ? ", including popularity, printings, Commander bans and reprints" : ", from price movement only so far"}. Compared with
            the original model it would:
          </p>
          {r.learned.lines.length > 0 ? (
            <ul className="gg-mi-sources">
              {r.learned.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <p className="gg-muted">Keep the original weights.</p>
          )}
          <p className="gg-muted gg-mi-foot">
            This is the &ldquo;Learned from the data&rdquo; row under Testing better settings. Each day it&rsquo;s tested on, it uses only what was known
            before that day, so its results are what it would have done live.
          </p>
        </>
      ) : learning ? (
        <p className="gg-muted">
          It starts learning once it has {learning.needExamples.toLocaleString("en-US")} graded cards with at least {learning.needHits} that reached the
          target ({learning.examples.toLocaleString("en-US")} and {learning.hits.toLocaleString("en-US")} so far, at {learning.horizon}-day results). Each
          day adds about 1,700.
        </p>
      ) : (
        <p className="gg-muted">It starts learning once the first results are graded.</p>
      )}

      <h3 className="gg-mi-h3">Changes</h3>
      {r.changes && r.changes.length > 0 ? (
        <div className="gg-mi-tablewrap">
          <table className="gg-table gg-mi-mini gg-mi-changes">
            <caption className="gg-visually-hidden">Changes to the model's weights</caption>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Change</th>
                <th scope="col">By</th>
                <th scope="col" className="gg-mi-right gg-mi-hide-sm">Hit rate</th>
              </tr>
            </thead>
            <tbody>
              {r.changes.map((c) => (
                <tr key={`${c.date}|${c.kind}|${c.toKey}`}>
                  <th scope="row">{day(c.date)}</th>
                  <td>
                    {CHANGE_KINDS[c.kind]} {c.label}
                    <ChangeList lines={c.details} label={`What changed on ${day(c.date)}`} />
                  </td>
                  <td>{c.auto ? "Self-tuning" : "You"}</td>
                  <td className="gg-mi-right gg-mi-hide-sm">
                    {c.rate != null && c.currentRate != null ? `${pctText(c.rate)} vs ${pctText(c.currentRate)}` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="gg-muted">None yet: the model still uses {r.current.label === "Original model (heuristic-v1)" ? "its original weights" : r.current.label}.</p>
      )}
      <p className="gg-muted gg-mi-foot">
        Every change takes effect from the next run as a new model version; predictions already recorded keep theirs. A change that was undone isn&rsquo;t
        made again for {UNDO_BLOCK_DAYS} days.
      </p>
    </SectionCard>
  );
}

export function MiReview() {
  const toast = useToast();
  const [date, setDate] = useState("");
  const [confirming, setConfirming] = useState(false);
  const { data, error, loading, reload } = useMiView<ReviewData>("review", { date: date || undefined });

  if (error && !data) {
    return (
      <SectionCard title="Daily review">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Daily review">
        <TableSkeleton rows={6} cols={3} />
      </SectionCard>
    );
  }
  const r = data.report;
  if (!r) {
    return (
      <SectionCard title="Daily review">
        <EmptyState
          icon="target"
          title="No review yet"
          message="The first Daily Review is written by the next morning run (about 9:40 AM Central). It needs a week of results before it has anything to learn from."
        />
      </SectionCard>
    );
  }

  const isLatest = data.date === data.latest;
  const H = r.horizon;
  const target = `+${r.targetPct}%`;

  async function adopt() {
    if (!r?.suggestion || !data?.date) return;
    try {
      const res = await adoptSuggestion(r.suggestion.variant, data.date);
      toast.success(res.outcome.message);
      setConfirming(false);
      await reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't change the model.");
      setConfirming(false);
      await reload();
    }
  }

  const helps = r.signals.filter((s) => s.evidence !== "early" && s.lift >= 1.15).slice(0, 5);
  const hurts = r.signals.filter((s) => s.evidence !== "early" && s.lift <= 0.87).slice(0, 4);

  return (
    <div className={`gg-mi-review${loading ? " gg-mi-loading" : ""}`}>
      <SectionCard
        title={`Daily review · ${day(r.date)}`}
        action={
          data.dates.length > 1 ? (
            <SelectField label="Review" value={data.date ?? ""} onChange={(e) => setDate(e.target.value === data.latest ? "" : e.target.value)}>
              {data.dates.map((d) => (
                <option key={d} value={d}>
                  {day(d)}
                  {d === data.latest ? " (latest)" : ""}
                </option>
              ))}
            </SelectField>
          ) : undefined
        }
      >
        <ul className="gg-mi-lessons">
          {r.lessons.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        <p className="gg-muted gg-mi-foot">
          {H
            ? `Learning from ${r.cards.toLocaleString("en-US")} scored cards over ${r.days} day${r.days === 1 ? "" : "s"} of ${H}-day results. `
            : ""}
          Current model: <strong>{r.current.label}</strong>
          {r.current.adoptedAt ? `, in use since ${day(r.current.adoptedAt.slice(0, 10))}` : ""}.
          {r.upcoming.length > 0 && ` ${r.upcoming.join(" ")}`}
        </p>
        {!isLatest && <p className="gg-mi-warn">This is an older review. Choose the latest to act on its suggestions.</p>}
      </SectionCard>

      <SelfTuning r={r} />

      {r.suggestion && !r.autoChange && (
        <SectionCard title="Suggested change" className="gg-mi-suggest">
          <p className="gg-mi-suggest__title">{r.suggestion.label}</p>
          <p className="gg-muted">{r.suggestion.description}</p>
          {r.suggestion.changes && r.suggestion.changes.length > 0 && (
            <>
              <p className="gg-mi-callout__sub">What it would change:</p>
              <ChangeList lines={r.suggestion.changes} label="What it would change" />
            </>
          )}
          <p>
            Over {r.suggestion.days} days of {r.suggestion.horizon}-day results, its top {r.perDay} picks a day reached {target}{" "}
            <strong>{pctText(rate(r.suggestion.hits, r.suggestion.picks))}</strong> of the time ({r.suggestion.hits} of {r.suggestion.picks}), vs{" "}
            <strong>{pctText(rate(r.suggestion.currentHits, r.suggestion.currentPicks))}</strong> for the current model ({r.suggestion.currentHits} of{" "}
            {r.suggestion.currentPicks}). It did better in both the older and the newer half of those days, and the chance that&rsquo;s a fluke is under{" "}
            {Math.max(r.suggestion.pValue * 100, 0.1).toFixed(1)}%.
          </p>
          <p className="gg-muted">
            {r.selfTuning?.on && r.selfTuning.nextPossible
              ? `Self-tuning will start it by itself from ${day(r.selfTuning.nextPossible)} if it's still proven then (changes are at least ${SELF_TUNE_MIN_DAYS} days apart). `
              : ""}
            Starting it makes a new model version from the next run. Predictions already recorded keep their version, results stay comparable, and
            you can go back to the original weights in Settings at any time.
          </p>
          {isLatest ? (
            <div className="gg-mi-save">
              <Button icon="check" onClick={() => setConfirming(true)}>
                Start using it
              </Button>
            </div>
          ) : (
            <p className="gg-mi-warn">Open the latest review to start using a suggestion.</p>
          )}
          <ConfirmDialog
            open={confirming}
            title="Change the model?"
            message={`From the next run, the model will use "${r.suggestion.label}". Recorded predictions keep their version, and you can switch back in Settings.`}
            confirmLabel="Start using it"
            onConfirm={adopt}
            onCancel={() => setConfirming(false)}
          />
        </SectionCard>
      )}

      {H != null && (
        <>
          <SectionCard title={`Is the model better than chance? (${H}-day results)`}>
            <div className="gg-mi-tablewrap">
              <table className="gg-table gg-mi-mini">
                <caption className="gg-visually-hidden">How each group did</caption>
                <thead>
                  <tr>
                    <th scope="col">Group</th>
                    <th scope="col" className="gg-mi-right">Cards</th>
                    <th scope="col" className="gg-mi-right">
                      Reached {target}
                    </th>
                    <th scope="col" className="gg-mi-right gg-mi-hide-sm">Average best rise</th>
                  </tr>
                </thead>
                <tbody>
                  {r.groups.map((g) => (
                    <tr key={g.id} className={g.id === "model" ? "gg-mi-row-strong" : undefined}>
                      <th scope="row">{g.label}</th>
                      <td className="gg-mi-right">{g.n.toLocaleString("en-US")}</td>
                      <td className="gg-mi-right">
                        {pctText(rate(g.hits, g.n))} <Muted>({g.hits.toLocaleString("en-US")})</Muted>
                      </td>
                      <td className="gg-mi-right gg-mi-hide-sm">{g.avgBestPct == null ? "—" : formatChangePct(g.avgBestPct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="gg-muted gg-mi-foot">
              &ldquo;Reached {target}&rdquo; means the TCGplayer market price was at least {target} above that day&rsquo;s at a check (1, 2, 3, 7, 14
              or 30 days) within {H} days. The model has to beat every rising card (chance) and the biggest risers (the simple strategy) to be worth
              anything.
            </p>
          </SectionCard>

          <SectionCard title="What made predictions work">
            {helps.length === 0 && hurts.length === 0 ? (
              <p className="gg-muted">No signal stands out yet. Each day adds about 1,700 graded cards, so this sharpens quickly.</p>
            ) : (
              <div className="gg-mi-signals">
                {helps.length > 0 && (
                  <div>
                    <h3 className="gg-mi-h3">Worked</h3>
                    <ul className="gg-mi-signal-list">
                      {helps.map((s) => (
                        <li key={`${s.signal}:${s.bucket}`}>
                          <span>{s.sentence}</span> <EvidenceBadge s={s} />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {hurts.length > 0 && (
                  <div>
                    <h3 className="gg-mi-h3">Didn&rsquo;t work</h3>
                    <ul className="gg-mi-signal-list">
                      {hurts.map((s) => (
                        <li key={`${s.signal}:${s.bucket}`}>
                          <span>{s.sentence}</span> <EvidenceBadge s={s} />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
            {r.signals.length > 0 && (
              <details className="gg-mi-explain gg-mi-allsignals">
                <summary>Every signal</summary>
                <div className="gg-mi-tablewrap">
                  <table className="gg-table gg-mi-mini">
                    <caption className="gg-visually-hidden">Hit rate by signal</caption>
                    <thead>
                      <tr>
                        <th scope="col">Signal</th>
                        <th scope="col">Group</th>
                        <th scope="col" className="gg-mi-right">Cards</th>
                        <th scope="col" className="gg-mi-right">Hit rate</th>
                        <th scope="col" className="gg-mi-right">vs average</th>
                        <th scope="col">Evidence</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...r.signals]
                        .sort((a, b) => a.signalLabel.localeCompare(b.signalLabel) || b.lift - a.lift)
                        .map((s) => (
                          <tr key={`${s.signal}:${s.bucket}`}>
                            <th scope="row">{s.signalLabel}</th>
                            <td>{s.bucketLabel}</td>
                            <td className="gg-mi-right">{s.n.toLocaleString("en-US")}</td>
                            <td className="gg-mi-right">{pctText(s.rate)}</td>
                            <td className="gg-mi-right">{s.lift.toFixed(1)}×</td>
                            <td>{EVIDENCE_LABELS[s.evidence]}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </SectionCard>

          <SectionCard title="Does a higher score mean better odds?">
            <div className="gg-mi-tablewrap">
              <table className="gg-table gg-mi-mini gg-mi-bands">
                <caption className="gg-visually-hidden">Hit rate by score</caption>
                <thead>
                  <tr>
                    <th scope="col">Score</th>
                    <th scope="col" className="gg-mi-right">Cards</th>
                    <th scope="col" className="gg-mi-right">Reached {target}</th>
                    <th scope="col" aria-hidden="true" className="gg-mi-hide-sm" />
                  </tr>
                </thead>
                <tbody>
                  {r.calibration.map((c) => (
                    <tr key={c.band}>
                      <th scope="row">{c.label}</th>
                      <td className="gg-mi-right">{c.n.toLocaleString("en-US")}</td>
                      <td className="gg-mi-right">{pctText(c.rate)}</td>
                      <td aria-hidden="true" className="gg-mi-hide-sm">
                        <span className="gg-mi-bar">
                          <span style={{ width: `${Math.min(100, (c.rate ?? 0) * 100 * 3)}%` }} />
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="gg-muted gg-mi-foot">A useful score hits more often as it goes up. Picks need {r.current.threshold ?? 55} or more.</p>
          </SectionCard>

          <SectionCard title="Testing better settings">
            {r.variants.length === 0 ? (
              <p className="gg-muted">Nothing being tested yet.</p>
            ) : (
              <div className="gg-mi-tablewrap">
                <table className="gg-table gg-mi-mini gg-mi-variants">
                  <caption className="gg-visually-hidden">Alternative settings compared with the current model</caption>
                  <thead>
                    <tr>
                      <th scope="col">Setting</th>
                      <th scope="col" className="gg-mi-right gg-mi-hide-sm">Picks</th>
                      <th scope="col" className="gg-mi-right gg-mi-hide-sm">Hit rate</th>
                      <th scope="col" className="gg-mi-right">vs current</th>
                      <th scope="col">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.variants.map((v) => (
                      <tr key={v.id}>
                        <th scope="row">
                          <span className="gg-mi-variant__label">{v.label}</span>
                          <Muted>{v.description}</Muted>
                        </th>
                        <td className="gg-mi-right gg-mi-hide-sm">{v.picks.toLocaleString("en-US")}</td>
                        <td className="gg-mi-right gg-mi-hide-sm">{pctText(v.rate)}</td>
                        <td className="gg-mi-right">{v.diffPts == null ? "—" : `${v.diffPts > 0 ? "+" : v.diffPts < 0 ? "−" : ""}${Math.abs(v.diffPts).toFixed(1)} pts`}</td>
                        <td>
                          <Badge tone={STATUS_TONES[v.status]}>
                            {v.status === "testing" ? `${VARIANT_STATUS_LABELS.testing} (${Math.min(v.picks, REVIEW_MIN_PICKS)} of ${REVIEW_MIN_PICKS})` : VARIANT_STATUS_LABELS[v.status]}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="gg-muted gg-mi-foot">
              Each setting picks its own top {r.perDay} from the same cards every day. It&rsquo;s only suggested once it has {REVIEW_MIN_PICKS}+ picks,
              beats the current model by {REVIEW_MIN_GAIN_PTS}+ points with under a {REVIEW_MAX_P * 100}% chance of a fluke, and wins in both the older
              and newer half of the days — so the model isn&rsquo;t changed on noise. Going back to the previous weights needs less (2+ points, under a 5%
              chance of a fluke): they were the model before. After a change, the comparison starts over.
            </p>
          </SectionCard>

          {r.misses.length > 0 && (
            <SectionCard title="Winners the model passed over">
              <ul className="gg-mi-notes">
                {r.misses.map((m) => (
                  <li key={`${m.date}|${m.scryfallId}|${m.finish}`}>
                    <CardCell scryfallId={m.scryfallId} name={m.cardName} setCode={m.setCode} collectorNumber={m.collectorNumber} finish={m.finish}>
                      <span>
                        {money(m.entryCents)} on {day(m.date)} → up to <strong>{formatChangePct(m.bestPct, 0)}</strong> within {m.horizon} days
                      </span>
                      <Muted>
                        {m.score == null ? "Not scored" : `Scored ${m.score.toFixed(0)}`}, ranked #{m.rank} that day
                      </Muted>
                      <Reasons items={m.reasons} />
                    </CardCell>
                  </li>
                ))}
              </ul>
              <p className="gg-muted gg-mi-foot">What these had in common is what a better setting would reward. The tests above check exactly that.</p>
            </SectionCard>
          )}

          {r.trend.length > 1 && (
            <SectionCard title="Is it improving?">
              <div className="gg-mi-tablewrap">
                <table className="gg-table gg-mi-mini gg-mi-bands">
                  <caption className="gg-visually-hidden">The model's picks' hit rate by week</caption>
                  <thead>
                    <tr>
                      <th scope="col">Week of</th>
                      <th scope="col" className="gg-mi-right">Picks</th>
                      <th scope="col" className="gg-mi-right">Reached {target}</th>
                      <th scope="col" aria-hidden="true" className="gg-mi-hide-sm" />
                    </tr>
                  </thead>
                  <tbody>
                    {r.trend.map((w) => (
                      <tr key={w.weekOf}>
                        <th scope="row">{day(w.weekOf)}</th>
                        <td className="gg-mi-right">{w.picks}</td>
                        <td className="gg-mi-right">{pctText(rate(w.hits, w.picks))}</td>
                        <td aria-hidden="true" className="gg-mi-hide-sm">
                          <span className="gg-mi-bar">
                            <span style={{ width: `${Math.min(100, (rate(w.hits, w.picks) ?? 0) * 100 * 3)}%` }} />
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="gg-muted gg-mi-foot">The model&rsquo;s top picks by the week they were scored, with whatever weights were in use then.</p>
            </SectionCard>
          )}
        </>
      )}

      <SectionCard title="The model's recent winners">
        {r.winners.length === 0 ? (
          <p className="gg-muted">None of the model&rsquo;s predictions has risen 10% or more yet.</p>
        ) : (
          <ul className="gg-mi-notes">
            {r.winners.map((w) => (
              <li key={w.id}>
                <CardCell scryfallId={w.scryfallId} name={w.cardName} setCode={w.setCode} collectorNumber={w.collectorNumber} finish={w.finish}>
                  <span>
                    Predicted {day(w.priceDate)} at {money(w.entryCents)} → up to <strong>{formatChangePct(w.bestPct, 0)}</strong>
                  </span>
                  <span className="gg-mi-badges">
                    <OutcomeBadge outcome={w.outcome} />
                    {w.score != null && <Muted>Score {w.score.toFixed(0)}</Muted>}
                  </span>
                  <Reasons items={w.reasons} />
                </CardCell>
              </li>
            ))}
          </ul>
        )}
        <p className="gg-muted gg-mi-foot">The model&rsquo;s own predictions from the last 45 days that rose 10% or more at a checkpoint, and what it saw in them.</p>
      </SectionCard>

      <ReviewMethod report={r} />
    </div>
  );
}

function ReviewMethod({ report }: { report: ReviewReport }) {
  return (
    <details className="gg-mi-explain">
      <summary>How the review works</summary>
      <div className="gg-mi-howto gg-mi-explain__body">
        <p>
          Every morning the model scores every rising card (about 1,700 a day), not just its {report.perDay} picks. The review saves them, and once 7,
          14 and 30 days have passed it checks each one&rsquo;s real price: did it reach +{report.targetPct}%, and how high did it go? Learning from all
          of them, not only the picks, gives it about 85 times as many results, so real patterns show up in weeks instead of years.
        </p>
        <p>
          It then groups the cards by each signal the model uses (and a few it doesn&rsquo;t, like price and rarity) to see which ones actually led to
          hits, checks that higher scores hit more often, and re-picks every day with {report.variants.length || "several"} alternative settings to see
          if any would have done better than the current model.
        </p>
        <p>
          It also learns: every graded card is kept for 120 days, and a statistical fit (logistic regression) works out how much each signal really
          raised the odds of a hit — including ones the original model ignores, like popularity in Commander, scarcity, Commander bans and reprints.
          That fit becomes one more setting to test, held to the same proof as the others.
        </p>
        <p>
          A setting is only suggested once it&rsquo;s clearly and consistently better. With self-tuning on, the model starts it by itself (at most once
          every {SELF_TUNE_MIN_DAYS} days) and keeps testing the weights it replaced, going back if they prove better; with it off, you decide. Each
          change is a new model version, so every prediction stays tied to the exact rules that made it. Nothing here buys, sells or changes prices.
        </p>
      </div>
    </details>
  );
}
