import { useEffect, useState } from "react";
import { Icon } from "../ui/Icon";
import { NAV_GROUPS, navGroupOf, navItemsFor, type NavGroupKey, type NavItem } from "./nav";
import { NAV_BADGES, badgeText, type NavBadgeCounts } from "../../utils/navBadges";
import { useAdminRole } from "../../hooks/useAdminRole";

// The admin menu: Overview (and Business, for the owner) at the top, then a
// handful of groups that each collapse to one row. The group holding the open
// page opens itself; the others stay as they were left on this device. A
// closed group shows the total waiting inside it, so nothing that needs
// attention is hidden. Collapsed to icons, a group's icon opens the menu with
// that group showing.

/** "/admin_dashboard/x?y=1" → "/admin_dashboard/x" */
const pathOnly = (p: string) => p.split("?")[0].replace(/\/+$/, "");

const OPEN_KEY = "gg-admin-nav-open";

function readOpen(): NavGroupKey[] {
  try {
    const raw = window.localStorage.getItem(OPEN_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((k): k is NavGroupKey => NAV_GROUPS.some((g) => g.key === k)) : [];
  } catch {
    return [];
  }
}

function writeOpen(keys: NavGroupKey[]) {
  try {
    window.localStorage.setItem(OPEN_KEY, JSON.stringify(keys));
  } catch {
    /* private mode or storage full: the menu still works, it just won't remember */
  }
}

export function Sidebar({
  activeKey,
  activePath,
  collapsed,
  mobileOpen,
  counts,
  onNavigate,
  onToggleCollapse,
  onCloseMobile,
}: {
  activeKey: string;
  /** The current path, to mark the open subsection. */
  activePath?: string;
  collapsed: boolean;
  mobileOpen: boolean;
  counts: NavBadgeCounts;
  onNavigate: (path: string) => void;
  onToggleCollapse: () => void;
  onCloseMobile: () => void;
}) {
  const role = useAdminRole();
  const items = navItemsFor(role);
  const activeGroup = navGroupOf(activeKey);
  const here = pathOnly(activePath ?? "");

  const [open, setOpen] = useState<Set<NavGroupKey>>(() => {
    const s = new Set(readOpen());
    if (activeGroup) s.add(activeGroup);
    return s;
  });

  // Moving to a page in a closed group opens that group.
  const [shownGroup, setShownGroup] = useState(activeGroup);
  if (activeGroup !== shownGroup) {
    setShownGroup(activeGroup);
    if (activeGroup && !open.has(activeGroup)) setOpen(new Set(open).add(activeGroup));
  }
  useEffect(() => writeOpen([...open]), [open]);

  function toggle(key: NavGroupKey) {
    if (collapsed) {
      // From the icon rail: show the full menu with this group open.
      setOpen(new Set(open).add(key));
      onToggleCollapse();
      return;
    }
    const next = new Set(open);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setOpen(next);
  }

  const badgeFor = (item: NavItem) => {
    const def = NAV_BADGES[item.key];
    const n = def ? counts[def.count] ?? 0 : 0;
    return { def, n };
  };

  function renderItem(item: NavItem, nested: boolean) {
    const { def, n } = badgeFor(item);
    const active = activeKey === item.key;
    const children = item.children && active && !collapsed ? item.children : null;
    return (
      <div key={item.key} className="gg-navgroup">
        <button
          className={`gg-navlink ${nested ? "gg-navlink--nested" : ""} ${active ? "gg-navlink--active" : ""}`}
          onClick={() => {
            onNavigate(item.path);
            onCloseMobile();
          }}
          aria-current={active ? "page" : undefined}
          title={collapsed ? (def && n > 0 ? `${item.label}: ${def.describe(n)}` : item.label) : undefined}
        >
          <span className="gg-navlink__icon">
            <Icon name={item.icon} size={nested ? 17 : 20} />
          </span>
          {!collapsed && <span className="gg-navlink__label">{item.label}</span>}
          {def && n > 0 && (
            <>
              <span className={`gg-navlink__badge ${collapsed ? "gg-navlink__badge--dot" : ""}`} aria-hidden="true">
                {collapsed ? "" : badgeText(n)}
              </span>
              <span className="gg-visually-hidden">, {def.describe(n)}</span>
            </>
          )}
        </button>
        {children && (
          <ul className="gg-navsub" aria-label={item.label}>
            {children.map((child) => {
              const current = here === child.path;
              return (
                <li key={child.key}>
                  <button
                    className={`gg-navsub__link ${current ? "gg-navsub__link--active" : ""}`}
                    aria-current={current ? "page" : undefined}
                    onClick={() => {
                      onNavigate(child.path);
                      onCloseMobile();
                    }}
                  >
                    {child.label}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    );
  }

  return (
    <>
      {mobileOpen && <div className="gg-sidebar__scrim" onClick={onCloseMobile} aria-hidden="true" />}
      <aside
        className={["gg-sidebar", collapsed ? "gg-sidebar--collapsed" : "", mobileOpen ? "gg-sidebar--mobile-open" : ""]
          .filter(Boolean)
          .join(" ")}
        aria-label="Primary"
      >
        <div className="gg-sidebar__brand">
          <img src="/logo.png" alt="Geega Games" className="gg-sidebar__logo" width={40} height={35} />
          {!collapsed && (
            <span className="gg-sidebar__wordmark">
              Geega <span className="gg-sidebar__wordmark-admin">Admin</span>
            </span>
          )}
        </div>

        <nav className="gg-sidebar__nav">
          {items.filter((item) => !item.group).map((item) => renderItem(item, false))}

          {NAV_GROUPS.map((group) => {
            const groupItems = items.filter((item) => item.group === group.key);
            if (groupItems.length === 0) return null;
            const isOpen = open.has(group.key) && !collapsed;
            const holdsActive = activeGroup === group.key;
            const waiting = groupItems
              .map((item) => ({ item, ...badgeFor(item) }))
              .filter((b) => b.def && b.n > 0);
            const total = waiting.reduce((sum, b) => sum + b.n, 0);
            const detail = waiting.map((b) => `${b.item.label}: ${b.def!.describe(b.n)}`).join(", ");
            const listId = `gg-navgroup-${group.key}`;
            return (
              <div key={group.key} className={`gg-navsection ${isOpen ? "gg-navsection--open" : ""}`}>
                <button
                  type="button"
                  className={`gg-navlink gg-navsection__head ${holdsActive && !isOpen ? "gg-navlink--active" : ""} ${holdsActive ? "gg-navsection__head--here" : ""}`}
                  aria-expanded={isOpen}
                  aria-controls={isOpen ? listId : undefined}
                  onClick={() => toggle(group.key)}
                  title={collapsed ? (total > 0 ? `${group.label}: ${detail}` : group.label) : undefined}
                >
                  <span className="gg-navlink__icon">
                    <Icon name={group.icon} size={20} />
                  </span>
                  {!collapsed && <span className="gg-navlink__label">{group.label}</span>}
                  {total > 0 && !isOpen && (
                    <>
                      <span className={`gg-navlink__badge ${collapsed ? "gg-navlink__badge--dot" : ""}`} aria-hidden="true">
                        {collapsed ? "" : badgeText(total)}
                      </span>
                      <span className="gg-visually-hidden">, {detail}</span>
                    </>
                  )}
                  {!collapsed && <Icon name="chevronDown" size={16} className="gg-navsection__chevron" />}
                </button>
                {isOpen && (
                  <div id={listId} className="gg-navsection__items" role="group" aria-label={group.label}>
                    {groupItems.map((item) => renderItem(item, true))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        <button
          className="gg-sidebar__collapse"
          onClick={onToggleCollapse}
          aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
        >
          <Icon name={collapsed ? "chevronRight" : "chevronLeft"} size={18} />
          {!collapsed && <span>Collapse</span>}
        </button>
      </aside>
    </>
  );
}
