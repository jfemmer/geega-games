import { Fragment, useEffect, useMemo, useState } from "react";
import { ToastProvider } from "./components/ui/ToastProvider";
import { AdminLayout } from "./components/layout/AdminLayout";
import { AdminAuthGate } from "./components/auth/AdminAuthGate";
import { SECTION_TITLES } from "./components/layout/nav";
import { useRouter, adminSection, ADMIN_BASE } from "./hooks/useRouter";
import { OverviewPage } from "./pages/OverviewPage";
import { InventoryPage } from "./pages/InventoryPage";
import { OrdersPage } from "./pages/OrdersPage";
import { PosPage } from "./pages/PosPage";
import { TradeEvaluatorPage } from "./pages/TradeEvaluatorPage";
import { TradesPage } from "./pages/trades/TradesPage";
import { ConsignmentsPage } from "./pages/consignments/ConsignmentsPage";
import { PickupRequestsPage } from "./pages/PickupRequestsPage";
import { ScanSessionsPage } from "./pages/scan/ScanSessionsPage";
import { ScanReviewPage } from "./pages/scan/ScanReviewPage";
import { QuickApprovePage } from "./pages/scan/QuickApprovePage";
import { AnnouncementsPage } from "./pages/AnnouncementsPage";
import { BuyingLeadsPage } from "./pages/BuyingLeadsPage";
import { AcquisitionsPage } from "./pages/acquisitions/AcquisitionsPage";
import { SortingPage } from "./pages/sorting/SortingPage";
import { ReferralLeadsPage } from "./pages/ReferralLeadsPage";
import { PartnersPage } from "./pages/PartnersPage";
import { MarketingPage } from "./pages/MarketingPage";
import { UsersPage } from "./pages/UsersPage";
import { TrendsPage } from "./pages/TrendsPage";
import { MarketInsightsPage } from "./pages/MarketInsightsPage";
import { MarketIntelPage } from "./pages/marketIntel/MarketIntelPage";
import { MI_SUBSECTIONS, miSubsectionOf } from "./utils/marketIntel";
import { BusinessPage } from "./pages/business/BusinessPage";
import { BIZ_SUBSECTIONS, bizSubsectionOf } from "./utils/business";
import { StorewideSalePage } from "./pages/StorewideSalePage";
import { VacationModePage } from "./pages/VacationModePage";
import { CheckoutSettingsPage } from "./pages/CheckoutSettingsPage";
import { YardSaleModePage } from "./pages/YardSaleModePage";
import { AuditLogPage } from "./pages/AuditLogPage";
import { CubeChecklistPage } from "./pages/CubeChecklistPage";
import { TournamentsPage } from "./pages/TournamentsPage";
import "../foilShimmer.css";
import "./admin.css";

// The dashboard itself is only rendered once AdminAuthGate confirms a signed-in
// admin/staff user. The gate handles login, the not-authorized state, and
// loading; server endpoints re-check the role, so access control does not rely
// on the client alone.
export default function AdminApp() {
  return (
    <AdminAuthGate>
      <AdminDashboard />
    </AdminAuthGate>
  );
}

function AdminDashboard() {
  const { path, navigate } = useRouter();

  // Normalise /admin -> /admin_dashboard once.
  useEffect(() => {
    const clean = path.split("?")[0].replace(/\/+$/, "");
    if (clean === "/admin") {
      navigate(ADMIN_BASE + window.location.search, { replace: true });
    }
  }, [path, navigate]);

  // Tapping a push notification while the app is open: the service worker
  // asks us to route in place (public/admin-sw.js). Bumping `openNonce`
  // remounts the page so it reads its ?lead= / ?submission= / ?order= again.
  const [openNonce, setOpenNonce] = useState(0);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; path?: unknown } | null;
      if (data?.type !== "gg-admin-navigate" || typeof data.path !== "string") return;
      if (!data.path.startsWith(ADMIN_BASE)) return;
      navigate(data.path);
      setOpenNonce((n) => n + 1);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [navigate]);

  const section = adminSection(path);
  const query = useMemo(() => {
    const qIndex = path.indexOf("?");
    return new URLSearchParams(qIndex >= 0 ? path.slice(qIndex) : "");
  }, [path]);

  const breadcrumb = [SECTION_TITLES[section] ?? "Overview"];
  if (section === "market-intel") {
    const sub = miSubsectionOf(path);
    if (sub !== "overview") breadcrumb.push(MI_SUBSECTIONS.find((s) => s.key === sub)?.label ?? "");
  }
  if (section === "business") {
    const sub = bizSubsectionOf(path);
    if (sub !== "overview") breadcrumb.push(BIZ_SUBSECTIONS.find((s) => s.key === sub)?.label ?? "");
  }

  function renderPage() {
    switch (section) {
      case "inventory":
        return <InventoryPage query={query} onNavigate={navigate} />;
      case "orders":
        return <OrdersPage query={query} onNavigate={navigate} />;
      case "pos":
        return <PosPage />;
      case "trade-evaluator":
        return <TradeEvaluatorPage />;
      case "trades":
        return <TradesPage query={query} onNavigate={navigate} />;
      case "consignments":
        return <ConsignmentsPage query={query} onNavigate={navigate} />;
      case "pickup":
        return <PickupRequestsPage onNavigate={navigate} />;
      case "scanning": {
        // /scanning, /scanning/:sessionId, or /scanning/:sessionId/approve
        const clean = path.split("?")[0].replace(/\/+$/, "");
        const rest = clean.startsWith(ADMIN_BASE)
          ? clean.slice(ADMIN_BASE.length + 1)
          : "";
        const parts = rest.split("/");
        const sessionId = parts[1];
        if (!sessionId) return <ScanSessionsPage onNavigate={navigate} />;
        return parts[2] === "approve" ? (
          <QuickApprovePage key={sessionId} sessionId={sessionId} onNavigate={navigate} />
        ) : (
          <ScanReviewPage key={sessionId} sessionId={sessionId} query={query} onNavigate={navigate} />
        );
      }
      case "announcements":
        return <AnnouncementsPage />;
      case "buying-leads":
        return <BuyingLeadsPage query={query} />;
      case "acquisitions":
        return <AcquisitionsPage />;
      case "sorting":
        return <SortingPage query={query} />;
      case "partner-leads":
        return <ReferralLeadsPage query={query} onNavigate={navigate} />;
      case "partners":
        return <PartnersPage query={query} />;
      case "marketing":
        return <MarketingPage />;
      case "users":
        return <UsersPage query={query} />;
      case "trends":
        return <TrendsPage />;
      case "market-insights":
        return <MarketInsightsPage query={query} onNavigate={navigate} />;
      case "market-intel":
        return <MarketIntelPage path={path} onNavigate={navigate} />;
      case "business":
        return <BusinessPage path={path} onNavigate={navigate} />;
      case "sale":
        return <StorewideSalePage />;
      case "yard-sale":
        return <YardSaleModePage onNavigate={navigate} />;
      case "vacation":
        return <VacationModePage />;
      case "checkout-settings":
        return <CheckoutSettingsPage />;
      case "audit-log":
        return <AuditLogPage />;
      case "cube-checklist":
        return <CubeChecklistPage />;
      case "tournaments":
        return <TournamentsPage query={query} onNavigate={navigate} />;
      case "overview":
      default:
        return <OverviewPage onNavigate={navigate} />;
    }
  }

  return (
    <ToastProvider>
      <AdminLayout
        activeKey={section}
        activePath={path}
        breadcrumb={breadcrumb}
        onNavigate={navigate}
      >
        <Fragment key={`${section}:${openNonce}`}>{renderPage()}</Fragment>
      </AdminLayout>
    </ToastProvider>
  );
}