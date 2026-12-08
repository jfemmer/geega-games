import { useMemo, useState } from "react";
import { PageHeader } from "../../components/layout/PageHeader";
import { SectionCard, StatCard } from "../../components/ui/Card";
import { Tabs } from "../../components/ui/Nav";
import { DataTable, type Column } from "../../components/ui/DataTable";
import { EmptyState, ErrorState, TableSkeleton } from "../../components/ui/States";
import { useAsync } from "../../hooks/useAsync";
import { acquisitionsRepository, type AcquisitionDays } from "../../repositories/acquisitions.supabase";
import { NO_VISITS, rate, summarizeAcquisitions, type AcquisitionRow } from "../../utils/acquisitions";
import { formatCents } from "../../utils/format";
import { BulkRatesPanel } from "./BulkRatesPanel";

// Acquisitions: is the work of finding sellers paying off? Visits to the sell
// pages → leads → offers → purchases, and the money, by where sellers came from
// and by the page they landed on. Purchases and profit come from the numbers
// staff fill in on each lead (Buying Leads → a lead → Deal numbers).

const TABS = [
  { key: "performance", label: "Performance" },
  { key: "rates", label: "Bulk rates" },
];

const RANGES: { key: string; label: string; days: AcquisitionDays }[] = [
  { key: "7", label: "7 days", days: 7 },
  { key: "30", label: "30 days", days: 30 },
  { key: "90", label: "90 days", days: 90 },
];

const money = (cents: number) => (cents === 0 ? "—" : formatCents(cents));

function columns(firstHeader: string): Column<AcquisitionRow>[] {
  return [
    { key: "key", header: firstHeader, render: (r) => <span className="gg-ordercell__num">{r.key}</span> },
    { key: "visits", header: "Visits", align: "right", secondary: true, render: (r) => r.visits || "—" },
    { key: "leads", header: "Leads", align: "right", render: (r) => r.leads || "—" },
    { key: "qualified", header: "Offers", align: "right", secondary: true, render: (r) => r.qualified || "—" },
    { key: "bought", header: "Bought", align: "right", render: (r) => r.bought || "—" },
    { key: "spent", header: "Spent", align: "right", secondary: true, render: (r) => money(r.spentCents) },
    { key: "expected", header: "Expected profit", align: "right", render: (r) => money(r.expectedProfitCents) },
    {
      key: "realized",
      header: "Profit so far",
      align: "right",
      secondary: true,
      render: (r) => money(r.realizedProfitCents),
    },
  ];
}

export function AcquisitionsPage() {
  const [tab, setTab] = useState("performance");
  return (
    <div className="gg-page">
      <PageHeader
        title="Acquisitions"
        description="Where sellers come from, which become purchases, and what those make you."
      />
      <Tabs ariaLabel="Acquisitions" items={TABS} active={tab} onChange={setTab} />
      {tab === "rates" ? (
        <SectionCard title="Bulk rates">
          <BulkRatesPanel />
        </SectionCard>
      ) : (
        <Performance />
      )}
    </div>
  );
}

function Performance() {
  const [range, setRange] = useState("30");
  const days = RANGES.find((r) => r.key === range)?.days ?? 30;
  const data = useAsync(() => acquisitionsRepository.load(days), [days]);
  const summary = useMemo(
    () => summarizeAcquisitions(data.data?.leads ?? [], data.data?.visits ?? NO_VISITS),
    [data.data],
  );
  const { totals } = summary;
  const visitsKnown = data.data?.visits != null;

  return (
    <>
      <Tabs ariaLabel="Time range" items={RANGES} active={range} onChange={setRange} />
      {data.error ? (
        <ErrorState message="Could not load acquisitions." onRetry={data.reload} />
      ) : data.loading ? (
        <TableSkeleton rows={6} cols={5} />
      ) : (
        <>
          {!visitsKnown && (
            <div className="gg-inline-note gg-inline-note--warning">
              <span>Visit counts start once the bulk buying database update has been run.</span>
            </div>
          )}
          <div className="gg-statgrid">
            <StatCard
              label="Sell page visits"
              value={visitsKnown ? totals.visits.toLocaleString("en-US") : "—"}
              caption="People, per day"
            />
            <StatCard
              label="Started a form"
              value={data.data?.formStarts == null ? "—" : String(data.data.formStarts)}
              caption={visitsKnown && data.data?.formStarts != null ? `${rate(data.data.formStarts, totals.visits)} of visits` : undefined}
            />
            <StatCard
              label="Leads"
              value={String(totals.leads)}
              caption={visitsKnown ? `${rate(totals.leads, totals.visits)} of visits` : undefined}
            />
            <StatCard label="Got an offer" value={String(totals.qualified)} caption={`${rate(totals.qualified, totals.leads)} of leads`} />
            <StatCard
              label="Bought"
              value={String(totals.bought)}
              caption={totals.bought ? `${formatCents(totals.spentCents)} spent` : "Mark a lead Completed when you buy it"}
            />
            <StatCard
              label="Expected profit"
              value={formatCents(totals.expectedProfitCents)}
              caption={`${formatCents(totals.realizedProfitCents)} so far`}
              accent="purple"
            />
          </div>

          <SectionCard title="By source">
            {summary.bySource.length === 0 ? (
              <EmptyState icon="trends" title="Nothing yet" message="Sellers who visit or send a form will show up here." />
            ) : (
              <DataTable columns={columns("Source")} rows={summary.bySource} rowKey={(r) => r.key} caption="Acquisitions by source" />
            )}
          </SectionCard>

          <SectionCard title="By page">
            <p className="gg-card-meta">
              Visits are people who opened that page. Leads are counted on the first page of the seller&rsquo;s visit.
            </p>
            {summary.byPage.length > 0 && (
              <DataTable
                columns={[
                  ...columns("Page").slice(0, 2),
                  {
                    key: "search",
                    header: "From search",
                    align: "right",
                    secondary: true,
                    render: (r) => (r as (typeof summary.byPage)[number]).fromSearch || "—",
                  },
                  ...columns("Page").slice(2),
                ]}
                rows={summary.byPage as AcquisitionRow[]}
                rowKey={(r) => r.key}
                caption="Acquisitions by page"
              />
            )}
          </SectionCard>
          <p className="gg-card-meta">
            Leads that arrived in this period, wherever they are now. Profit only counts leads marked Completed with the
            deal numbers filled in.
          </p>
        </>
      )}
    </>
  );
}
