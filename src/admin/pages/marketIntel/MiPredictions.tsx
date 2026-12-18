import { useMemo, useState } from "react";
import { SectionCard } from "../../components/ui/Card";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { DataTable, type Column } from "../../components/ui/DataTable";
import { Pagination } from "../../components/ui/Nav";
import { SearchInput, SelectField } from "../../components/ui/Field";
import { EmptyState, ErrorState, TableSkeleton } from "../../components/ui/States";
import { daysBetween } from "../../utils/marketIntel";
import { useMiView, type PredictionRow, type PredictionsData } from "./miApi";
import { Change, Muted, PredictionCard, StageBadge } from "./MiBits";
import { day, money } from "./miFormat";
import { MiPredictionDetail } from "./MiPredictionDetail";

const PAGE = 25;
type Sort = "score" | "gain" | "newest" | "price" | "potential";
const SORTS: { value: Sort; label: string }[] = [
  { value: "score", label: "Strongest signal" },
  { value: "gain", label: "Rise since predicted" },
  { value: "newest", label: "Newest" },
  { value: "price", label: "Price: high to low" },
  { value: "potential", label: "Value gain on your stock" },
];

/** TCGplayer's market price 1.5× its cheapest listing or more: the market price may rest on a sale or two. */
const farAboveLow = (r: PredictionRow) => r.tcgLowCents != null && r.tcgLowCents > 0 && (r.lastCents ?? r.entryCents) >= r.tcgLowCents * 1.5;
const sinceEntry = (r: PredictionRow) => (r.lastCents != null ? ((r.lastCents - r.entryCents) / r.entryCents) * 100 : null);

export function MiPredictions({ onNavigate }: { onNavigate: (path: string) => void }) {
  const { data, error, reload } = useMiView<PredictionsData>("predictions");
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState<"all" | "pre_spike" | "in_spike">("all");
  const [stock, setStock] = useState<"all" | "owned" | "not_owned">("all");
  const [sort, setSort] = useState<Sort>("score");
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<number | null>(null);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (data?.rows ?? []).filter(
      (r) =>
        (q === "" || r.cardName.toLowerCase().includes(q) || r.setCode.toLowerCase() === q || (r.setName ?? "").toLowerCase().includes(q)) &&
        (stage === "all" || r.stage === stage) &&
        (stock === "all" || (stock === "owned" ? r.ownedQty > 0 : r.ownedQty === 0)),
    );
    const by: Record<Sort, (a: PredictionRow, b: PredictionRow) => number> = {
      score: (a, b) => (b.score ?? 0) - (a.score ?? 0),
      gain: (a, b) => (sinceEntry(b) ?? -999) - (sinceEntry(a) ?? -999),
      newest: (a, b) => b.priceDate.localeCompare(a.priceDate) || (b.score ?? 0) - (a.score ?? 0),
      price: (a, b) => (b.lastCents ?? b.entryCents) - (a.lastCents ?? a.entryCents),
      potential: (a, b) => b.ownedQty * (b.targetCents - (b.lastCents ?? b.entryCents)) - a.ownedQty * (a.targetCents - (a.lastCents ?? a.entryCents)),
    };
    return [...list].sort((a, b) => by[sort](a, b) || a.id - b.id);
  }, [data, search, stage, stock, sort]);

  if (error && !data) {
    return (
      <SectionCard title="Predicted price increases">
        <ErrorState message={error} onRetry={() => void reload()} />
      </SectionCard>
    );
  }
  if (!data) {
    return (
      <SectionCard title="Predicted price increases">
        <TableSkeleton rows={8} cols={5} />
      </SectionCard>
    );
  }

  const today = data.priceDate;
  const columns: Column<PredictionRow>[] = [
    {
      key: "card",
      header: "Card",
      render: (r) => (
        <PredictionCard p={r}>
          <span className="gg-mi-phone-only gg-mi-badges">
            <StageBadge stage={r.stage} />
            <Muted>Score {r.score?.toFixed(0) ?? "—"}</Muted>
          </span>
          {r.ownedQty > 0 && (
            <button className="gg-mi-link" onClick={() => onNavigate(`/admin_dashboard/inventory?search=${encodeURIComponent(r.cardName)}`)}>
              {r.ownedQty} in stock
            </button>
          )}
        </PredictionCard>
      ),
    },
    {
      key: "signal",
      header: "Signal",
      secondary: true,
      render: (r) => (
        <span className="gg-mi-stack">
          <StageBadge stage={r.stage} />
          <Muted>
            Score {r.score?.toFixed(0) ?? "—"} · {day(r.priceDate)}
          </Muted>
        </span>
      ),
    },
    {
      key: "prediction",
      header: "Predicted / now",
      align: "right",
      render: (r) => (
        <span className="gg-mi-stack gg-mi-right">
          <span className="gg-mi-nowrap">
            {money(r.entryCents)} → <strong>{money(r.targetCents)}</strong>
          </span>
          <span className="gg-mi-nowrap">
            Now {money(r.lastCents ?? r.entryCents)} <Change pct={sinceEntry(r)} />
          </span>
          {r.tcgLowCents != null && (
            <span className="gg-mi-nowrap">
              <Muted>TCGplayer low {money(r.tcgLowCents)}</Muted>
              {farAboveLow(r) && (
                <span className="gg-mi-spike" title="TCGplayer's market price is well above its cheapest listing: check recent sales before relying on it.">
                  {" "}
                  <Badge tone="warning">Well above low</Badge>
                </span>
              )}
            </span>
          )}
          <Muted>
            {today ? `${Math.max(0, r.windowDays - daysBetween(r.priceDate, today))} days left` : `within ${r.windowDays} days`}
          </Muted>
        </span>
      ),
    },
    {
      key: "buy",
      header: "Worth paying",
      align: "right",
      secondary: true,
      render: (r) => (
        <span className="gg-mi-stack gg-mi-right">
          <span>up to {money(r.maxBuyCents)}</span>
          <Muted>{r.lowestBuyCents != null ? `lowest found ${money(r.lowestBuyCents)}` : "no verified price"}</Muted>
        </span>
      ),
    },
    {
      key: "more",
      header: "",
      align: "right",
      render: (r) => (
        <Button size="sm" variant="ghost" icon="eye" onClick={() => setDetail(r.id)} aria-label={`Details for ${r.cardName}`}>
          <span className="gg-mi-hide-sm">Details</span>
        </Button>
      ),
    },
  ];

  const pageRows = rows.slice((page - 1) * PAGE, page * PAGE);
  return (
    <SectionCard title={today ? `Open predictions (prices from ${day(today)})` : "Open predictions"}>
      {data.rows.length === 0 ? (
        <EmptyState
          icon="target"
          title="No open predictions"
          message="Each prediction stays open for 30 days. Predictions appear after the first daily run that has a week of prices."
        />
      ) : (
        <>
          <div className="gg-filters">
            <SearchInput label="Search cards" placeholder="Search by card or set" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
            <SelectField label="Stage" value={stage} onChange={(e) => { setStage(e.target.value as typeof stage); setPage(1); }}>
              <option value="all">All stages</option>
              <option value="pre_spike">Before a spike</option>
              <option value="in_spike">During a spike</option>
            </SelectField>
            <SelectField label="Show" value={stock} onChange={(e) => { setStock(e.target.value as typeof stock); setPage(1); }}>
              <option value="all">All cards</option>
              <option value="owned">Cards I stock</option>
              <option value="not_owned">Cards I don&rsquo;t stock</option>
            </SelectField>
            <SelectField label="Sort" value={sort} onChange={(e) => { setSort(e.target.value as Sort); setPage(1); }}>
              {SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </SelectField>
          </div>
          <DataTable columns={columns} rows={pageRows} rowKey={(r) => String(r.id)} caption="Open model predictions" emptyContent="No predictions match these filters." />
          {rows.length > PAGE && <Pagination page={page} pageSize={PAGE} total={rows.length} onPage={setPage} />}
          <p className="gg-muted gg-mi-foot">
            Predicted = at least {data.settings.targetRisePct}% above the price on the day it was predicted, within 30 days. &ldquo;Worth
            paying&rdquo; is the most to pay for a copy so that selling at the predicted price still clears your {data.settings.minMarginPct}% margin
            after fees and shipping.
          </p>
        </>
      )}
      <MiPredictionDetail id={detail} onClose={() => setDetail(null)} />
    </SectionCard>
  );
}
