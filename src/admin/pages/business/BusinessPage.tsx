import { PageHeader } from "../../components/layout/PageHeader";
import { Tabs } from "../../components/ui/Nav";
import { EmptyState, Spinner } from "../../components/ui/States";
import { useAdminRole } from "../../hooks/useAdminRole";
import { BIZ_ADMIN_BASE, BIZ_SUBSECTIONS, bizSubsectionOf, type BizSubsection } from "../../utils/business";
import { BizOverview } from "./BizOverview";
import { BizTime } from "./BizTime";
import { BizPayday } from "./BizPayday";
import { BizExpenses } from "./BizExpenses";
import { BizMoney } from "./BizMoney";
import { BizProjects } from "./BizProjects";
import { BizSettings } from "./BizSettings";

// Business (owner only): time worked, owner pay, expenses, money, projects and
// the financial reset. Each subsection is its own path
// (/admin_dashboard/business/<key>) so the sidebar, back button and links
// work; the tabs repeat them for phones.

const DESCRIPTIONS: Record<BizSubsection, string> = {
  overview: "Whether Geega Games can pay you, how much capital it has, and where your time went.",
  time: "Hours worked by job, and time you add or fix by hand.",
  payday: "What you earned, what's safe to pay yourself, and a record of every week.",
  expenses: "Inventory, gas, supplies and everything else the business spends.",
  money: "Cash, other sales channels, statement imports and anything that needs review.",
  projects: "Business-development projects: hours and money in, verified results out.",
  settings: "Hourly rates per job, packing timer, reserves, goals and the financial reset.",
};

export function BusinessPage({ path, onNavigate }: { path: string; onNavigate: (path: string) => void }) {
  const role = useAdminRole();
  const sub = bizSubsectionOf(path);
  const go = (key: string) => onNavigate(key === "overview" ? BIZ_ADMIN_BASE : `${BIZ_ADMIN_BASE}/${key}`);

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
        <EmptyState icon="briefcase" title="Owner only" message="Business management is only available to the store owner." />
      </div>
    );
  }

  const title = sub === "overview" ? "Business" : (BIZ_SUBSECTIONS.find((s) => s.key === sub)?.label ?? "Business");
  return (
    <div className="gg-page gg-biz">
      <PageHeader title={title} description={DESCRIPTIONS[sub]} />
      <div className="gg-biz-tabs">
        <Tabs items={BIZ_SUBSECTIONS.map((s) => ({ key: s.key, label: s.label }))} active={sub} onChange={go} ariaLabel="Business sections" />
      </div>
      {sub === "overview" && <BizOverview onGo={go} />}
      {sub === "time" && <BizTime />}
      {sub === "payday" && <BizPayday onGo={go} />}
      {sub === "expenses" && <BizExpenses />}
      {sub === "money" && <BizMoney />}
      {sub === "projects" && <BizProjects />}
      {sub === "settings" && <BizSettings onGo={go} />}
    </div>
  );
}
