import { useEffect, useState, type ReactNode } from "react";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";
import { GlobalSearch } from "./GlobalSearch";
import { SECTION_TITLES } from "./nav";
import { useNavBadges } from "../../hooks/useNavBadges";
import { navBadgeTotal } from "../../utils/navBadges";
import { useToast } from "../../hooks/useToast";
import { supabase } from "../../../supabase";
import { disablePushForSignOut, syncPushOnOpen } from "../../services/push";
import { NotificationSettingsModal } from "./NotificationSettingsModal";
import { PushPromptBanner } from "./PushPromptBanner";
import { bizTimer } from "../../services/bizTimer";

export function AdminLayout({
  activeKey,
  activePath,
  breadcrumb,
  onNavigate,
  children,
}: {
  activeKey: string;
  /** The current path (marks the open subsection in the sidebar). */
  activePath?: string;
  breadcrumb: string[];
  onNavigate: (path: string) => void;
  children: ReactNode;
}) {
  const toast = useToast();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [pushSettingsOpen, setPushSettingsOpen] = useState(false);
  // Number badges: sidebar, phone menu button and app icon (see useNavBadges).
  const counts = useNavBadges(activeKey);

  // Register the admin service worker, and re-sync this device's push
  // subscription if notifications were on. Never prompts.
  useEffect(() => {
    void syncPushOnOpen();
  }, []);

  // "/" opens global search (unless typing in a field).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement;
      const typing =
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable;
      if (e.key === "/" && !typing && !searchOpen) {
        e.preventDefault();
        setSearchOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [searchOpen]);

  const fullBreadcrumb = [
    "Geega Admin",
    ...(breadcrumb.length ? breadcrumb : [SECTION_TITLES[activeKey] ?? "Overview"]),
  ];

  return (
    <div className="gg-admin">
      <Sidebar
        activeKey={activeKey}
        activePath={activePath}
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        counts={counts}
        onNavigate={onNavigate}
        onToggleCollapse={() => setCollapsed((v) => !v)}
        onCloseMobile={() => setMobileOpen(false)}
      />
      <div className={`gg-main ${collapsed ? "gg-main--collapsed" : ""}`}>
        <TopBar
          breadcrumb={fullBreadcrumb}
          activePath={activePath ?? ""}
          onOpenSearch={() => setSearchOpen(true)}
          onToggleSidebar={() => setMobileOpen((v) => !v)}
          menuBadge={navBadgeTotal(counts)}
          onNavigate={onNavigate}
          onOpenNotificationSettings={() => setPushSettingsOpen(true)}
          onSignOut={async () => {
            // Signed out = this device stops getting store alerts.
            await disablePushForSignOut();
            // And forgets this device's cached timer state.
            bizTimer.disable(true);
            const { error } = await supabase.auth.signOut();
            if (error) toast.error(error.message);
          }}
        />
        <main className="gg-content" id="gg-content" tabIndex={-1}>
          <PushPromptBanner onOpenSettings={() => setPushSettingsOpen(true)} />
          {children}
        </main>
      </div>
      <GlobalSearch
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onNavigate={onNavigate}
      />
      <NotificationSettingsModal open={pushSettingsOpen} onClose={() => setPushSettingsOpen(false)} />
    </div>
  );
}
