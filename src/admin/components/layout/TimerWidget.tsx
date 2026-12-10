import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "../ui/Icon";
import { useClickOutside } from "../../hooks/useClickOutside";
import { useAdminRole } from "../../hooks/useAdminRole";
import { bizTimer, type Lookups } from "../../services/bizTimer";
import {
  BIZ_ADMIN_BASE,
  BUCKET_LABELS,
  QUICK_TIMERS,
  clockLabel,
  earnedCents,
  hoursLabel,
  jobRateCents,
  money,
  runningSeconds,
  type Bucket,
  type BizCategory,
} from "../../utils/business";

// The owner's work timer, always in the top bar (owner role only, like the
// Business pages). Start / pause / resume / stop / switch, the current job,
// collection or project, elapsed time and the pay it's earning at that job's
// rate. The only automatic timer is the packing one: "Start packing" on an
// order starts it and it stops when packing is done (see biz_timer_op). It
// keeps working offline. Opening /admin_dashboard?start=<category> starts a
// timer in one tap — that's what home-screen and Shortcuts links use.

function useTimer() {
  return useSyncExternalStore(bizTimer.subscribe, bizTimer.getSnapshot, bizTimer.getSnapshot);
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [active]);
  return now;
}

const timeFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" });

export function TimerWidget({ path, onNavigate }: { path: string; onNavigate: (path: string) => void }) {
  const role = useAdminRole();
  if (role !== "admin") return null;
  return <TimerWidgetInner path={path} onNavigate={onNavigate} />;
}

function TimerWidgetInner({ path, onNavigate }: { path: string; onNavigate: (path: string) => void }) {
  const snap = useTimer();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, open, () => setOpen(false));

  useEffect(() => {
    bizTimer.enable();
    return () => bizTimer.disable();
  }, []);
  useEffect(() => {
    bizTimer.setPath(path);
  }, [path]);

  // One-tap start from a link: ?start=<category>[&note=…]
  const handled = useRef<string | null>(null);
  useEffect(() => {
    const qIndex = path.indexOf("?");
    if (qIndex < 0 || !snap.settings) return;
    const params = new URLSearchParams(path.slice(qIndex));
    const start = params.get("start");
    if (!start || handled.current === path || !/^[a-z0-9_]{2,40}$/.test(start)) return;
    handled.current = path;
    const note = params.get("note") ?? undefined;
    params.delete("start");
    params.delete("note");
    const clean = path.slice(0, qIndex) + (params.toString() ? `?${params.toString()}` : "");
    window.history.replaceState({}, "", clean);
    window.dispatchEvent(new PopStateEvent("popstate"));
    const running = snap.view?.state === "running" && snap.view.entry?.source !== "auto";
    void bizTimer.act(running ? "switch" : "start", { categoryKey: start, note }).then(() => setOpen(true), () => setOpen(true));
  }, [path, snap.settings, snap.view]);

  const view = snap.view;
  const running = view?.state === "running" && !!view.entry;
  const paused = view?.state === "paused";
  const now = useNow(running || paused);
  const elapsed = view ? runningSeconds(view, now, snap.clockOffsetMs) : 0;
  const lookups = bizTimer.cachedLookups();
  const category = lookups?.categories.find((c) => c.key === (running ? view?.entry?.categoryKey : view?.pausedContext?.category_key));
  const packing = running && view?.entry?.source === "auto";
  const packingOrders = view?.entry?.packingOrders ?? 0;

  useEffect(() => {
    if (running || paused) void bizTimer.loadLookups().catch(() => undefined);
  }, [running, paused]);

  let label: string;
  let tone: string;
  if (running) {
    label = clockLabel(elapsed);
    tone = packing ? "auto" : "running";
  } else if (paused) {
    label = "Paused";
    tone = "paused";
  } else {
    label = view ? `${hoursLabel(view.todaySeconds)} today` : "Timer";
    tone = "stopped";
  }

  return (
    <div className="gg-popover-wrap gg-timer" ref={ref}>
      <button
        type="button"
        className={`gg-timer__pill gg-timer__pill--${tone}`}
        onClick={() => {
          setOpen((v) => !v);
          void bizTimer.loadLookups().catch(() => undefined);
        }}
        aria-expanded={open}
        aria-label={
          running
            ? `Timer running: ${packing ? "packing orders" : (category?.label ?? "work")}, ${clockLabel(elapsed)}`
            : paused
              ? "Timer paused"
              : "Work timer"
        }
      >
        <Icon name={running ? (packing ? "package" : "clock") : paused ? "pause" : "play"} size={16} />
        <span className="gg-timer__time">{label}</span>
        {running && (packing || category) && (
          <span className="gg-timer__cat">{packing ? (packingOrders > 1 ? `Packing ${packingOrders} orders` : "Packing") : category!.label}</span>
        )}
        {snap.queued > 0 && <Icon name="cloudOff" size={14} className="gg-timer__offline" title="Offline — will sync" />}
        {(view?.pendingCount ?? 0) > 0 && <span className="gg-badge-count">{view?.pendingCount}</span>}
      </button>
      {open && (
        <TimerPanel
          snap={snap}
          elapsed={elapsed}
          now={now}
          detected={bizTimer.detect()}
          onClose={() => setOpen(false)}
          onNavigate={(p) => {
            setOpen(false);
            onNavigate(p);
          }}
        />
      )}
    </div>
  );
}

function groupCategories(categories: BizCategory[]) {
  const groups: Record<Bucket, BizCategory[]> = { revenue: [], development: [], admin: [] };
  for (const c of categories) if (c.active) groups[c.bucket].push(c);
  return groups;
}

function TimerPanel({
  snap,
  elapsed,
  now,
  detected,
  onClose,
  onNavigate,
}: {
  snap: ReturnType<typeof useTimer>;
  elapsed: number;
  now: number;
  detected: { categoryKey: string; collectionId: string | null };
  onClose: () => void;
  onNavigate: (path: string) => void;
}) {
  const view = snap.view;
  const running = view?.state === "running" && !!view.entry;
  const paused = view?.state === "paused";
  const packing = running && view?.entry?.source === "auto";
  const packingOrders = view?.entry?.packingOrders ?? 0;
  const [lookups, setLookups] = useState<Lookups | null>(bizTimer.cachedLookups());
  const [lookupError, setLookupError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    bizTimer.loadLookups().then(
      (l) => live && setLookups(l),
      (e: unknown) => live && setLookupError(e instanceof Error ? e.message : "Couldn't load categories."),
    );
    return () => {
      live = false;
    };
  }, []);

  const current = running
    ? { categoryKey: view!.entry!.categoryKey, collectionId: view!.entry!.collectionId, projectId: view!.entry!.projectId, note: view!.entry!.note }
    : paused && view?.pausedContext
      ? { categoryKey: view.pausedContext.category_key, collectionId: view.pausedContext.collection_id, projectId: view.pausedContext.project_id, note: view.pausedContext.note }
      : { categoryKey: detected.categoryKey, collectionId: detected.collectionId, projectId: null, note: null };

  const [categoryKey, setCategoryKey] = useState(current.categoryKey);
  const [collectionId, setCollectionId] = useState(current.collectionId ?? "");
  const [projectId, setProjectId] = useState(current.projectId ?? "");
  const [note, setNote] = useState(current.note ?? "");
  const changed =
    categoryKey !== current.categoryKey || (collectionId || null) !== current.collectionId || (projectId || null) !== current.projectId || (note.trim() || null) !== (current.note ?? null);

  const groups = useMemo(() => groupCategories(lookups?.categories ?? []), [lookups]);
  const catLabel = (key: string) => lookups?.categories.find((c) => c.key === key)?.label ?? key.replace(/_/g, " ");
  const context = { categoryKey, collectionId: collectionId || null, projectId: projectId || null, note: note.trim() || null };
  const defaultRate = snap.settings?.hourlyTargetCents ?? 0;
  const rate = view?.entry?.rateCents ?? jobRateCents(lookups?.categories, categoryKey, defaultRate);
  const todaySeconds = (view?.todaySeconds ?? 0) + (running ? Math.max(0, (now + snap.clockOffsetMs - new Date(view!.serverNow).getTime()) / 1000) : 0);
  const optionLabel = (c: BizCategory) => (c.rateCents != null && c.rateCents !== defaultRate ? `${c.label} · ${money(c.rateCents)}/h` : c.label);

  const run = (fn: () => Promise<void>) => void fn().catch(() => undefined);

  return (
    <div className="gg-popover gg-timer-panel" role="dialog" aria-label="Work timer">
      <header className="gg-timer-panel__head">
        <div>
          <div className="gg-timer-panel__status">
            {packing ? "Packing orders · tracked automatically" : running ? "Timer running" : paused ? "Paused" : "Not tracking"}
          </div>
          <div className="gg-timer-panel__clock">{running ? clockLabel(elapsed) : paused ? "—" : "0:00:00"}</div>
          <div className="gg-timer-panel__sub">
            {running ? `${money(earnedCents(elapsed, rate))} earned this session (${money(rate)}/h) · ` : ""}
            Today {hoursLabel(todaySeconds)} · {money((view?.todayTargetCents ?? 0) + (running ? earnedCents(Math.max(0, todaySeconds - (view?.todaySeconds ?? 0)), rate) : 0))}
          </div>
        </div>
        <button type="button" className="gg-icon-btn" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </header>

      {snap.queued > 0 && (
        <p className="gg-timer-panel__note gg-timer-panel__note--warn">
          <Icon name="cloudOff" size={14} /> Offline: {snap.queued} action{snap.queued === 1 ? "" : "s"} will sync when you're back online.
        </p>
      )}
      {snap.error && (
        <p className="gg-timer-panel__note gg-timer-panel__note--danger" role="alert">
          {snap.error}{" "}
          <button type="button" className="gg-linkbtn" onClick={() => bizTimer.clearError()}>
            Dismiss
          </button>
        </p>
      )}
      {view?.notice && (
        <p className="gg-timer-panel__note gg-timer-panel__note--warn">
          {view.notice === "packing_idle"
            ? `The packing timer stopped at your last activity on Orders${view.packingActivityAt ? ` (${timeFmt.format(new Date(view.packingActivityAt))})` : ""}, after ${snap.settings?.inactivityMinutes ?? 30} quiet minutes. Add any missing time in the time log.`
            : view.notice === "long_session"
              ? `A timer ran past ${snap.settings?.maxOfflineHours ?? 6} hours, so it was stopped there. The extra time is waiting for your review.`
              : "A timer was left running, so it was stopped. The extra time is waiting for your review."}{" "}
          <button type="button" className="gg-linkbtn" disabled={snap.busy} onClick={() => run(() => bizTimer.act("keep"))}>
            OK
          </button>
        </p>
      )}
      {packing && (
        <p className="gg-timer-panel__note">
          <Icon name="package" size={14} /> Started when you began packing{packingOrders > 1 ? ` (${packingOrders} orders open)` : ""}. It stops by itself when you mark {packingOrders > 1 ? "them" : "it"} ready to ship, or at your last activity on Orders after {snap.settings?.inactivityMinutes ?? 30} quiet minutes.
        </p>
      )}

      <div className="gg-timer-panel__form">
        <label className="gg-field__label" htmlFor="gg-timer-cat">
          Working on
        </label>
        <select id="gg-timer-cat" className="gg-input" value={categoryKey} onChange={(e) => setCategoryKey(e.target.value)}>
          {!lookups && <option value={categoryKey}>{catLabel(categoryKey)}</option>}
          {(Object.keys(groups) as Bucket[]).map((bucket) => (
            <optgroup key={bucket} label={BUCKET_LABELS[bucket]}>
              {groups[bucket].map((c) => (
                <option key={c.key} value={c.key}>
                  {optionLabel(c)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <div className="gg-timer-panel__grid">
          <div>
            <label className="gg-field__label" htmlFor="gg-timer-coll">
              Collection
            </label>
            <select id="gg-timer-coll" className="gg-input" value={collectionId} onChange={(e) => setCollectionId(e.target.value)}>
              <option value="">None</option>
              {lookups?.collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="gg-field__label" htmlFor="gg-timer-proj">
              Project
            </label>
            <select id="gg-timer-proj" className="gg-input" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">None</option>
              {lookups?.projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        <input className="gg-input" placeholder="Note (optional)" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
        {lookupError && <p className="gg-field__error">{lookupError}</p>}
      </div>

      <div className="gg-timer-panel__actions">
        {!running && !paused && (
          <button type="button" className="gg-btn gg-btn--primary" disabled={snap.busy} onClick={() => run(() => bizTimer.act("start", context))}>
            <Icon name="play" size={17} /> <span>Start</span>
          </button>
        )}
        {running && changed && (
          <>
            <button type="button" className="gg-btn gg-btn--primary" disabled={snap.busy} onClick={() => run(() => bizTimer.act("switch", context))} title="Ends this stretch now and starts the new one">
              <Icon name="swap" size={17} /> <span>Switch now</span>
            </button>
            <button type="button" className="gg-btn gg-btn--secondary" disabled={snap.busy} onClick={() => run(() => bizTimer.act("retag", context))} title="Relabels the time since this stretch started">
              <span>Fix current</span>
            </button>
          </>
        )}
        {running && (
          <>
            <button type="button" className="gg-btn gg-btn--secondary" disabled={snap.busy} onClick={() => run(() => bizTimer.act("pause"))}>
              <Icon name="pause" size={17} /> <span>Pause</span>
            </button>
            <button type="button" className="gg-btn gg-btn--danger" disabled={snap.busy} onClick={() => run(() => bizTimer.act("stop"))}>
              <Icon name="stop" size={17} /> <span>Stop</span>
            </button>
          </>
        )}
        {paused && (
          <>
            <button type="button" className="gg-btn gg-btn--primary" disabled={snap.busy} onClick={() => run(() => bizTimer.act("resume"))}>
              <Icon name="play" size={17} /> <span>Resume</span>
            </button>
            <button type="button" className="gg-btn gg-btn--secondary" disabled={snap.busy} onClick={() => run(() => bizTimer.act("stop"))}>
              <Icon name="stop" size={17} /> <span>Stop</span>
            </button>
          </>
        )}
      </div>

      {!running && !paused && (
        <div className="gg-timer-panel__quick">
          <span className="gg-field__label">One tap</span>
          <div className="gg-timer-panel__chips">
            {QUICK_TIMERS.map((q) => (
              <button key={q.categoryKey} type="button" className="gg-chip" disabled={snap.busy} onClick={() => run(() => bizTimer.act("start", { categoryKey: q.categoryKey }))}>
                {q.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <footer className="gg-timer-panel__foot">
        <button type="button" className="gg-linkbtn" onClick={() => onNavigate(`${BIZ_ADMIN_BASE}/time`)}>
          {(view?.pendingCount ?? 0) > 0 ? `Review ${view?.pendingCount} held entr${view?.pendingCount === 1 ? "y" : "ies"}` : "Time log"}
        </button>
        <button type="button" className="gg-linkbtn" onClick={() => onNavigate(BIZ_ADMIN_BASE)}>
          Business overview
        </button>
      </footer>
      {!running && !paused && (
        <p className="gg-timer-panel__hint">
          {snap.settings?.autoTrack
            ? "Starting to pack an order starts a timer by itself. For anything else, start one here — it runs until you stop it."
            : "Start a timer for any work — it runs until you stop it."}
        </p>
      )}
    </div>
  );
}
