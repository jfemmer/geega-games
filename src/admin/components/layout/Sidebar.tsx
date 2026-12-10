import { Icon } from "../ui/Icon";
import { navItemsFor } from "./nav";
import { NAV_BADGES, badgeText, type NavBadgeCounts } from "../../utils/navBadges";
import { useAdminRole } from "../../hooks/useAdminRole";

/** "/admin_dashboard/x?y=1" → "/admin_dashboard/x" */
const pathOnly = (p: string) => p.split("?")[0].replace(/\/+$/, "");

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
  return (
    <>
      {mobileOpen && (
        <div
          className="gg-sidebar__scrim"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}
      <aside
        className={[
          "gg-sidebar",
          collapsed ? "gg-sidebar--collapsed" : "",
          mobileOpen ? "gg-sidebar--mobile-open" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        aria-label="Primary"
      >
        <div className="gg-sidebar__brand">
          <img
            src="/logo.png"
            alt="Geega Games"
            className="gg-sidebar__logo"
            width={40}
            height={35}
          />
          {!collapsed && (
            <span className="gg-sidebar__wordmark">
              Geega <span className="gg-sidebar__wordmark-admin">Admin</span>
            </span>
          )}
        </div>

        <nav className="gg-sidebar__nav">
          {navItemsFor(role).map((item) => {
            const badgeDef = NAV_BADGES[item.key];
            const badge = badgeDef ? counts[badgeDef.count] : 0;
            const active = activeKey === item.key;
            const children = item.children && active && !collapsed ? item.children : null;
            const here = pathOnly(activePath ?? "");
            return (
              <div key={item.key} className="gg-navgroup">
              <button
                className={`gg-navlink ${active ? "gg-navlink--active" : ""}`}
                onClick={() => {
                  onNavigate(item.path);
                  onCloseMobile();
                }}
                aria-current={active ? "page" : undefined}
                title={collapsed ? (badgeDef && badge > 0 ? `${item.label}: ${badgeDef.describe(badge)}` : item.label) : undefined}
              >
                <span className="gg-navlink__icon">
                  <Icon name={item.icon} size={20} />
                </span>
                {!collapsed && (
                  <span className="gg-navlink__label">{item.label}</span>
                )}
                {badgeDef && badge > 0 && (
                  <>
                    <span
                      className={`gg-navlink__badge ${
                        collapsed ? "gg-navlink__badge--dot" : ""
                      }`}
                      aria-hidden="true"
                    >
                      {collapsed ? "" : badgeText(badge)}
                    </span>
                    <span className="gg-visually-hidden">, {badgeDef.describe(badge)}</span>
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
