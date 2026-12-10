import { SectionCard } from "../../components/ui/Card";
import { DataTable, type Column } from "../../components/ui/DataTable";
import { EmptyState, ErrorState, TableSkeleton } from "../../components/ui/States";
import { formatChangePct, scryfallImageUrl, type MiCardTrend, type MiSetTrend, type MiWatchItem } from "../../utils/marketIntel";
import { useMiView, type TrendsData } from "./miApi";
import { CardCell, Change, Muted, StageBadge } from "./MiBits";
import { day, money } from "./miFormat";

const REASONS: Record<MiWatchItem["reason"], string> = {
  below_threshold: "Signal not strong enough yet",
  cooldown: "Predicted in the last 14 days",
  daily_cap: "Past today's prediction limit",
  diversity: "Two printings already picked",
  already_spiking: "Already spiking (your model skips these)",
};

export function MiTrends() {
  const { data, error, reload } = useMiView<TrendsData>("trends");
  if (error && !data) {
    return (
      <SectionCard title="Emerging trends">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Emerging trends">
        <TableSkeleton rows={6} cols={4} />
      </SectionCard>
    );
  }
  if (!data.priceDate) {
    return (
      <SectionCard title="Emerging trends">
        <EmptyState icon="trends" title="No trends yet" message="Trends appear after the first daily run." />
      </SectionCard>
    );
  }

  const cardCols: Column<MiCardTrend>[] = [
    {
      key: "card",
      header: "Card",
      render: (c) => (
        <div className="gg-cardcell gg-mi-card">
          <img className="gg-cardcell__img gg-mi-card__img" src={scryfallImageUrl(c.scryfallId)} alt="" width={34} height={47} loading="lazy" />
          <div className="gg-cardcell__text">
            <a className="gg-cardcell__name" href={`https://scryfall.com/search?q=${encodeURIComponent(`!"${c.name}"`)}&unique=prints`} target="_blank" rel="noopener noreferrer">
              {c.name}
            </a>
            <Muted>Up to {money(c.maxCents)}</Muted>
          </div>
        </div>
      ),
    },
    { key: "n", header: "Printings up 10%+", align: "right", render: (c) => c.printingsRising },
    { key: "median", header: "Typical 7-day rise", align: "right", render: (c) => <Change pct={c.medianRisePct} /> },
  ];

  const setCols: Column<MiSetTrend>[] = [
    {
      key: "set",
      header: "Set",
      render: (s) => (
        <span className="gg-mi-stack">
          <strong>{s.setName ?? s.setCode}</strong>
          <Muted>{s.topCards.join(" · ")}</Muted>
        </span>
      ),
    },
    { key: "risers", header: "Cards up 10%+", align: "right", render: (s) => `${s.risers} of ${s.priced}` },
    { key: "median", header: "Typical rise", align: "right", render: (s) => <Change pct={s.medianRisePct} /> },
  ];

  const watchCols: Column<MiWatchItem>[] = [
    {
      key: "card",
      header: "Card",
      render: (w) => <CardCell scryfallId={w.scryfallId} name={w.name} setCode={w.setCode} setName={w.setName} collectorNumber={w.collectorNumber} finish={w.finish} />,
    },
    {
      key: "signal",
      header: "Signal",
      render: (w) => (
        <span className="gg-mi-stack">
          <StageBadge stage={w.stage} />
          <Muted>
            Score {w.score.toFixed(0)} · {REASONS[w.reason]}
          </Muted>
        </span>
      ),
    },
    {
      key: "moves",
      header: "1 / 3 / 7 days",
      align: "right",
      secondary: true,
      render: (w) => (
        <Muted>
          {formatChangePct(w.c1, 0)} / {formatChangePct(w.c3, 0)} / {formatChangePct(w.c7, 0)}
        </Muted>
      ),
    },
    { key: "price", header: "Price", align: "right", render: (w) => money(w.cents) },
  ];

  return (
    <>
      <p className="gg-muted gg-mi-asof">
        From {day(data.priceDate)}&rsquo;s prices, compared with up to {data.historyDays} days of history.
      </p>
      <SectionCard title="Cards rising across several printings">
        <DataTable columns={cardCols} rows={data.trends.cards} rowKey={(c) => c.oracleId} caption="Cards rising across printings" emptyContent="No card is rising across several printings today." />
        <p className="gg-muted gg-mi-foot">Several printings of a card rising together usually means real demand, not one seller&rsquo;s listing.</p>
      </SectionCard>
      <SectionCard title="Sets with several cards rising">
        <DataTable columns={setCols} rows={data.trends.sets} rowKey={(s) => s.setCode} caption="Sets with several risers" emptyContent="No set has three or more cards up 10% this week." />
      </SectionCard>
      <SectionCard title="Watchlist: early signals">
        <DataTable columns={watchCols} rows={data.trends.watchlist} rowKey={(w) => `${w.scryfallId}|${w.finish}`} caption="Watchlist" emptyContent="Nothing on the watchlist today." />
        <p className="gg-muted gg-mi-foot">Cards with a real but weaker signal, or held back by a limit. They aren&rsquo;t predictions and aren&rsquo;t scored for accuracy.</p>
      </SectionCard>
    </>
  );
}
