import { useMemo, useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, TableSkeleton } from "../../components/ui/States";
import { useToast } from "../../hooks/useToast";
import {
  BUCKET_LABELS,
  QUICK_TIMERS,
  addDays,
  chicagoMidnight,
  earnedCents,
  hoursLabel,
  localDate,
  money,
  monthOf,
  payPeriodOf,
  previousPeriod,
  type Allocation,
  type BizCategory,
  type BizSettings,
  type Bucket,
} from "../../utils/business";
import { bizAction, dayLabel, fromLocalInput, timeOfDay, toLocalInput, useBizView } from "./bizApi";
import { Meter, Muted } from "./BizBits";

interface Entry {
  id: string;
  started_at: string;
  ended_at: string | null;
  category_key: string;
  collection_id: string | null;
  project_id: string | null;
  note: string | null;
  source: "timer" | "auto" | "manual" | "suggested";
  status: "confirmed" | "pending" | "rejected";
  pending_reason: "idle" | "long_session" | "stale_timer" | "suggestion" | null;
  evidence: { actions?: number; pages?: Record<string, number> };
  rate_cents: number;
}

interface TimeData {
  range: { start: string; end: string };
  entries: Entry[];
  pending: Entry[];
  totals: { seconds: number; targetCents: number; byBucket: Partial<Record<Bucket, number>> };
  allocation: Allocation[];
  settings: BizSettings;
  categories: BizCategory[];
  projects: { id: string; name: string }[];
  collections: { id: string; label: string }[];
}

const REASONS: Record<NonNullable<Entry["pending_reason"]>, string> = {
  idle: "No dashboard activity",
  long_session: "Past the offline-session limit",
  stale_timer: "Timer left running",
  suggestion: "Suggested",
};

const secs = (e: Entry) => Math.max(0, ((e.ended_at ? new Date(e.ended_at).getTime() : Date.now()) - new Date(e.started_at).getTime()) / 1000);

type RangeKey = "week" | "last-week" | "month" | "30";

function rangeFor(key: RangeKey, payday: number) {
  const now = new Date();
  const week = payPeriodOf(now, payday);
  if (key === "week") return { start: week.start, end: week.end };
  if (key === "last-week") {
    const p = previousPeriod(week, "week");
    return { start: p.start, end: p.end };
  }
  if (key === "month") {
    const m = monthOf(now);
    return { start: m.start, end: m.end };
  }
  const today = localDate(now);
  return { start: chicagoMidnight(addDays(today, -29)).toISOString(), end: chicagoMidnight(addDays(today, 1)).toISOString() };
}

export function BizTime() {
  const toast = useToast();
  const [rangeKey, setRangeKey] = useState<RangeKey>("week");
  const [payday, setPayday] = useState(5);
  const range = useMemo(() => rangeFor(rangeKey, payday), [rangeKey, payday]);
  const { data, error, reload } = useBizView<TimeData>("time", rangeKey === "week" ? {} : range);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Entry | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);

  if (data && data.settings.paydayWeekday !== payday) setPayday(data.settings.paydayWeekday);

  if (error && !data) {
    return (
      <SectionCard title="Time">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Time">
        <TableSkeleton rows={6} cols={4} />
      </SectionCard>
    );
  }

  const cat = (k: string) => data.categories.find((c) => c.key === k);
  const coll = (id: string | null) => (id ? data.collections.find((c) => c.id === id)?.label ?? "Collection" : null);
  const proj = (id: string | null) => (id ? data.projects.find((p) => p.id === id)?.name ?? "Project" : null);

  async function bulk(action: "entry.confirm" | "entry.reject", ids: string[]) {
    if (ids.length === 0) return;
    setBusy(true);
    try {
      const res = await bizAction<{ confirmed?: string[]; conflicts?: string[]; rejected?: number }>(action, { ids });
      if (action === "entry.confirm") {
        const n = res.confirmed?.length ?? 0;
        const c = res.conflicts?.length ?? 0;
        if (c > 0) toast.error(`${n} confirmed. ${c} overlap time already counted — edit or discard ${c === 1 ? "it" : "them"}.`);
        else toast.success(`${n} confirmed.`);
      } else toast.success(`${res.rejected ?? ids.length} discarded.`);
      setSelected(new Set());
      await reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }

  // Entries by Chicago day, newest first.
  const byDay = new Map<string, Entry[]>();
  for (const e of data.entries.filter((x) => x.status !== "pending")) {
    const d = localDate(new Date(e.started_at));
    byDay.set(d, [...(byDay.get(d) ?? []), e]);
  }

  return (
    <div className="gg-biz-stack">
      <div className="gg-biz-toolbar">
        <div className="gg-biz-seg" role="group" aria-label="Period">
          {(
            [
              ["week", "This pay week"],
              ["last-week", "Last pay week"],
              ["month", "This month"],
              ["30", "Last 30 days"],
            ] as [RangeKey, string][]
          ).map(([k, label]) => (
            <button key={k} type="button" className={`gg-biz-seg__btn ${rangeKey === k ? "is-active" : ""}`} aria-pressed={rangeKey === k} onClick={() => setRangeKey(k)}>
              {label}
            </button>
          ))}
        </div>
        <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>
          Add time
        </Button>
      </div>

      <div className="gg-biz-two">
        <SectionCard title="Confirmed time">
          <div className="gg-biz-bigline">
            <strong>{hoursLabel(data.totals.seconds)}</strong> <Muted>· {money(data.totals.targetCents)} target pay</Muted>
          </div>
          {data.allocation.map((a) => (
            <div key={a.bucket} className="gg-biz-alloc__row">
              <div className="gg-biz-alloc__head">
                <span>{BUCKET_LABELS[a.bucket]}</span>
                <span>
                  {hoursLabel(a.seconds)} · {a.pct == null ? "—" : `${a.pct.toFixed(0)}%`} <Muted>/ {a.targetPct}%</Muted>
                </span>
              </div>
              <Meter pct={a.pct} target={a.targetPct} label={BUCKET_LABELS[a.bucket]} />
            </div>
          ))}
        </SectionCard>

        <SectionCard
          title={`Held for confirmation (${data.pending.length})`}
          action={
            data.pending.length > 0 ? (
              <div className="gg-biz-row">
                <Button size="sm" variant="primary" loading={busy} onClick={() => void bulk("entry.confirm", selected.size ? [...selected] : data.pending.map((p) => p.id))}>
                  {selected.size ? `Confirm ${selected.size}` : "Confirm all"}
                </Button>
                <Button size="sm" variant="ghost" disabled={busy || selected.size === 0} onClick={() => void bulk("entry.reject", [...selected])}>
                  Discard
                </Button>
              </div>
            ) : null
          }
        >
          {data.pending.length === 0 ? (
            <p className="gg-muted">Nothing waiting. Quiet stretches while a timer runs, over-long offline sessions and forgotten timers land here instead of being counted.</p>
          ) : (
            <ul className="gg-biz-entries">
              {data.pending.map((e) => (
                <li key={e.id} className="gg-biz-entry gg-biz-entry--pending">
                  <input
                    type="checkbox"
                    aria-label={`Select ${cat(e.category_key)?.label ?? e.category_key} ${timeOfDay(e.started_at)}`}
                    checked={selected.has(e.id)}
                    onChange={() =>
                      setSelected((s) => {
                        const n = new Set(s);
                        if (n.has(e.id)) n.delete(e.id);
                        else n.add(e.id);
                        return n;
                      })
                    }
                  />
                  <div className="gg-biz-entry__main">
                    <div>
                      <strong>{hoursLabel(secs(e))}</strong> {cat(e.category_key)?.label ?? e.category_key}
                    </div>
                    <Muted>
                      {dayLabel(e.started_at)} {timeOfDay(e.started_at)}–{timeOfDay(e.ended_at)} · {e.pending_reason ? REASONS[e.pending_reason] : ""}
                    </Muted>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => setEditing(e)}>
                    Edit
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      <SectionCard title="Time log">
        {byDay.size === 0 ? (
          <p className="gg-muted">No time in this period.</p>
        ) : (
          [...byDay.entries()].map(([day, list]) => {
            const counted = list.filter((e) => e.status === "confirmed");
            const total = counted.reduce((s, e) => s + secs(e), 0);
            return (
              <div key={day} className="gg-biz-day">
                <h3 className="gg-biz-day__head">
                  <span>{dayLabel(chicagoMidnight(day).toISOString())}</span>
                  <span>
                    {hoursLabel(total)} · {money(counted.reduce((s, e) => s + earnedCents(secs(e), e.rate_cents), 0))}
                  </span>
                </h3>
                <ul className="gg-biz-entries">
                  {list.map((e) => (
                    <li key={e.id} className={`gg-biz-entry ${e.status === "rejected" ? "gg-biz-entry--rejected" : ""}`}>
                      <div className="gg-biz-entry__time">
                        {timeOfDay(e.started_at)}–{e.ended_at ? timeOfDay(e.ended_at) : "now"}
                        <div className="gg-muted">{hoursLabel(secs(e))}</div>
                      </div>
                      <div className="gg-biz-entry__main">
                        <div>
                          {cat(e.category_key)?.label ?? e.category_key}{" "}
                          {e.source === "auto" && <Badge tone="info">auto</Badge>}
                          {e.source === "manual" && <Badge tone="neutral">manual</Badge>}
                          {e.status === "rejected" && <Badge tone="danger">discarded</Badge>}
                          {!e.ended_at && <Badge tone="success" dot>running</Badge>}
                        </div>
                        <Muted>
                          {[coll(e.collection_id), proj(e.project_id), e.note, e.evidence?.actions ? `${e.evidence.actions} actions` : null].filter(Boolean).join(" · ") || " "}
                        </Muted>
                      </div>
                      {e.ended_at && e.status !== "rejected" && (
                        <Button size="sm" variant="ghost" onClick={() => setEditing(e)}>
                          Edit
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })
        )}
      </SectionCard>

      <SectionCard title="Work away from the dashboard">
        <p>
          Dashboard work is tracked automatically. For everything else — sorting cards, driving, streaming, coding, working with Claude — tap a one-tap timer in the top bar, or save these links to your phone's home screen (Share → Add to Home Screen) or an iPhone Shortcut ("Open URL"). Opening one starts that timer.
        </p>
        <ul className="gg-biz-shortcuts">
          {QUICK_TIMERS.map((q) => {
            const url = `${window.location.origin}/admin_dashboard?start=${q.categoryKey}`;
            return (
              <li key={q.categoryKey}>
                <span>{q.label}</span>
                <code>{url}</code>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="copy"
                  onClick={() => {
                    void navigator.clipboard?.writeText(url).then(
                      () => toast.success("Link copied."),
                      () => toast.error("Couldn't copy — select the link instead."),
                    );
                  }}
                >
                  Copy
                </Button>
              </li>
            );
          })}
        </ul>
        <p className="gg-muted">
          GitHub, Vercel and AI-tool activity isn't read automatically yet: those connections need your authorization and aren't set up, so nothing is claimed from them. Log that work with a timer or Add time.
        </p>
      </SectionCard>

      {adding && <EntryModal data={data} onClose={() => setAdding(false)} onSaved={() => void reload()} />}
      {editing && <EntryModal data={data} entry={editing} onClose={() => setEditing(null)} onSaved={() => void reload()} />}
    </div>
  );
}

function EntryModal({ data, entry, onClose, onSaved }: { data: TimeData; entry?: Entry; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const now = new Date();
  const [categoryKey, setCategoryKey] = useState(entry?.category_key ?? QUICK_TIMERS[0].categoryKey);
  const [start, setStart] = useState(toLocalInput(entry?.started_at ?? new Date(now.getTime() - 3600000).toISOString()));
  const [end, setEnd] = useState(toLocalInput(entry?.ended_at ?? now.toISOString()));
  const [collectionId, setCollectionId] = useState(entry?.collection_id ?? "");
  const [projectId, setProjectId] = useState(entry?.project_id ?? "");
  const [note, setNote] = useState(entry?.note ?? "");
  const [rememberPage, setRememberPage] = useState(false);
  const [saving, setSaving] = useState(false);
  const page = entry?.source === "auto" && entry.evidence?.pages ? Object.entries(entry.evidence.pages).sort((a, b) => b[1] - a[1])[0]?.[0] : undefined;
  const groups: Record<Bucket, BizCategory[]> = { revenue: [], development: [], admin: [] };
  for (const c of data.categories) if (c.active || c.key === categoryKey) groups[c.bucket].push(c);

  function quick(minutes: number) {
    const e = new Date();
    setEnd(toLocalInput(e.toISOString()));
    setStart(toLocalInput(new Date(e.getTime() - minutes * 60000).toISOString()));
  }

  async function save() {
    const s = fromLocalInput(start);
    const e = fromLocalInput(end);
    if (!s || !e) return toast.error("Enter a valid start and end.");
    setSaving(true);
    try {
      if (entry) {
        await bizAction(entry.status === "pending" ? "entry.update" : "entry.update", {
          id: entry.id,
          categoryKey,
          collectionId: collectionId || null,
          projectId: projectId || null,
          note,
          startedAt: s,
          endedAt: e,
          ...(rememberPage && page ? { rememberPage: page } : {}),
        });
        toast.success("Entry updated.");
      } else {
        await bizAction("entry.create", { categoryKey, collectionId: collectionId || null, projectId: projectId || null, note, startedAt: s, endedAt: e });
        toast.success("Time added.");
      }
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save.");
    } finally {
      setSaving(false);
    }
  }

  async function discard() {
    if (!entry) return;
    setSaving(true);
    try {
      await bizAction("entry.reject", { ids: [entry.id] });
      toast.success("Entry discarded (kept in the audit trail).");
      onSaved();
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't discard.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={entry ? "Edit time" : "Add time"}
      footer={
        <>
          {entry && (
            <Button variant="ghost" onClick={() => void discard()} disabled={saving}>
              Discard
            </Button>
          )}
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="gg-biz-form">
        <label className="gg-field__label" htmlFor="biz-entry-cat">
          Category
        </label>
        <select id="biz-entry-cat" className="gg-input" value={categoryKey} onChange={(e) => setCategoryKey(e.target.value)}>
          {(Object.keys(groups) as Bucket[]).map((b) => (
            <optgroup key={b} label={BUCKET_LABELS[b]}>
              {groups[b].map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {!entry && (
          <div className="gg-biz-row">
            <Muted>Just finished:</Muted>
            {[15, 30, 60, 120].map((m) => (
              <button key={m} type="button" className="gg-chip" onClick={() => quick(m)}>
                {m < 60 ? `${m}m` : `${m / 60}h`}
              </button>
            ))}
          </div>
        )}
        <div className="gg-form-grid">
          <div>
            <label className="gg-field__label" htmlFor="biz-entry-start">
              Start
            </label>
            <input id="biz-entry-start" type="datetime-local" className="gg-input" value={start} onChange={(e) => setStart(e.target.value)} />
          </div>
          <div>
            <label className="gg-field__label" htmlFor="biz-entry-end">
              End
            </label>
            <input id="biz-entry-end" type="datetime-local" className="gg-input" value={end} onChange={(e) => setEnd(e.target.value)} />
          </div>
        </div>
        <div className="gg-form-grid">
          <div>
            <label className="gg-field__label" htmlFor="biz-entry-coll">
              Collection
            </label>
            <select id="biz-entry-coll" className="gg-input" value={collectionId} onChange={(e) => setCollectionId(e.target.value)}>
              <option value="">None</option>
              {data.collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="gg-field__label" htmlFor="biz-entry-proj">
              Project
            </label>
            <select id="biz-entry-proj" className="gg-input" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">None</option>
              {data.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <label className="gg-field__label" htmlFor="biz-entry-note">
          Note
        </label>
        <input id="biz-entry-note" className="gg-input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        {page && entry && categoryKey !== entry.category_key && (
          <label className="gg-check-inline">
            <input type="checkbox" checked={rememberPage} onChange={(e) => setRememberPage(e.target.checked)} />
            Always count work on the “{page}” page as {data.categories.find((c) => c.key === categoryKey)?.label}
          </label>
        )}
        {entry?.status === "pending" && <p className="gg-muted">Saving keeps it held; confirm it from the list to count it.</p>}
        <p className="gg-muted">Times are Central (America/Chicago). Counted time can't overlap other counted time.</p>
      </div>
    </Modal>
  );
}
