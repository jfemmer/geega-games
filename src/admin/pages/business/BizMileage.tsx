import { useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { Icon } from "../../components/ui/Icon";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { useToast } from "../../hooks/useToast";
import {
  MILEAGE_PURPOSES,
  centsPerMileLabel,
  localDate,
  mileageCsv,
  milesLabel,
  money,
  parseMiles,
  type MileageRate,
  type MileageSummary,
  type MileageTrip,
} from "../../utils/business";
import { bizAction, useBizView } from "./bizApi";
import { Flags, Kpi } from "./BizBits";

// Mileage: business driving in your own vehicle, for the IRS standard mileage
// deduction. Each trip (date, miles, business purpose, where) is priced at the
// IRS rate in effect on its date — 2026 has two (72.5¢ to June 30, 76¢ from
// July 1). A tax-deduction estimate for your tax preparer: it never changes
// profit, cash or pay. The log downloads as a CSV.

type Trip = MileageTrip & { centsPerMile: number | null; deductionCents: number | null };

interface MileageData {
  year: number;
  years: number[];
  today: string;
  rates: MileageRate[];
  rateToday: number | null;
  missingRateForThisYear: boolean;
  summary: { year: MileageSummary; month: MileageSummary | null };
  trips: Trip[];
}

const SHORT_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const LONG_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const MONTH = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" });
const asDate = (ymd: string) => new Date(`${ymd}T12:00:00Z`);

export function BizMileage() {
  const [year, setYear] = useState<number | undefined>(undefined);
  const { data, error, reload, setData } = useBizView<MileageData>("mileage", { year });
  const [editing, setEditing] = useState<Trip | null>(null);
  const [removing, setRemoving] = useState<Trip | null>(null);

  if (error && !data) {
    return (
      <SectionCard title="Mileage">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Mileage">
        <TableSkeleton rows={5} cols={3} />
      </SectionCard>
    );
  }

  const thisYear = data.years[0];
  const y = data.summary.year;
  const ratesNote = y.byRate.length > 1 ? y.byRate.map((r) => `${milesLabel(r.miles)} at ${centsPerMileLabel(r.centsPerMile)}`).join(" · ") : null;

  return (
    <div className="gg-biz-stack">
      <div className="gg-biz-kpis">
        {data.summary.month && (
          <Kpi
            label={`${MONTH.format(asDate(data.today))} mileage`}
            icon="truck"
            value={money(data.summary.month.deductionCents)}
            caption={`${milesLabel(data.summary.month.miles)} · ${data.summary.month.trips} trip${data.summary.month.trips === 1 ? "" : "s"}`}
          />
        )}
        <Kpi label={`${data.year} mileage`} icon="trends" value={money(y.deductionCents)} caption={`${milesLabel(y.miles)}${ratesNote ? ` · ${ratesNote}` : ` · ${y.trips} trip${y.trips === 1 ? "" : "s"}`}`} />
      </div>

      {data.missingRateForThisYear && (
        <Flags
          warnings={[
            `No ${thisYear} IRS rate added yet, so trips use ${centsPerMileLabel(data.rateToday)} a mile until you add it below. The IRS usually announces it in late December.`,
          ]}
        />
      )}

      <div className="gg-biz-two">
        <SectionCard title="Log a trip">
          <TripForm
            year={data.year}
            rateToday={data.rateToday}
            onSaved={(d) => setData(d)}
          />
        </SectionCard>
        <AboutCard data={data} onSaved={setData} />
      </div>

      <TripList data={data} onYear={setYear} onEdit={setEditing} onRemove={setRemoving} />

      {editing && (
        <Modal open onClose={() => setEditing(null)} title="Edit trip">
          <TripForm
            trip={editing}
            year={data.year}
            rateToday={data.rateToday}
            onSaved={(d) => {
              setData(d);
              setEditing(null);
            }}
          />
        </Modal>
      )}
      {removing && <RemoveTrip trip={removing} year={data.year} onClose={() => setRemoving(null)} onSaved={setData} />}
    </div>
  );
}

/* ------------------------------ add / edit ------------------------------ */

function TripForm({ trip, year, rateToday, onSaved }: { trip?: Trip; year: number; rateToday: number | null; onSaved: (d: MileageData) => void }) {
  const toast = useToast();
  const [tripOn, setTripOn] = useState(trip?.tripOn ?? localDate());
  const [milesText, setMilesText] = useState(trip ? String(trip.miles) : "");
  const [roundTrip, setRoundTrip] = useState(false);
  const [purpose, setPurpose] = useState(trip?.purpose ?? "");
  const [destination, setDestination] = useState(trip?.destination ?? "");
  const [busy, setBusy] = useState(false);
  const typed = parseMiles(milesText);
  const miles = typed == null ? null : roundTrip ? Math.min(Math.round(typed * 20) / 10, 2000) : typed;
  const bad = milesText.trim() !== "" && typed == null;

  async function save() {
    setBusy(true);
    try {
      onSaved(await bizAction<MileageData>("trip.save", { id: trip?.id, tripOn, miles, purpose, destination, year }));
      toast.success(trip ? "Trip updated." : `Logged ${milesLabel(miles ?? 0)}.`);
      if (!trip) {
        // Ready for the next one: same day and purpose are likely, the rest isn't.
        setMilesText("");
        setDestination("");
        setRoundTrip(false);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save the trip.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="gg-biz-form">
      <div className="gg-form-grid">
        <div className={`gg-field ${bad ? "gg-field--error" : ""}`}>
          <label className="gg-field__label" htmlFor={`biz-trip-miles-${trip?.id ?? "new"}`}>
            Miles<span className="gg-field__req" aria-hidden="true"> *</span>
          </label>
          <input
            id={`biz-trip-miles-${trip?.id ?? "new"}`}
            className="gg-input"
            inputMode="decimal"
            value={milesText}
            placeholder={roundTrip ? "One way" : "e.g. 24.5"}
            aria-invalid={bad || undefined}
            onChange={(e) => setMilesText(e.target.value)}
          />
          {bad && <p className="gg-field__error">Enter miles, more than 0 and up to 2,000.</p>}
        </div>
        <div className="gg-field">
          <label className="gg-field__label" htmlFor={`biz-trip-date-${trip?.id ?? "new"}`}>
            Date
          </label>
          <input id={`biz-trip-date-${trip?.id ?? "new"}`} type="date" className="gg-input" value={tripOn} max={localDate()} onChange={(e) => setTripOn(e.target.value)} />
        </div>
      </div>
      {!trip && (
        <label className="gg-check-inline">
          <input type="checkbox" checked={roundTrip} onChange={(e) => setRoundTrip(e.target.checked)} /> Round trip (I typed one way — double it)
          {roundTrip && miles != null && <strong className="gg-biz-rate"> = {milesLabel(miles)}</strong>}
        </label>
      )}
      <span className="gg-field__label">Business purpose *</span>
      <div className="gg-biz-chips" role="group" aria-label="Common purposes">
        {MILEAGE_PURPOSES.map((p) => (
          <button key={p} type="button" className={`gg-biz-chip ${purpose === p ? "gg-biz-chip--on" : ""}`} aria-pressed={purpose === p} onClick={() => setPurpose(p)}>
            {p}
          </button>
        ))}
      </div>
      <input className="gg-input" aria-label="Business purpose" value={purpose} maxLength={300} placeholder="Or describe it, e.g. Picked up a binder from Sam L." onChange={(e) => setPurpose(e.target.value)} />
      <label className="gg-field__label" htmlFor={`biz-trip-dest-${trip?.id ?? "new"}`}>
        Where to (optional)
      </label>
      <input id={`biz-trip-dest-${trip?.id ?? "new"}`} className="gg-input" value={destination} maxLength={200} placeholder="e.g. Lincoln, NE" onChange={(e) => setDestination(e.target.value)} />
      <Button variant="primary" icon={trip ? undefined : "plus"} loading={busy} disabled={miles == null || !purpose.trim()} onClick={() => void save()}>
        {trip ? "Save" : `Log ${miles != null ? milesLabel(miles) : "trip"}`}
      </Button>
      {!trip && rateToday != null && miles != null && (
        <p className="gg-muted">
          About {money(Math.round(miles * rateToday))} at today's IRS rate ({centsPerMileLabel(rateToday)} a mile).
        </p>
      )}
    </div>
  );
}

/* ------------------------------ how it works + IRS rates ------------------------------ */

function AboutCard({ data, onSaved }: { data: MileageData; onSaved: (d: MileageData) => void }) {
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [from, setFrom] = useState(`${data.years[0] + 1}-01-01`);
  const [cents, setCents] = useState("");
  const [busy, setBusy] = useState(false);

  async function act(action: string, body: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      onSaved(await bizAction<MileageData>(action, { ...body, year: data.year }));
      toast.success(done);
      setAdding(false);
      setCents("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard title="How it works" action={<Button size="sm" variant="ghost" icon="plus" onClick={() => setAdding((v) => !v)}>Add IRS rate</Button>}>
      <p>
        Log business trips in your own car. Each is worth the IRS business rate on its date — <strong>{centsPerMileLabel(data.rateToday)} a mile</strong> today. That's a tax deduction, not money the business spent, so it doesn't change profit, cash or pay.
      </p>
      <p className="gg-muted">
        The rate already covers gas, upkeep and wear, so don't also log that car's gas under Expenses. To use the rate for a car you own, the IRS generally needs you to choose it in the first year the car is used for business. Your tax preparer can confirm it's the better choice. Commuting doesn't count.
      </p>
      {adding && (
        <div className="gg-biz-rateform">
          <div className="gg-form-grid">
            <div className="gg-field">
              <label className="gg-field__label" htmlFor="biz-mrate-from">
                Takes effect
              </label>
              <input id="biz-mrate-from" type="date" className="gg-input" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="gg-field">
              <label className="gg-field__label" htmlFor="biz-mrate-cents">
                Cents per mile
              </label>
              <input id="biz-mrate-cents" className="gg-input" inputMode="decimal" placeholder="e.g. 72.5" value={cents} onChange={(e) => setCents(e.target.value)} />
            </div>
          </div>
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            disabled={!from || !cents.trim()}
            onClick={() => void act("mileageRate.save", { effectiveFrom: from, centsPerMile: Number(cents), source: "Added by hand" }, "Rate saved.")}
          >
            Save rate
          </Button>
        </div>
      )}
      <ul className="gg-biz-list">
        {data.rates.map((r) => (
          <li key={r.effectiveFrom}>
            <span>
              From {LONG_DATE.format(asDate(r.effectiveFrom))} · <strong>{centsPerMileLabel(r.centsPerMile)}</strong>
              {r.source && <span className="gg-muted"> · {r.source}</span>}
            </span>
            {data.rates.length > 1 && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act("mileageRate.delete", { effectiveFrom: r.effectiveFrom }, "Rate removed.")} aria-label={`Remove the rate from ${r.effectiveFrom}`}>
                Remove
              </Button>
            )}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

/* ------------------------------ the log ------------------------------ */

function TripList({ data, onYear, onEdit, onRemove }: { data: MileageData; onYear: (y: number) => void; onEdit: (t: Trip) => void; onRemove: (t: Trip) => void }) {
  function download() {
    const blob = new Blob([mileageCsv(data.trips, data.rates)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `geega-games-mileage-${data.year}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <SectionCard
      title={`Mileage log · ${data.year}`}
      action={
        <div className="gg-biz-row">
          <select className="gg-input gg-biz-yearselect" aria-label="Year" value={data.year} onChange={(e) => onYear(Number(e.target.value))}>
            {data.years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
          <Button size="sm" variant="secondary" icon="download" disabled={data.trips.length === 0} onClick={download}>
            CSV
          </Button>
        </div>
      }
    >
      {data.trips.length === 0 ? (
        <p className="gg-muted">No trips logged for {data.year}.</p>
      ) : (
        <ul className="gg-biz-explist">
          {data.trips.map((t) => (
            <li key={t.id} className="gg-biz-exp">
              <span className="gg-biz-exp__icon" aria-hidden="true">
                <Icon name="truck" size={18} />
              </span>
              <div className="gg-biz-exp__main">
                <span className="gg-biz-exp__what">
                  {t.purpose} · {milesLabel(t.miles)}
                </span>
                <span className="gg-muted">
                  {SHORT_DATE.format(asDate(t.tripOn))}
                  {t.destination ? ` · ${t.destination}` : ""} · {centsPerMileLabel(t.centsPerMile)}/mi
                </span>
              </div>
              <div className="gg-biz-exp__side">
                <strong>{t.deductionCents == null ? "—" : money(t.deductionCents)}</strong>
                <span className="gg-biz-exp__actions">
                  <Button size="sm" variant="ghost" onClick={() => onEdit(t)} aria-label={`Edit the ${t.tripOn} trip`}>
                    Edit
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => onRemove(t)} aria-label={`Remove the ${t.tripOn} trip`}>
                    Remove
                  </Button>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

function RemoveTrip({ trip, year, onClose, onSaved }: { trip: Trip; year: number; onClose: () => void; onSaved: (d: MileageData) => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("Entered by mistake");
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      open
      onClose={onClose}
      title={`Remove the ${milesLabel(trip.miles)} trip?`}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={busy}
            disabled={!reason.trim()}
            onClick={async () => {
              setBusy(true);
              try {
                onSaved(await bizAction<MileageData>("trip.void", { id: trip.id, reason, year }));
                toast.success("Trip removed.");
                onClose();
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "Couldn't remove it.");
              } finally {
                setBusy(false);
              }
            }}
          >
            Remove
          </Button>
        </>
      }
    >
      <p>It leaves the log but stays in the audit trail.</p>
      <label className="gg-field__label" htmlFor="biz-trip-why">
        Why?
      </label>
      <input id="biz-trip-why" className="gg-input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
    </Modal>
  );
}
