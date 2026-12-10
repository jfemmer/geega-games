import { PageHeader } from "../../components/layout/PageHeader";
import { Tabs } from "../../components/ui/Nav";
import { EmptyState, Spinner } from "../../components/ui/States";
import { useAdminRole } from "../../hooks/useAdminRole";
import { MI_ADMIN_BASE, MI_SUBSECTIONS, miSubsectionOf, type MiSubsection } from "../../utils/marketIntel";
import { ExperimentNote } from "./MiBits";
import { MiOverview } from "./MiOverview";
import { MiPredictions } from "./MiPredictions";
import { MiTrends } from "./MiTrends";
import { MiResults } from "./MiResults";
import { MiInventory } from "./MiInventory";
import { MiPortfolio } from "./MiPortfolio";
import { MiAccuracy } from "./MiAccuracy";
import { MiReview } from "./MiReview";
import { MiSettingsPage } from "./MiSettings";

// Market Intelligence (owner only): the MTG price-prediction experiment. Each
// subsection is its own path (/admin_dashboard/market-intel/<key>) so the
// sidebar, the back button and links all work; the tabs repeat the sidebar's
// subsections for phones, where the sidebar is tucked away.

const DESCRIPTIONS: Record<MiSubsection, string> = {
  overview: "Daily MTG price predictions, checked against what actually happened.",
  predictions: "Cards the model expects to rise in the next 30 days, cross-referenced with your stock.",
  trends: "Sets and cards gathering momentum, and early signals not yet strong enough to predict.",
  results: "Every recorded prediction and what happened at each checkpoint.",
  inventory: "Your cards that are predicted to rise, and where to buy predicted cards for less than they're worth.",
  portfolio: "One simulated copy bought for every prediction, sold by fixed rules. No real money.",
  accuracy: "Is the model better than chance and better than simply buying what's already rising?",
  review: "What made predictions work, learned each morning from every card the model scored, and changes that would pick better.",
  settings: "Model terms, cost assumptions and price sources.",
};

export function MarketIntelPage({ path, onNavigate }: { path: string; onNavigate: (path: string) => void }) {
  const role = useAdminRole();
  const sub = miSubsectionOf(path);
  const go = (key: string) => onNavigate(key === "overview" ? MI_ADMIN_BASE : `${MI_ADMIN_BASE}/${key}`);

  if (role === null) {
    return (
      <div className="gg-page">
        <Spinner label="Loading" />
      </div>
    );
  }
  if (role !== "admin") {
    return (
      <div className="gg-page">
        <EmptyState icon="target" title="Owner only" message="Market Intelligence is only available to the store owner." />
      </div>
    );
  }

  const title = sub === "overview" ? "Market Intelligence" : (MI_SUBSECTIONS.find((s) => s.key === sub)?.label ?? "Market Intelligence");
  return (
    <div className="gg-page gg-mi">
      <PageHeader title={title} description={DESCRIPTIONS[sub]} />
      <div className="gg-mi-tabs">
        <Tabs items={MI_SUBSECTIONS.map((s) => ({ key: s.key, label: s.label }))} active={sub} onChange={go} ariaLabel="Market Intelligence sections" />
      </div>
      <ExperimentNote />
      {sub === "overview" && <MiOverview onGo={go} />}
      {sub === "predictions" && <MiPredictions onNavigate={onNavigate} />}
      {sub === "trends" && <MiTrends />}
      {sub === "results" && <MiResults />}
      {sub === "inventory" && <MiInventory onNavigate={onNavigate} />}
      {sub === "portfolio" && <MiPortfolio />}
      {sub === "accuracy" && <MiAccuracy />}
      {sub === "review" && <MiReview />}
      {sub === "settings" && <MiSettingsPage />}
    </div>
  );
}
