import { useEffect, useState } from "react";
import { Button } from "../../components/ui/Button";
import { TextArea, TextField } from "../../components/ui/Field";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { useAsync } from "../../hooks/useAsync";
import { useToast } from "../../hooks/useToast";
import { acquisitionsRepository, type BulkRateSettings } from "../../repositories/acquisitions.supabase";
import { BULK_CALCULATOR_PATH, BULK_CATEGORIES, BULK_PATH, type BulkCategory } from "../../../store/lib/bulkBuying";
import { parseDollarsToCents } from "../../../store/lib/sortingService";

// What we pay per 1,000 bulk cards. Public prices, so nothing shows on the site
// until the owner fills rates in, ticks them and turns the estimate on.

interface Draft {
  rates: Record<BulkCategory, { dollars: string; active: boolean }>;
  enabled: boolean;
  minimum: string;
  note: string;
}

function draftOf(s: BulkRateSettings): Draft {
  return {
    rates: Object.fromEntries(
      s.rates.map((r) => [
        r.category,
        { dollars: r.ratePerThousandCents == null ? "" : (r.ratePerThousandCents / 100).toFixed(2), active: r.active },
      ]),
    ) as Draft["rates"],
    enabled: s.estimatorEnabled,
    minimum: s.minimumCards == null ? "" : String(s.minimumCards),
    note: s.shippingNote ?? "",
  };
}

/** The settings to save, or what's wrong with them. */
function settingsFrom(draft: Draft): BulkRateSettings | string {
  const rates: BulkRateSettings["rates"] = [];
  for (const c of BULK_CATEGORIES) {
    const { dollars, active } = draft.rates[c.key];
    const cents = dollars.trim() === "" ? null : parseDollarsToCents(dollars);
    if (dollars.trim() !== "" && (cents === null || cents <= 0)) return `${c.label}: enter dollars per 1,000 cards, like 4.00.`;
    if (active && cents === null) return `${c.label}: set a rate before showing it.`;
    rates.push({ category: c.key, ratePerThousandCents: cents, active });
  }
  if (draft.enabled && !rates.some((r) => r.active)) return "Tick at least one rate before turning the estimate on.";
  const minimum = draft.minimum.trim() === "" ? null : Number(draft.minimum.replace(/,/g, ""));
  if (minimum !== null && (!Number.isInteger(minimum) || minimum < 1)) return "The minimum must be a whole number of cards.";
  return { rates, estimatorEnabled: draft.enabled, minimumCards: minimum, shippingNote: draft.note.trim() || null };
}

export function BulkRatesPanel() {
  const toast = useToast();
  const saved = useAsync(() => acquisitionsRepository.bulkRates(), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (saved.data) setDraft(draftOf(saved.data));
  }, [saved.data]);

  async function save() {
    if (!draft) return;
    const next = settingsFrom(draft);
    if (typeof next === "string") return setError(next);
    setError(null);
    setSaving(true);
    try {
      await acquisitionsRepository.saveBulkRates(next);
      toast.success(next.estimatorEnabled ? "Saved. Shoppers can see these rates." : "Saved. Shoppers can't see any rates.");
      saved.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the rates.");
    } finally {
      setSaving(false);
    }
  }

  if (saved.error) return <ErrorState message="Could not load the bulk rates." onRetry={saved.reload} />;
  if (!saved.loading && saved.data === null) {
    return <p className="gg-card-meta">Bulk rates are ready to set once the bulk buying database update has been run.</p>;
  }
  if (!draft) return <TableSkeleton rows={6} cols={3} />;

  const setRate = (key: BulkCategory, patch: Partial<{ dollars: string; active: boolean }>) =>
    setDraft({ ...draft, rates: { ...draft.rates, [key]: { ...draft.rates[key], ...patch } } });

  return (
    <div className="gg-sortrates">
      <p className="gg-card-meta">
        Ticked rates appear as a value estimate on <a href={BULK_PATH} target="_blank" rel="noopener noreferrer">{BULK_PATH}</a>{" "}
        and <a href={BULK_CALCULATOR_PATH} target="_blank" rel="noopener noreferrer">{BULK_CALCULATOR_PATH}</a>, labeled
        an estimate and not an offer. With the estimate off, the site shows no bulk prices at all.
      </p>
      {BULK_CATEGORIES.map((c) => (
        <div key={c.key} className="gg-form-grid">
          <TextField
            label={`${c.label}: $ per 1,000`}
            inputMode="decimal"
            placeholder="Not set"
            hint={c.hint}
            value={draft.rates[c.key].dollars}
            onChange={(e) => setRate(c.key, { dollars: e.target.value })}
          />
          <label className="gg-check-inline gg-sortrates__shown">
            <input
              type="checkbox"
              checked={draft.rates[c.key].active}
              onChange={(e) => setRate(c.key, { active: e.target.checked })}
            />
            Show {c.label.toLowerCase()}
          </label>
        </div>
      ))}
      <TextField
        label="Smallest lot you'll buy (optional)"
        inputMode="numeric"
        placeholder="No minimum shown"
        hint="Shown with the estimate when someone enters fewer cards."
        value={draft.minimum}
        onChange={(e) => setDraft({ ...draft, minimum: e.target.value })}
      />
      <TextArea
        label="Shipping note (optional)"
        rows={2}
        maxLength={400}
        placeholder="e.g. who pays postage, and from how many cards"
        value={draft.note}
        onChange={(e) => setDraft({ ...draft, note: e.target.value })}
      />
      <label className="gg-check-inline">
        <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
        Show the value estimate on the site
      </label>
      {error && (
        <p className="gg-sortq__error" role="alert">
          {error}
        </p>
      )}
      <div className="gg-drawer-actions__buttons">
        <Button variant="primary" size="sm" loading={saving} onClick={() => void save()}>
          Save bulk rates
        </Button>
      </div>
    </div>
  );
}
