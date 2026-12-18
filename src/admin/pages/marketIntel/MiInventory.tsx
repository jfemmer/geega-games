import { SectionCard } from "../../components/ui/Card";
import { Button } from "../../components/ui/Button";
import { DataTable, type Column } from "../../components/ui/DataTable";
import { EmptyState, ErrorState, TableSkeleton } from "../../components/ui/States";
import { formatCents } from "../../utils/format";
import { TCG_PRINTING, type MiOpportunity, type MiOwnedRow } from "../../utils/marketIntel";
import { useMiView, type InventoryData } from "./miApi";
import { ActionBadge, CardCell, Muted, Pnl, PredictionCard, SpikeBadge, StageBadge, TcgLink } from "./MiBits";
import { day, money } from "./miFormat";

function sourceLine(label: string, status: string | undefined) {
  if (!status) return null;
  const text = status === "off" ? "off (Settings)" : status;
  return (
    <li>
      <strong>{label}:</strong> {text}
    </li>
  );
}

export function MiInventory({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { data, error, reload } = useMiView<InventoryData>("inventory");
  if (error && !data) {
    return (
      <SectionCard title="Inventory opportunities">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Inventory opportunities">
        <TableSkeleton rows={6} cols={5} />
      </SectionCard>
    );
  }

  const owned: Column<MiOwnedRow>[] = [
    {
      key: "card",
      header: "Card",
      render: (o) => (
        <CardCell
          scryfallId={o.scryfallId}
          name={o.cardName}
          setCode={o.setCode}
          setName={o.setName}
          collectorNumber={o.collectorNumber}
          finish={o.finish}
          tcgplayerId={o.prediction?.tcgplayerId}
        >
          <button className="gg-mi-link" onClick={() => onNavigate(`/admin_dashboard/inventory?search=${encodeURIComponent(o.cardName)}`)}>
            {o.quantity} in stock
            {o.listedMinCents != null &&
              ` · you charge ${money(o.listedMinCents)}${o.listedMaxCents != null && o.listedMaxCents !== o.listedMinCents ? `–${money(o.listedMaxCents)}` : ""}`}
          </button>
          {o.advice && (
            <span className="gg-mi-phone-only gg-mi-badges" title={o.advice.reason}>
              <ActionBadge action={o.advice.action} />
            </span>
          )}
          {o.spike && (
            <span className="gg-mi-badges">
              <SpikeBadge spike={o.spike} />
            </span>
          )}
        </CardCell>
      ),
    },
    {
      key: "cost",
      header: "Cost",
      align: "right",
      secondary: true,
      render: (o) =>
        o.avgCostCents == null ? (
          <Muted>not recorded</Muted>
        ) : (
          <span className="gg-mi-stack gg-mi-right">
            <span>{money(o.avgCostCents)} each</span>
            {o.costKnownQty < o.quantity && <Muted>for {o.costKnownQty} of {o.quantity}</Muted>}
          </span>
        ),
    },
    {
      key: "value",
      header: "Market now → predicted",
      align: "right",
      render: (o) => (
        <span className="gg-mi-stack gg-mi-right">
          <span className="gg-mi-nowrap">
            {money(o.currentCents)} → <strong>{money(o.predictedCents)}</strong>
          </span>
          {(o.potentialIncreaseCents ?? 0) > 0 ? (
            <span className="gg-mi-nowrap">
              <strong className="gg-mi-pos">+{formatCents(o.potentialIncreaseCents ?? 0)}</strong> <Muted>across {o.quantity}</Muted>
            </span>
          ) : (
            <span className="gg-mi-hide-sm">
              <Muted>Already at or past it</Muted>
            </span>
          )}
          {o.listedMaxCents != null && o.currentCents != null && o.listedMaxCents < o.currentCents && (
            <span className="gg-mi-hide-sm">
              <Muted>You charge below market</Muted>
            </span>
          )}
        </span>
      ),
    },
    {
      key: "action",
      header: "Suggestion",
      secondary: true,
      render: (o) =>
        o.advice ? (
          <span className="gg-mi-stack">
            <ActionBadge action={o.advice.action} />
            <Muted>{o.advice.reason}</Muted>
          </span>
        ) : null,
    },
  ];

  const opps: Column<MiOpportunity>[] = [
    {
      key: "card",
      header: "Card",
      render: (o) => (
        <PredictionCard p={o.prediction}>
          <span className="gg-mi-badges">
            <StageBadge stage={o.prediction.stage} />
            {o.ownedQty > 0 && <Muted>{o.ownedQty} in stock</Muted>}
          </span>
        </PredictionCard>
      ),
    },
    {
      key: "prices",
      header: "Where to buy",
      render: (o) => (
        <span className="gg-mi-stack">
          <span className="gg-mi-nowrap">
            {o.prediction.tcgplayerId ? <TcgLink id={o.prediction.tcgplayerId} finish={o.prediction.finish} /> : "TCGplayer"}{" "}
            {o.prediction.finish === "nonfoil" ? "" : `${TCG_PRINTING[o.prediction.finish]} `}market{" "}
            {money(o.sourcing?.tcgMarketCents ?? o.prediction.lastCents ?? o.prediction.entryCents)}
          </span>
          <Muted>
            Low {o.sourcing?.tcgLowCents != null ? money(o.sourcing.tcgLowCents) : data.settings.useTcgcsv ? "not found" : "off in Settings"}
          </Muted>
          {o.sourcing?.ck ? (
            <span>
              <a href={o.sourcing.ck.url} target="_blank" rel="noopener noreferrer">
                Card Kingdom
              </a>{" "}
              NM {money(o.sourcing.ck.nmCents)} · {o.sourcing.ck.nmQty} in stock
              {o.sourcing.ck.cheapest && o.sourcing.ck.cheapest.condition !== "NM" && (
                <Muted>
                  {" "}
                  ({o.sourcing.ck.cheapest.condition} {money(o.sourcing.ck.cheapest.cents)} · {o.sourcing.ck.cheapest.qty})
                </Muted>
              )}
            </span>
          ) : (
            <Muted>Card Kingdom {data.settings.useCardKingdom ? "not listed" : "off"}</Muted>
          )}
        </span>
      ),
    },
    {
      key: "math",
      header: "Buying math",
      align: "right",
      render: (o) => (
        <span className="gg-mi-stack gg-mi-right">
          <span className="gg-mi-nowrap">
            {o.lowestBuyCents != null ? money(o.lowestBuyCents) : "—"} → <strong>{money(o.prediction.targetCents)}</strong>
          </span>
          <Muted>pay up to {money(o.maxBuyCents)}</Muted>
          <span className="gg-mi-nowrap">
            <Pnl cents={o.estProfitCents} />
            <span className="gg-mi-hide-sm">
              {" "}
              <Muted>/ copy {o.profitBasis === "verified" ? "at lowest found" : "at market"}</Muted>
            </span>
          </span>
        </span>
      ),
    },
  ];

  const total = data.owned.reduce((n, o) => n + (o.potentialIncreaseCents ?? 0), 0);
  return (
    <>
      <SectionCard title="Your cards predicted to rise">
        {data.owned.length === 0 ? (
          <EmptyState icon="inventory" title="None right now" message="When the model predicts a rise for a card you have in stock, it shows here with what to consider doing." />
        ) : (
          <>
            <p className="gg-mi-lead">
              {total > 0 ? (
                <>
                  {data.owned.length} card{data.owned.length === 1 ? "" : "s"} you stock could add up to <strong>+{formatCents(total)}</strong> in market value if
                  the predictions are right.
                </>
              ) : (
                <>
                  {data.owned.length} card{data.owned.length === 1 ? "" : "s"} you stock {data.owned.length === 1 ? "is" : "are"} already at or above the predicted
                  price.
                </>
              )}
            </p>
            <DataTable columns={owned} rows={data.owned} rowKey={(o) => o.key} caption="Cards you own that are predicted to rise" />
          </>
        )}
        <p className="gg-muted gg-mi-foot">
          Suggestions only: nothing here changes your prices or listings. &ldquo;Consider buying more&rdquo; needs a strong early signal and a verified copy
          under the most worth paying.
        </p>
      </SectionCard>

      <SectionCard title="Where to buy predicted cards">
        {data.opportunities.length === 0 ? (
          <EmptyState icon="dollar" title="No open predictions" message="Buying opportunities appear for each open prediction." />
        ) : (
          <DataTable columns={opps} rows={data.opportunities} rowKey={(o) => String(o.prediction.id)} caption="Purchasing opportunities for predicted cards" />
        )}
        <ul className="gg-mi-sources">
          {sourceLine("Card Kingdom", data.sources?.cardkingdom)}
          {sourceLine("TCGplayer Low (TCGCSV)", data.sources?.tcgcsv)}
          {data.sources?.checkedAt && <li className="gg-muted">Checked {new Date(data.sources.checkedAt).toLocaleString("en-US")}</li>}
        </ul>
        <p className="gg-muted gg-mi-foot">
          Profit assumes selling one copy at the predicted price on TCGplayer: {data.settings.sellFeePct}% + {money(data.settings.sellFeeFixedCents)} fees,{" "}
          {money(data.settings.shipOutCents)} to ship it, {money(data.settings.buyShipCents)} to have it shipped to you. TCGplayer Low and Card Kingdom prices
          are as of the last run{data.priceDate ? ` (${day(data.priceDate)})` : ""}; check the listing before buying. Only Card Kingdom reports how many
          copies it has.
        </p>
        <div className="gg-mi-more">
          <Button variant="ghost" size="sm" icon="settings" onClick={() => onNavigate("/admin_dashboard/market-intel/settings")}>
            Costs and sources
          </Button>
        </div>
      </SectionCard>
    </>
  );
}
