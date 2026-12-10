// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The owner's work timer on the client (src/admin/services/bizTimer.ts):
// actions taken offline are queued with the time they happened and a unique
// id, survive a reload, and are sent once the connection is back; a refusal
// isn't retried forever; a timer started on another device shows up on the
// next sync; and only real interaction (never an open tab) is reported as
// activity — only while a timer runs, with the page it happened on but never
// a category (activity doesn't start or switch timers any more).

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../src/admin/repositories/apiClient", () => ({ adminFetch: fetchMock, notifyAdminDataChanged: () => undefined }));

type Call = { url: string; init: { method: string; body?: Record<string, unknown> } };
const calls: Call[] = [];

function serverView(over: Record<string, unknown> = {}) {
  return {
    state: "idle",
    entry: null,
    pausedContext: null,
    pausedAt: null,
    lastActivityAt: null,
    notice: null,
    serverNow: new Date().toISOString(),
    pendingCount: 0,
    todaySeconds: 0,
    todayTargetCents: 0,
    ...over,
  };
}
const SETTINGS = { inactivityMinutes: 30, autoTrack: true, pageCategories: {}, hourlyTargetCents: 2000, maxOfflineHours: 6 };

let online = true;
let server = serverView();

async function load() {
  vi.resetModules();
  return (await import("../src/admin/services/bizTimer")).bizTimer;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(new Date("2026-06-12T15:00:00Z"));
  window.localStorage.clear();
  calls.length = 0;
  online = true;
  server = serverView();
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init: Call["init"]) => {
    calls.push({ url, init });
    if (!online) throw new TypeError("Failed to fetch");
    if (init.method === "GET") return { timer: server, settings: SETTINGS };
    const body = init.body!;
    if (body.op === "start") server = serverView({ state: "running", entry: { id: "e1", startedAt: body.args && (body.args as { at: string }).at, categoryKey: (body.args as { categoryKey: string }).categoryKey, source: "timer", rateCents: 2000 } });
    if (body.op === "stop") server = serverView();
    return { timer: server };
  });
});
afterEach(() => {
  vi.useRealTimers();
});

const posts = () => calls.filter((c) => c.init.method === "POST").map((c) => c.init.body as { op: string; args: Record<string, unknown> });

describe("timer client", () => {
  it("queues an offline start with its original time, keeps it across a reload, and sends it once when back online", async () => {
    let timer = await load();
    timer.enable();
    await vi.waitFor(() => expect(timer.getSnapshot().settings).not.toBeNull());

    online = false;
    await timer.act("start", { categoryKey: "inventory_processing" });
    expect(timer.getSnapshot().view?.state).toBe("running"); // shown right away
    expect(timer.getSnapshot().queued).toBe(1);
    const queued = JSON.parse(window.localStorage.getItem("gg-biz-timer:v1:queue")!);
    expect(queued[0]).toMatchObject({ op: "start", args: { categoryKey: "inventory_processing" } });
    expect(queued[0].args.opId).toMatch(/^[0-9a-f-]{36}$/);
    const startedAt = queued[0].args.at as string;
    expect(Math.abs(new Date(startedAt).getTime() - new Date("2026-06-12T15:00:00Z").getTime())).toBeLessThan(1000);

    // Reload the page while still offline: the running timer and the queue survive.
    timer.disable();
    timer = await load();
    vi.setSystemTime(new Date("2026-06-12T15:10:00Z"));
    timer.enable();
    expect(timer.getSnapshot().view?.state).toBe("running");
    expect(timer.getSnapshot().queued).toBe(1);

    online = true;
    await timer.refresh();
    const starts = posts().filter((p) => p.op === "start");
    // Sent with the time it happened (not the time it synced), under the same id.
    expect(starts.at(-1)!.args).toMatchObject({ categoryKey: "inventory_processing", at: startedAt, opId: queued[0].args.opId });
    expect(timer.getSnapshot().queued).toBe(0);
    expect(window.localStorage.getItem("gg-biz-timer:v1:queue")).toBe("[]");
    timer.disable(true);
  });

  it("doesn't retry a refused action, and shows why", async () => {
    const timer = await load();
    timer.enable();
    await vi.waitFor(() => expect(timer.getSnapshot().settings).not.toBeNull());
    fetchMock.mockImplementationOnce(async () => {
      throw new Error("A timer is already running. Switch or stop it first.");
    });
    await expect(timer.act("start", { categoryKey: "card_pricing" })).rejects.toThrow(/already running/);
    expect(timer.getSnapshot().queued).toBe(0);
    expect(timer.getSnapshot().error).toMatch(/already running/);
    timer.disable(true);
  });

  it("picks up a timer started on another device", async () => {
    const timer = await load();
    timer.enable();
    await vi.waitFor(() => expect(timer.getSnapshot().view?.state).toBe("idle"));
    server = serverView({ state: "running", entry: { id: "phone", startedAt: "2026-06-12T14:30:00Z", categoryKey: "business_travel", source: "timer", rateCents: 2000 } });
    vi.advanceTimersByTime(30_000);
    await vi.waitFor(() => expect(timer.getSnapshot().view?.entry?.id).toBe("phone"));
    timer.disable(true);
  });

  it("reports real interaction only while a timer runs, and nothing for an idle open tab", async () => {
    const timer = await load();
    timer.setPath("/admin_dashboard/scanning/abc");
    timer.enable();
    await vi.waitFor(() => expect(timer.getSnapshot().settings).not.toBeNull());

    // No timer running: interaction isn't reported (and never starts one).
    window.dispatchEvent(new Event("pointerdown"));
    vi.advanceTimersByTime(65_000);
    await Promise.resolve();
    expect(posts().filter((p) => p.op === "heartbeat")).toHaveLength(0);

    server = serverView({ state: "running", entry: { id: "pack", startedAt: "2026-06-12T15:00:00Z", categoryKey: "order_fulfillment", source: "auto", rateCents: 1500 } });
    await timer.refresh();

    // An open tab with no interaction: no heartbeat, however long.
    vi.advanceTimersByTime(5 * 60_000);
    await Promise.resolve();
    expect(posts().filter((p) => p.op === "heartbeat")).toHaveLength(0);

    window.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", repeat: true })); // held key: once
    vi.advanceTimersByTime(5_000);
    await vi.waitFor(() => expect(posts().filter((p) => p.op === "heartbeat")).toHaveLength(1));
    const beat = posts().find((p) => p.op === "heartbeat")!.args;
    expect(beat).toMatchObject({ actions: 2, page: "scanning" });
    expect(beat).not.toHaveProperty("categoryKey");
    expect(typeof beat.firstAt).toBe("string");

    // A hidden tab records nothing.
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    window.dispatchEvent(new Event("pointerdown"));
    vi.advanceTimersByTime(65_000);
    await Promise.resolve();
    expect(posts().filter((p) => p.op === "heartbeat")).toHaveLength(1);
    timer.disable(true);
  });
});
