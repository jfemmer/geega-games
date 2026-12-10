import { adminFetch } from "../repositories/apiClient";
import { BIZ_ENDPOINT, bizUrl } from "../pages/business/bizApi";
import { detectWork, jobRateCents, type BizCategory, type TimerAction, type TimerView } from "../utils/business";

// The owner's work timer, shared by the TopBar widget and the Business pages.
//
// The database is the source of truth (biz_timer_state / biz_time_entries via
// /api/admin/business), so a timer survives refreshes, navigation and
// switching devices: every device shows what the server says, polled every
// 30 seconds and after every action. Actions taken while offline are queued
// here (localStorage) with the time they happened and a unique id, then sent
// when the connection is back; the server applies each id once, so a retry
// can never double-count.
//
// Activity: while a timer is running, meaningful interaction with the admin
// dashboard (taps, clicks, typing, scrolling — never mouse movement, never
// what's typed) on a visible page is counted and sent as a heartbeat about
// once a minute, with the page it happened on. It's kept as evidence on the
// time entry, and activity on Orders keeps the automatic packing timer going.
// Nothing is sent while no timer runs, and activity never starts or switches
// a timer: the only automatic timer is the packing one, started on the server
// when the owner starts packing an order.

export interface TimerSettings {
  /** The packing timer stops after this many quiet minutes on Orders. */
  inactivityMinutes: number;
  /** Start a timer automatically when packing an order. */
  autoTrack: boolean;
  pageCategories: Record<string, string>;
  hourlyTargetCents: number;
  maxOfflineHours: number;
}

export interface Lookups {
  categories: BizCategory[];
  projects: { id: string; name: string; status: string; category_key: string | null }[];
  collections: { id: string; label: string; status: string }[];
}

export interface TimerSnapshot {
  enabled: boolean;
  view: TimerView | null;
  settings: TimerSettings | null;
  clockOffsetMs: number;
  queued: number;
  offline: boolean;
  error: string | null;
  lastLocalActivity: number | null;
  busy: boolean;
}

interface QueuedOp {
  op: TimerAction;
  args: Record<string, unknown>;
}

const VIEW_KEY = "gg-biz-timer:v1:view";
const QUEUE_KEY = "gg-biz-timer:v1:queue";
const POLL_MS = 30_000;
const TICK_MS = 5_000;
const HEARTBEAT_MS = 60_000;
const LOOKUPS_TTL_MS = 5 * 60_000;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown) {
  try {
    if (value == null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: the server still has the truth */
  }
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  // RFC 4122 v4 from Math.random (only for very old browsers).
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError || (typeof navigator !== "undefined" && navigator.onLine === false);
}

class BizTimerStore {
  private snap: TimerSnapshot = {
    enabled: false,
    view: null,
    settings: null,
    clockOffsetMs: 0,
    queued: 0,
    offline: false,
    error: null,
    lastLocalActivity: null,
    busy: false,
  };
  private listeners = new Set<() => void>();
  private path = "/admin_dashboard";
  private queue: QueuedOp[] = [];
  private flushPromise: Promise<void> | null = null;
  private timers: number[] = [];
  private detach: (() => void) | null = null;
  // Activity since the last heartbeat that reached the server.
  private actions = 0;
  private firstAt: number | null = null;
  private lastAt: number | null = null;
  private prevActivityAt: number | null = null;
  private lastSent = 0;
  private sending = false;
  private lookups: { at: number; data: Lookups } | null = null;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = () => this.snap;

  private set(patch: Partial<TimerSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  private serverIso(localMs: number): string {
    return new Date(localMs + this.snap.clockOffsetMs).toISOString();
  }

  private applyView(view: TimerView, sentAt: number) {
    const receivedAt = Date.now();
    const offset = view.serverNow ? new Date(view.serverNow).getTime() - (sentAt + receivedAt) / 2 : this.snap.clockOffsetMs;
    write(VIEW_KEY, view);
    this.set({ view, clockOffsetMs: Number.isFinite(offset) ? offset : 0, offline: false });
  }

  /* --------------------------- lifecycle --------------------------- */

  enable() {
    if (this.snap.enabled || typeof window === "undefined") return;
    this.queue = read<QueuedOp[]>(QUEUE_KEY, []);
    this.set({ enabled: true, view: read<TimerView | null>(VIEW_KEY, null), queued: this.queue.length });

    const onActivity = (e: Event) => {
      if (document.visibilityState !== "visible") return;
      if (e.type === "keydown" && (e as KeyboardEvent).repeat) return;
      const now = Date.now();
      if (this.firstAt == null) {
        this.prevActivityAt = this.lastAt ?? this.snap.lastLocalActivity;
        this.firstAt = now;
      }
      this.lastAt = now;
      this.actions += 1;
      if (!this.snap.lastLocalActivity || now - this.snap.lastLocalActivity > 1000) this.set({ lastLocalActivity: now });
    };
    let lastWheel = 0;
    const onWheel = (e: Event) => {
      const now = Date.now();
      if (now - lastWheel < 2000) return;
      lastWheel = now;
      onActivity(e);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void this.refresh();
    };
    const onOnline = () => void this.refresh();
    const opts = { capture: true, passive: true } as const;
    for (const t of ["pointerdown", "keydown", "input", "change"]) window.addEventListener(t, onActivity, opts);
    window.addEventListener("wheel", onWheel, opts);
    window.addEventListener("scroll", onWheel, opts);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    this.detach = () => {
      for (const t of ["pointerdown", "keydown", "input", "change"]) window.removeEventListener(t, onActivity, opts);
      window.removeEventListener("wheel", onWheel, opts);
      window.removeEventListener("scroll", onWheel, opts);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
    };
    this.timers.push(
      window.setInterval(() => {
        if (document.visibilityState === "visible") void this.refresh();
      }, POLL_MS),
      window.setInterval(() => void this.tick(), TICK_MS),
    );
    void this.refresh();
  }

  disable(clear = false) {
    this.detach?.();
    this.detach = null;
    this.timers.forEach((t) => window.clearInterval(t));
    this.timers = [];
    if (clear) {
      write(VIEW_KEY, null);
      write(QUEUE_KEY, null);
      this.queue = [];
    }
    this.set({ enabled: false, view: clear ? null : this.snap.view, queued: this.queue.length });
  }

  setPath(path: string) {
    this.path = path;
  }

  /** What the current page usually is, to suggest a job when starting a timer. */
  detect() {
    return detectWork(this.path, this.snap.settings?.pageCategories ?? {});
  }

  /* --------------------------- server sync --------------------------- */

  async refresh(): Promise<void> {
    if (!this.snap.enabled) return;
    await this.flush();
    if (this.queue.length > 0) return; // still offline; keep the optimistic view
    const sentAt = Date.now();
    try {
      const res = await adminFetch<{ timer: TimerView; settings: TimerSettings }>(bizUrl("timer"), { method: "GET" });
      this.set({
        settings: {
          inactivityMinutes: res.settings.inactivityMinutes,
          autoTrack: res.settings.autoTrack,
          pageCategories: res.settings.pageCategories ?? {},
          hourlyTargetCents: res.settings.hourlyTargetCents,
          maxOfflineHours: res.settings.maxOfflineHours,
        },
      });
      this.applyView(res.timer, sentAt);
    } catch (err) {
      if (isNetworkError(err)) this.set({ offline: true });
      else this.set({ error: err instanceof Error ? err.message : "Couldn't load the timer." });
    }
  }

  private async post(op: TimerAction, args: Record<string, unknown>): Promise<TimerView> {
    const sentAt = Date.now();
    const res = await adminFetch<{ timer: TimerView }>(BIZ_ENDPOINT, { method: "POST", body: { action: "timer", op, args }, notify: false });
    this.applyView(res.timer, sentAt);
    return res.timer;
  }

  /** Sends queued actions in order. A call while a send is in flight waits for it, then tries again. */
  private async flush(): Promise<void> {
    if (this.flushPromise) await this.flushPromise.catch(() => undefined);
    if (this.queue.length === 0) return;
    if (this.flushPromise) return this.flushPromise;
    this.flushPromise = this.sendQueue().finally(() => {
      this.flushPromise = null;
    });
    return this.flushPromise;
  }

  private async sendQueue(): Promise<void> {
    while (this.queue.length > 0) {
      const next = this.queue[0];
      try {
        await this.post(next.op, next.args);
      } catch (err) {
        if (isNetworkError(err)) {
          this.set({ offline: true });
          return;
        }
        // Refused for good (e.g. already running on another device): drop it, show why.
        this.set({ error: err instanceof Error ? err.message : "A queued timer action couldn't be applied." });
      }
      this.queue.shift();
      write(QUEUE_KEY, this.queue);
      this.set({ queued: this.queue.length });
    }
  }

  /** One timer action. Applied optimistically; queued if offline. Throws only for refusals. */
  async act(op: Exclude<TimerAction, "heartbeat" | "state">, args: Record<string, unknown> = {}): Promise<void> {
    const at = Date.now();
    const full = { ...args, opId: newId(), at: this.serverIso(at) };
    this.optimistic(op, full);
    this.set({ busy: true, error: null });
    try {
      if (this.queue.length > 0) throw new TypeError("queued behind earlier actions");
      await this.post(op, full);
    } catch (err) {
      if (isNetworkError(err)) {
        this.queue.push({ op, args: full });
        write(QUEUE_KEY, this.queue);
        this.set({ queued: this.queue.length, offline: navigator.onLine === false || this.snap.offline });
        void this.flush();
      } else {
        this.set({ error: err instanceof Error ? err.message : "That didn't work." });
        await this.refresh();
        throw err;
      }
    } finally {
      this.set({ busy: false });
    }
  }

  private optimistic(op: TimerAction, args: Record<string, unknown>) {
    const v = this.snap.view;
    if (!v) return;
    const at = String(args.at);
    const defaultRate = this.snap.settings?.hourlyTargetCents ?? 0;
    const rateFor = (categoryKey: string) => jobRateCents(this.lookups?.data.categories, categoryKey, defaultRate);
    let next: TimerView = v;
    if (op === "start" || op === "switch") {
      next = {
        ...v,
        state: "running",
        entry: {
          id: "local",
          startedAt: at,
          categoryKey: String(args.categoryKey),
          collectionId: (args.collectionId as string) ?? null,
          projectId: (args.projectId as string) ?? null,
          note: (args.note as string) ?? null,
          source: "timer",
          rateCents: rateFor(String(args.categoryKey)),
        },
        pausedContext: null,
        lastActivityAt: at,
      };
    } else if (op === "retag" && v.entry) {
      next = { ...v, entry: { ...v.entry, categoryKey: String(args.categoryKey), collectionId: (args.collectionId as string) ?? null, projectId: (args.projectId as string) ?? null, note: (args.note as string) ?? null, source: "timer", rateCents: rateFor(String(args.categoryKey)) } };
    } else if (op === "pause" && v.entry) {
      next = {
        ...v,
        state: "paused",
        pausedContext: { category_key: v.entry.categoryKey, collection_id: v.entry.collectionId, project_id: v.entry.projectId, note: v.entry.note },
        pausedAt: at,
        entry: null,
      };
    } else if (op === "resume" && v.pausedContext) {
      const c = v.pausedContext;
      next = {
        ...v,
        state: "running",
        entry: { id: "local", startedAt: at, categoryKey: c.category_key, collectionId: c.collection_id, projectId: c.project_id, note: c.note, source: "timer", rateCents: rateFor(c.category_key) },
        pausedContext: null,
        lastActivityAt: at,
      };
    } else if (op === "stop") {
      next = { ...v, state: "idle", entry: null, pausedContext: null, notice: null };
    } else if (op === "keep") {
      next = { ...v, lastActivityAt: at, notice: null };
    }
    write(VIEW_KEY, next);
    this.set({ view: next });
  }

  /* --------------------------- heartbeats --------------------------- */

  private async tick() {
    if (!this.snap.enabled || this.sending || this.actions === 0 || this.firstAt == null || this.lastAt == null) return;
    if (this.queue.length > 0) return void this.flush();
    // Nothing is reported while no timer runs; activity from then is dropped.
    if (this.snap.view?.state !== "running") {
      this.actions = 0;
      this.prevActivityAt = this.lastAt;
      this.firstAt = null;
      return;
    }
    const now = Date.now();
    const detected = this.detect();

    const resumedAfterQuiet = this.prevActivityAt == null || this.firstAt - this.prevActivityAt >= HEARTBEAT_MS;
    const due = now - this.lastSent >= HEARTBEAT_MS || (resumedAfterQuiet && now - this.firstAt >= 2000);
    if (!due) return;

    const batch = { actions: this.actions, firstAt: this.firstAt, lastAt: this.lastAt };
    this.sending = true;
    try {
      await this.post("heartbeat", {
        firstAt: this.serverIso(batch.firstAt),
        lastAt: this.serverIso(batch.lastAt),
        actions: batch.actions,
        page: detected.page,
      });
      this.lastSent = Date.now();
      // Only what was sent is cleared; activity that arrived meanwhile stays for the next beat.
      this.actions = Math.max(this.actions - batch.actions, 0);
      if (this.actions === 0) {
        this.prevActivityAt = this.lastAt;
        this.firstAt = null;
      } else {
        this.firstAt = batch.lastAt;
      }
    } catch (err) {
      if (isNetworkError(err)) this.set({ offline: true });
    } finally {
      this.sending = false;
    }
  }

  /* --------------------------- lookups --------------------------- */

  async loadLookups(force = false): Promise<Lookups> {
    if (!force && this.lookups && Date.now() - this.lookups.at < LOOKUPS_TTL_MS) return this.lookups.data;
    const data = await adminFetch<Lookups>(bizUrl("lookups"), { method: "GET" });
    this.lookups = { at: Date.now(), data };
    return data;
  }

  cachedLookups(): Lookups | null {
    return this.lookups?.data ?? null;
  }

  clearError() {
    this.set({ error: null });
  }
}

export const bizTimer = new BizTimerStore();
