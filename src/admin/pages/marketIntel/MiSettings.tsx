import { useState, type FormEvent } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { TextField } from "../../components/ui/Field";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { useToast } from "../../hooks/useToast";
import { DEFAULT_MI_SETTINGS, MI_SETTING_LIMITS, isDefaultTuning, modelTermsChanged, profitPriceCents, validateMiSettings, type MiSettings } from "../../utils/marketIntel";
import { SELF_TUNE_MIN_DAYS, UNDO_BLOCK_DAYS, describeTuning } from "../../utils/marketIntelReview";
import { resetModel, runNow, saveSettings, useMiView, type SettingsData } from "./miApi";
import { RunLine } from "./MiBits";
import { day, money } from "./miFormat";

// Owner settings. Money is typed in dollars and stored in cents.

/** Every setting the form edits (the model's weights change only through the Daily Review: self-tuning or the owner's "Start using it"). */
type DraftKey = Exclude<keyof MiSettings, "modelTuning">;
type Draft = Record<DraftKey, string | boolean>;

const DOLLAR_FIELDS = new Set<keyof MiSettings>(["minPriceCents", "sellFeeFixedCents", "shipOutCents", "buyShipCents"]);

function toDraft(s: MiSettings): Draft {
  const d = {} as Draft;
  for (const [k, v] of Object.entries(s) as [keyof MiSettings, unknown][]) {
    if (k === "modelTuning") continue;
    d[k] = typeof v === "boolean" ? v : DOLLAR_FIELDS.has(k) ? (Number(v) / 100).toFixed(2) : String(v);
  }
  return d;
}

function fromDraft(d: Draft): unknown {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(d) as [DraftKey, string | boolean][]) {
    if (typeof v === "boolean") out[k] = v;
    else {
      const n = Number(v);
      out[k] = v.trim() === "" || !Number.isFinite(n) ? NaN : DOLLAR_FIELDS.has(k) ? Math.round(n * 100) : n;
    }
  }
  return out;
}

export function MiSettingsPage() {
  const toast = useToast();
  const { data, setData, error, reload } = useMiView<SettingsData>("settings");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  // Fresh settings from the server (first load, save, run) reset the form.
  const [draftFrom, setDraftFrom] = useState<SettingsData | null>(null);
  if (data && data !== draftFrom) {
    setDraftFrom(data);
    setDraft(toDraft(data.settings));
  }

  if (error && !data) {
    return (
      <SectionCard title="Settings">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data || !draft) {
    return (
      <SectionCard title="Settings">
        <TableSkeleton rows={6} cols={2} />
      </SectionCard>
    );
  }

  const parsed = validateMiSettings(fromDraft(draft));
  const newVersion = parsed.ok && modelTermsChanged(data.settings, parsed.settings);
  const set = (k: DraftKey, v: string | boolean) => setDraft({ ...draft, [k]: v });
  const adopted = data.settings.modelTuning;
  // Weights other than the original (self-tuning can go back to the original and still record how it got there).
  const custom = adopted && !isDefaultTuning(adopted.tuning) ? adopted : null;
  async function reset() {
    try {
      const res = await resetModel();
      toast.success(res.outcome.message);
      setData(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't change the model.");
    } finally {
      setConfirmReset(false);
    }
  }
  const num = (k: DraftKey, label: string, hint: string, opts: { dollars?: boolean; step?: string } = {}) => {
    const [min, max] = MI_SETTING_LIMITS[k as keyof typeof MI_SETTING_LIMITS];
    return (
      <TextField
        label={label}
        hint={hint}
        type="number"
        inputMode="decimal"
        step={opts.step ?? (opts.dollars ? "0.01" : "1")}
        min={opts.dollars ? min / 100 : min}
        max={opts.dollars ? max / 100 : max}
        value={String(draft[k])}
        onChange={(e) => set(k, e.target.value)}
      />
    );
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!parsed.ok) {
      setFormError(parsed.error);
      return;
    }
    setFormError(null);
    setSaving(true);
    try {
      const next = await saveSettings(parsed.settings);
      setData(next);
      toast.success(newVersion ? "Saved. The next run starts a new model version." : "Saved.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }

  async function run() {
    setRunning(true);
    try {
      const res = await runNow();
      setData(res);
      toast.success(res.outcome.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The run failed.");
      void reload();
    } finally {
      setRunning(false);
    }
  }

  return (
    <>
      <SectionCard
        title="Daily run"
        action={
          <Button variant="primary" size="sm" icon="trends" loading={running} disabled={running} onClick={() => void run()}>
            {running ? "Running…" : "Run now"}
          </Button>
        }
      >
        <RunLine run={data.runs[0]} running={running} />
        <p className="gg-muted gg-mi-foot">
          Runs on its own at about 9:40 AM Central and again at 3:40 PM (the second only redoes what the first couldn&rsquo;t finish), whether or not the
          dashboard is open.
        </p>
      </SectionCard>

      <form className="gg-mi-settings" onSubmit={(e) => void save(e)} noValidate>
        <SectionCard title="Experiment">
          <label className="gg-check-inline">
            <input type="checkbox" checked={draft.enabled === true} onChange={(e) => set("enabled", e.target.checked)} />
            Make predictions and check them daily
          </label>
          <p className="gg-muted gg-mi-foot">Turning this off pauses everything, including checkpoints for earlier predictions, until it&rsquo;s back on.</p>
        </SectionCard>

        <SectionCard title="Model terms">
          <div className="gg-mi-fields">
            {num("minPriceCents", "Minimum card price ($)", "Cheaper cards are never predicted or picked.", { dollars: true })}
            {num("targetRisePct", "Target rise (%)", "A prediction claims at least this rise within 30 days.")}
            {num("predictionsPerDay", "Predictions per day", "Model picks a day; the momentum baseline gets as many, the control one per pick.")}
          </div>
          {newVersion && <p className="gg-mi-warn">Changing these starts a new model version, so results are never mixed across different rules.</p>}
        </SectionCard>

        <SectionCard title="Model weights and self-tuning">
          <label className="gg-check-inline">
            <input type="checkbox" checked={draft.autoTune === true} onChange={(e) => set("autoTune", e.target.checked)} />
            Let the model tune itself
          </label>
          <p className="gg-muted gg-mi-foot">
            On: when the Daily Review proves a setting picks better, the model starts using it by itself (at most once every {SELF_TUNE_MIN_DAYS} days),
            and goes back to the weights it replaced as soon as they prove better. Off: proven settings wait for you on the Daily Review page. Either
            way, nothing is bought, sold or repriced.
          </p>
          {custom ? (
            <>
              <p>
                <strong>{custom.label}</strong>, {custom.auto ? "chosen by self-tuning" : "adopted"} {day(custom.adoptedAt.slice(0, 10))} from the{" "}
                {day(custom.reviewDate)} Daily Review.
              </p>
              {custom.changes && custom.changes.length > 0 && (
                <>
                  <p className="gg-mi-subhead">What that change did:</p>
                  <ul className="gg-mi-sources" aria-label="What the last change did">
                    {custom.changes.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </>
              )}
              <p className="gg-mi-subhead">Compared with the original weights:</p>
              <ul className="gg-mi-sources" aria-label="Compared with the original weights">
                {describeTuning(custom.tuning).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <div className="gg-mi-save">
                <Button type="button" variant="secondary" onClick={() => setConfirmReset(true)}>
                  Go back to the original weights
                </Button>
              </div>
              <ConfirmDialog
                open={confirmReset}
                title="Go back to the original weights?"
                message={`From the next run the model scores cards with heuristic-v1's original weights, as a new version. Recorded predictions keep theirs.${
                  data.settings.autoTune ? ` Self-tuning won't make this change again for ${UNDO_BLOCK_DAYS} days; turn it off to keep the original weights for good.` : ""
                }`}
                confirmLabel="Go back"
                onConfirm={reset}
                onCancel={() => setConfirmReset(false)}
              />
            </>
          ) : (
            <>
              <p className="gg-muted">
                Original weights (heuristic-v1)
                {adopted?.auto ? `: self-tuning went back to them on ${day(adopted.adoptedAt.slice(0, 10))} because a change did worse.` : "."}
              </p>
              {adopted?.auto && adopted.changes && adopted.changes.length > 0 && (
                <ul className="gg-mi-sources" aria-label="What going back changed">
                  {adopted.changes.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </SectionCard>

        <SectionCard title="Costs (for every profit figure)">
          <div className="gg-mi-fields">
            {num("sellFeePct", "Selling fee (%)", "TCGplayer Level 1–4: 10.75% commission + 2.5% processing = 13.25%.", { step: "0.01" })}
            {num("sellFeeFixedCents", "Fixed fee per sale ($)", "TCGplayer processing: $0.30 per order.", { dollars: true })}
            {num("shipOutCents", "Shipping a card out ($)", "Postage and supplies for one sold card.", { dollars: true })}
            {num("buyShipCents", "Shipping a bought card in ($)", "What a seller charges to send you one card.", { dollars: true })}
            {num("minMarginPct", "Minimum margin (%)", "Profit wanted on what you spend, after all of the above.")}
          </div>
          <p className="gg-muted gg-mi-foot">
            Each simulated buy keeps the costs it was made with, so changing these never rewrites earlier results. At these settings, a{" "}
            {money(1000)} card has to sell for about{" "}
            {parsed.ok ? money(profitPriceCents(1000, parsed.settings)) : "—"}{" "}
            to be worth buying.
          </p>
        </SectionCard>

        <SectionCard title="Price sources">
          <label className="gg-check-inline">
            <input type="checkbox" checked={draft.useCardKingdom === true} onChange={(e) => set("useCardKingdom", e.target.checked)} />
            Card Kingdom (their own public daily price list: prices, copies in stock, links)
          </label>
          <label className="gg-check-inline">
            <input type="checkbox" checked={draft.useTcgcsv === true} onChange={(e) => set("useTcgcsv", e.target.checked)} />
            TCGplayer Low via TCGCSV
          </label>
          <p className="gg-muted gg-mi-foot">
            TCGplayer Market always comes from Scryfall&rsquo;s daily prices. TCGplayer Low comes from TCGCSV, a free community mirror of TCGplayer&rsquo;s
            price data. It isn&rsquo;t an official TCGplayer feed, so it&rsquo;s off until you choose to use it. Nothing is ever bought automatically.
          </p>
          {data.sources && (
            <ul className="gg-mi-sources">
              <li>
                <strong>Card Kingdom:</strong> {data.sources.cardkingdom}
              </li>
              <li>
                <strong>TCGCSV:</strong> {data.sources.tcgcsv}
              </li>
            </ul>
          )}
        </SectionCard>

        <div className="gg-mi-save">
          {formError && (
            <p className="gg-field__error" role="alert">
              {formError}
            </p>
          )}
          <Button type="button" variant="ghost" onClick={() => setDraft(toDraft(DEFAULT_MI_SETTINGS))}>
            Restore defaults
          </Button>
          <Button type="submit" variant="primary" loading={saving} disabled={saving}>
            Save settings
          </Button>
        </div>
      </form>

      <SectionCard title="How it works">
        <div className="gg-mi-howto">
          <p>
            <strong>Every day</strong> the job reads Scryfall&rsquo;s prices for about 100,000 printings (TCGplayer market prices), keeps 35 days of history,
            and scores each card worth at least the minimum price. The score adds up: how many of the last 7 days it rose, whether other printings and
            the other finish are rising too, whether the rise is speeding up, how big it is next to the card&rsquo;s normal day-to-day noise, and whether
            it&rsquo;s still early (under 40% on the week). Lone one-day jumps over 300% are treated as bad data.
          </p>
          <p>
            <strong>Three groups are recorded</strong> each day: the model&rsquo;s top picks, the plain momentum strategy (the week&rsquo;s biggest risers)
            and, for every model pick, one random card of the same finish, rarity and price range. Comparing the three shows whether the model knows
            anything chance and simple momentum don&rsquo;t.
          </p>
          <p>
            <strong>It improves itself.</strong> The Daily Review grades every scored card once 7, 14 and 30 days have passed, fits the results to
            learn which signals really led to rises, and tests that and other settings against the current model on the same cards every day. With
            self-tuning on, a setting that proves clearly and consistently better becomes the model by itself, and a change that does worse is undone.
          </p>
          <p>
            <strong>Nothing can be changed after the fact.</strong> The database stamps each prediction with the time and a fingerprint of its terms,
            refuses predictions for past days, decides every checkpoint itself, and blocks edits and deletions.
          </p>
        </div>
      </SectionCard>
    </>
  );
}
