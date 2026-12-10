// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";

// Admin number badges: which count shows on which part of the sidebar, the
// total on the phone menu button and app icon, and keeping them fresh.

const rpc = vi.fn();

vi.mock("../src/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: {
    rpc: (...args: unknown[]) => rpc(...args),
    auth: {
      getSession: async () => ({ data: { session: { access_token: "token" } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  },
}));

const { Sidebar } = await import("../src/admin/components/layout/Sidebar");
const { useNavBadges } = await import("../src/admin/hooks/useNavBadges");
const { adminFetch, ADMIN_DATA_CHANGED_EVENT } = await import("../src/admin/repositories/apiClient");
const { navBadgesRepository } = await import("../src/admin/repositories/navBadges.supabase");
const {
  EMPTY_NAV_BADGES,
  badgeText,
  isNewSignup,
  navBadgeTotal,
  parseNavBadges,
} = await import("../src/admin/utils/navBadges");

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  rpc.mockReset();
});

describe("badge counts", () => {
  it("reads the database function's counts, treating anything odd as zero", () => {
    expect(parseNavBadges({ new_leads: 2, waiting_pickups: "3", new_users: -1, needs_packing: 1.7 })).toEqual({
      ...EMPTY_NAV_BADGES,
      new_leads: 2,
      waiting_pickups: 3,
      needs_packing: 1,
    });
    expect(parseNavBadges(null)).toEqual(EMPTY_NAV_BADGES);
    expect(parseNavBadges("nope")).toEqual(EMPTY_NAV_BADGES);
  });

  it("adds everything up for the menu button and app icon, and caps the label at 99+", () => {
    expect(navBadgeTotal({ ...EMPTY_NAV_BADGES, new_leads: 2, new_partner_leads: 1, waiting_pickups: 3, new_users: 4 })).toBe(10);
    expect(badgeText(7)).toBe("7");
    expect(badgeText(100)).toBe("99+");
  });

  it("marks customers New only if they signed up after the last visit", () => {
    const since = "2026-09-26T12:00:00Z";
    expect(isNewSignup({ createdAt: "2026-09-26T13:00:00Z", source: "account_signup" }, since)).toBe(true);
    expect(isNewSignup({ createdAt: "2026-09-26T11:00:00Z", source: "account_signup" }, since)).toBe(false);
    // Staff-added and imported customers aren't news.
    expect(isNewSignup({ createdAt: "2026-09-26T13:00:00Z", source: "manual" }, since)).toBe(false);
    expect(isNewSignup({ createdAt: "2026-09-26T13:00:00Z", source: "import" }, since)).toBe(false);
    expect(isNewSignup({ createdAt: "2026-09-26T13:00:00Z", source: "checkout" }, null)).toBe(false);
  });
});

describe("Sidebar", () => {
  // The session in this file has no role, so the menu is staff's: no Business,
  // no Market Intelligence.
  beforeEach(() => window.localStorage.clear());

  function renderSidebar(counts: Partial<typeof EMPTY_NAV_BADGES>, opts: { collapsed?: boolean; activeKey?: string } = {}) {
    const onToggleCollapse = vi.fn();
    const onNavigate = vi.fn();
    const view = render(
      <Sidebar
        activeKey={opts.activeKey ?? "overview"}
        collapsed={opts.collapsed ?? false}
        mobileOpen={false}
        counts={{ ...EMPTY_NAV_BADGES, ...counts }}
        onNavigate={onNavigate}
        onToggleCollapse={onToggleCollapse}
        onCloseMobile={() => {}}
      />,
    );
    return { ...view, onToggleCollapse, onNavigate };
  }
  const group = (name: string | RegExp) => screen.getByRole("button", { name, expanded: false });
  const open = (name: string | RegExp) => act(async () => group(name).click());

  it("keeps the menu short: Overview, then six groups, all closed", () => {
    renderSidebar({});
    const nav = screen.getByRole("navigation");
    const groups = within(nav).getAllByRole("button", { expanded: false });
    expect(groups.map((b) => b.textContent)).toEqual(["Sales", "Stock", "Buying", "Marketing & Events", "Insights", "Settings"]);
    expect(screen.getByRole("button", { name: "Overview" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Orders" })).toBeNull();
  });

  it("shows what's waiting on a closed group, and each item's own number once it's open", async () => {
    renderSidebar({ new_leads: 2, new_partner_leads: 1, waiting_pickups: 3, new_users: 4 });
    expect(group("Buying, Buying Leads: 2 new, Partner Leads: 1 new")).toHaveTextContent("3");
    expect(group("Sales, Pickup Requests: 3 waiting")).toHaveTextContent("3");
    expect(group("Settings, Users: 4 new since you last looked")).toHaveTextContent("4");
    expect(group("Stock")).not.toHaveTextContent(/\d/);

    await open(/^Buying/);
    await open(/^Sales/);
    await open(/^Settings/);
    expect(screen.getByRole("button", { name: "Buying Leads, 2 new" })).toHaveTextContent("2");
    expect(screen.getByRole("button", { name: "Partner Leads, 1 new" })).toHaveTextContent("1");
    expect(screen.getByRole("button", { name: "Pickup Requests, 3 waiting" })).toHaveTextContent("3");
    expect(screen.getByRole("button", { name: "Users, 4 new since you last looked" })).toHaveTextContent("4");
    // An open group doesn't repeat the total.
    expect(screen.getByRole("button", { name: "Buying", expanded: true })).not.toHaveTextContent(/\d/);
  });

  it("counts partner applications waiting for a decision on Partners, and in the total", async () => {
    renderSidebar({ new_partner_applications: 2 });
    await open(/^Buying/);
    expect(screen.getByRole("button", { name: "Partners, 2 applications waiting" })).toHaveTextContent("2");
    expect(navBadgeTotal({ ...EMPTY_NAV_BADGES, new_partner_applications: 2, new_leads: 1 })).toBe(3);
    expect(parseNavBadges({ new_partner_applications: "1" }).new_partner_applications).toBe(1);
    // Marketing has no badge.
    await open("Marketing & Events");
    expect(screen.getByRole("button", { name: "Marketing" })).toBeInTheDocument();
  });

  it("keeps the existing Orders and Inventory badges", async () => {
    renderSidebar({ needs_packing: 5, open_photo_requests: 1 });
    await open(/^Sales/);
    await open(/^Stock/);
    expect(screen.getByRole("button", { name: "Orders, 5 to pack" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Inventory, 1 photo request waiting" })).toBeInTheDocument();
  });

  it("shows nothing when there's nothing waiting", async () => {
    renderSidebar({});
    await open("Buying");
    await open("Settings");
    expect(screen.getByRole("button", { name: "Buying Leads" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Users" })).toBeInTheDocument();
  });

  it("opens the group of the page you're on, and remembers what you opened", async () => {
    const first = renderSidebar({}, { activeKey: "orders" });
    expect(screen.getByRole("button", { name: "Sales", expanded: true })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Orders" })).toHaveAttribute("aria-current", "page");
    await open("Insights");
    await act(async () => screen.getByRole("button", { name: "Market Insights" }).click());
    expect(first.onNavigate).toHaveBeenCalledWith("/admin_dashboard/market-insights");
    first.unmount();

    renderSidebar({}, { activeKey: "overview" });
    expect(screen.getByRole("button", { name: "Insights", expanded: true })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sales", expanded: true })).toBeInTheDocument();
    // Closing works, and is remembered too.
    await act(async () => screen.getByRole("button", { name: "Sales", expanded: true }).click());
    expect(screen.queryByRole("button", { name: "Orders" })).toBeNull();
    expect(JSON.parse(window.localStorage.getItem("gg-admin-nav-open")!)).toEqual(["insights"]);
  });

  it("still tells you the count when the sidebar is collapsed to icons, and a group icon opens the menu", async () => {
    const { onToggleCollapse } = renderSidebar({ waiting_pickups: 2 }, { collapsed: true });
    expect(screen.getByTitle("Sales: Pickup Requests: 2 waiting")).toBeInTheDocument();
    await act(async () => screen.getByTitle("Sales: Pickup Requests: 2 waiting").click());
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem("gg-admin-nav-open")!)).toEqual(["selling"]);
  });
});

describe("useNavBadges", () => {
  function Probe({ page }: { page: string }) {
    const counts = useNavBadges(page);
    return <output data-testid="total">{navBadgeTotal(counts)}</output>;
  }

  const flush = () => act(async () => {});

  it("loads the counts, refreshes soon after an admin change, and mirrors the total on the app icon", async () => {
    vi.useFakeTimers();
    const setAppBadge = vi.fn(async () => {});
    const clearAppBadge = vi.fn(async () => {});
    Object.defineProperty(navigator, "setAppBadge", { value: setAppBadge, configurable: true });
    Object.defineProperty(navigator, "clearAppBadge", { value: clearAppBadge, configurable: true });

    rpc
      .mockResolvedValueOnce({ data: { new_leads: 1, waiting_pickups: 2 }, error: null })
      .mockResolvedValue({ data: {}, error: null });

    render(<Probe page="overview" />);
    await flush();
    expect(rpc).toHaveBeenCalledWith("admin_nav_badges");
    expect(screen.getByTestId("total")).toHaveTextContent("3");
    expect(setAppBadge).toHaveBeenLastCalledWith(3);

    // A lead gets reviewed somewhere in the admin…
    window.dispatchEvent(new Event(ADMIN_DATA_CHANGED_EVENT));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(screen.getByTestId("total")).toHaveTextContent("0");
    expect(clearAppBadge).toHaveBeenCalled();
  });

  it("keeps the last counts when a refresh fails", async () => {
    rpc
      .mockResolvedValueOnce({ data: { new_partner_leads: 2 }, error: null })
      .mockResolvedValue({ data: null, error: { message: "offline" } });
    const { rerender } = render(<Probe page="overview" />);
    await flush();
    expect(screen.getByTestId("total")).toHaveTextContent("2");
    rerender(<Probe page="orders" />);
    await flush();
    expect(screen.getByTestId("total")).toHaveTextContent("2");
  });
});

describe("marking Users as seen", () => {
  it("returns the previous visit and refreshes the badges", async () => {
    const changed = vi.fn();
    window.addEventListener(ADMIN_DATA_CHANGED_EVENT, changed);
    rpc.mockResolvedValue({ data: "2026-09-19T12:00:00+00:00", error: null });
    await expect(navBadgesRepository.markUsersSeen()).resolves.toBe("2026-09-19T12:00:00+00:00");
    expect(rpc).toHaveBeenCalledWith("admin_mark_section_seen", { p_section: "users" });
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener(ADMIN_DATA_CHANGED_EVENT, changed);
  });
});

describe("adminFetch", () => {
  it("announces a change after a successful save, but not after a read or a failure", async () => {
    const changed = vi.fn();
    window.addEventListener(ADMIN_DATA_CHANGED_EVENT, changed);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await adminFetch("/api/admin/x", { method: "GET" });
    expect(changed).not.toHaveBeenCalled();

    await adminFetch("/api/admin/x", { method: "POST", body: { a: 1 } });
    expect(changed).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: "nope" }), { status: 500 }));
    await expect(adminFetch("/api/admin/x", { method: "PATCH", body: {} })).rejects.toThrow("nope");
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener(ADMIN_DATA_CHANGED_EVENT, changed);
  });
});
