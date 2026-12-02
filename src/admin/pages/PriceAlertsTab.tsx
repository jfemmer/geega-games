import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { SectionCard } from "../components/ui/Card";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Icon } from "../components/ui/Icon";
import { Pagination, Tabs } from "../components/ui/Nav";
import { DataTable, type Column } from "../components/ui/DataTable";
import { SearchInput, SelectField, TextField } from "../components/ui/Field";
import { EmptyState, ErrorState, TableSkeleton } from "../components/ui/States";
import { useToast } from "../hooks/useToast";
import { adminFetch } from "../repositories/apiClient";
import { formatCents, timeAgo } from "../utils/format";
import { FINISH_LABELS } from "../utils/labels";
import type { CardFinish } from "../types";
import {
  PRICE_ALERT_SORTS,
  STOCK_FILTERS,
  isPriceAlertSort,
  isStockFilter,
  loadPriceAlertSort,
  loadStockFilter,
  matchesSearch,
  matchesStockFilter,
  savePriceAlertSort,
  saveStockFilter,
  sortPriceAlerts,
  type PriceAlertSort,
  type StockFilter,
} from "./priceAlertView";
import {
  MARKET_ALERTS_PER_CHECK,
  PRICE_ALERT_SCOPES,
  PRICE_WATCH_LOOKBACKS,
  RISE_PCT_MAX,
  RISE_PCT_MIN,
  describeRule,
  formatPriceDate,
  formatRisePct,
  isBelowMarket,
  scryfallCardUrl,
  validatePriceWatchSettings,
  type PriceAlert,
  type PriceAlertScope,
  type PriceWatchRun,
  type PriceWatchSettings,
} from "../utils/priceWatch";

// Market Insights → Price Alerts. Once a day the server reads Scryfall's
// market prices (api/_lib/priceWatch.ts) and saves the cards that rose past
// the levels set here: cards in our inventory, and Magic cards in general.
// Staff get one push per list (Notification settings → Price alerts) and an
// item in the bell; both open this tab.

type PriceAlertsResponse = {
  settings: PriceWatchSettings;
  settingsUpdatedAt: string;
  latestRun: PriceWatchRun | null;
  runs: PriceWatchRun[];
  selectedRunId: string | null;
  alerts: PriceAlert[];
};

type CheckResponse = PriceAlertsResponse & {
  outcome: { status: "completed" | "skipped"; reason: string | null; message: string };
};

const ENDPOINT = "/api/admin/price-alerts";
const PAGE_SIZE = 25;

function isScope(value: unknown): value is PriceAlertScope {
  return value === "inventory" || value === "market";
}

function finishLabel(finish: string): string {
  return FINISH_LABELS[finish as CardFinish] ?? finish;
}

function getAlerts(runId: string | null): Promise<PriceAlertsResponse> {
  return adminFetch<PriceAlertsResponse>(runId ? `${ENDPOINT}?run=${encodeURIComponent(runId)}` : ENDPOINT, {
    method: "GET",
  });
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export function PriceAlertsTab({
  scope: requestedScope,
  onNavigate,
}: {
  /** From ?scope= (the bell and push notifications link straight to a list). */
  scope?: string | null;
  onNavigate?: (path: string) => void;
}) {
  const toast = useToast();
  const [data, setData] = useState<PriceAlertsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [scope, setScope] = useState<PriceAlertScope>(isScope(requestedScope) ? requestedScope : "inventory");
  const [search, setSearch] = useState("");
  // Both remembered on this device.
  const [sort, setSort] = useState<PriceAlertSort>(loadPriceAlertSort);
  const [stockFilter, setStockFilter] = useState<StockFilter>(loadStockFilter);
  const [page, setPage] = useState(1);
  const [checking, setChecking] = useState(false);

  // A notification tapped while this tab is already open changes ?scope=.
  const [seenScope, setSeenScope] = useState(requestedScope);
  if (requestedScope !== seenScope) {
    setSeenScope(requestedScope);
    if (isScope(requestedScope)) {
      setScope(requestedScope);
      setPage(1);
    }
  }

  // The newest check, on open.
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const next = await getAlerts(null);
        if (!live) return;
        setData(next);
        setRunId(next.selectedRunId);
      } catch (err) {
        if (live) setLoadError(err instanceof Error ? err.message : "Could not load price alerts.");
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  /** Another check picked from the list (or a retry). */
  async function load(wantedRun: string | null) {
    setLoading(true);
    setLoadError(null);
    setPage(1);
    try {
      const next = await getAlerts(wantedRun);
      setData(next);
      setRunId(next.selectedRunId);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load price alerts.");
    } finally {
      setLoading(false);
    }
  }

  async function checkNow() {
    setChecking(true);
    try {
      const next = await adminFetch<CheckResponse>(ENDPOINT, { method: "POST", body: { action: "run" } });
      setData(next);
      setRunId(next.selectedRunId);
      setPage(1);
      if (next.outcome.status === "completed") toast.success(next.outcome.message);
      else toast.info(next.outcome.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The price check failed.");
      void load(runId);
    } finally {
      setChecking(false);
    }
  }

  const selectedRun = data?.runs.find((r) => r.id === runId) ?? null;
  const alerts = useMemo(() => data?.alerts ?? [], [data]);
  const counts = useMemo(
    () => ({
      inventory: alerts.filter((a) => a.scope === "inventory").length,
      market: alerts.filter((a) => a.scope === "market").length,
    }),
    [alerts],
  );

  // The stock filter is for the All Magic cards list (every inventory alert is in stock).
  const filteringStock = scope === "market" && stockFilter !== "all";
  const { rows, beforeStockFilter } = useMemo(() => {
    const matching = alerts.filter((a) => a.scope === scope && matchesSearch(a, search));
    const shown = filteringStock ? matching.filter((a) => matchesStockFilter(a, stockFilter)) : matching;
    return { rows: sortPriceAlerts(shown, sort), beforeStockFilter: matching.length };
  }, [alerts, scope, search, sort, stockFilter, filteringStock]);

  const pageRows = rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const columns: Column<PriceAlert>[] = [
    {
      key: "card",
      header: "Card",
      render: (a) => (
        <div className="gg-cardcell">
          {a.imageUrl ? (
            <img className="gg-cardcell__img gg-price-alert__img" src={a.imageUrl} alt="" width={34} height={47} loading="lazy" />
          ) : (
            <span className="gg-cardcell__img gg-price-alert__img" aria-hidden="true" />
          )}
          <div className="gg-cardcell__text">
            <a
              className="gg-cardcell__name gg-price-alert__name"
              href={scryfallCardUrl(a.setCode, a.collectorNumber)}
              target="_blank"
              rel="noopener noreferrer"
              title="Open on Scryfall"
            >
              {a.cardName}
            </a>
            <span className="gg-cardcell__set">
              {a.setName ?? a.setCode} · #{a.collectorNumber}
              {a.finish !== "nonfoil" && <Badge tone="gold">{finishLabel(a.finish)}</Badge>}
            </span>
            {a.inStockQuantity > 0 && (
              <span className="gg-price-alert__stock">
                {a.inStockQuantity} in stock
                {a.listedMinCents != null &&
                  ` · you charge ${formatCents(a.listedMinCents)}${
                    a.listedMaxCents != null && a.listedMaxCents !== a.listedMinCents ? `–${formatCents(a.listedMaxCents)}` : ""
                  }`}
                {isBelowMarket(a) && <Badge tone="warning">Below market</Badge>}
              </span>
            )}
          </div>
        </div>
      ),
    },
    {
      key: "price",
      header: "Market price",
      align: "right",
      render: (a) => (
        <span className="gg-price-alert__change">
          <span className="gg-price-alert__prices">
            <span className="gg-muted" title={`On ${formatPriceDate(a.baselineDate)}`}>
              {formatCents(a.baselineCents)}
            </span>
            <Icon name="chevronRight" size={12} />
            <strong title={`On ${formatPriceDate(a.priceDate)}`}>{formatCents(a.currentCents)}</strong>
          </span>
          <span className="gg-price-alert__rise">
            <Badge tone="success">{formatRisePct(a.changePct)}</Badge>
            <span className="gg-muted">+{formatCents(a.currentCents - a.baselineCents)}</span>
          </span>
        </span>
      ),
    },
    {
      key: "open",
      header: <span className="gg-visually-hidden">Actions</span>,
      align: "right",
      secondary: true,
      render: (a) =>
        a.inStockQuantity > 0 && onNavigate ? (
          <Button
            size="sm"
            variant="ghost"
            icon="inventory"
            onClick={() => onNavigate(`/admin_dashboard/inventory?search=${encodeURIComponent(a.cardName)}`)}
          >
            Inventory
          </Button>
        ) : null,
    },
  ];

  if (loading && !data) {
    return (
      <SectionCard title="Price alerts">
        <TableSkeleton rows={6} cols={3} />
      </SectionCard>
    );
  }
  if (loadError && !data) {
    return (
      <SectionCard title="Price alerts">
        <ErrorState message={loadError} onRetry={() => void load(runId)} />
      </SectionCard>
    );
  }
  if (!data) return null;

  const truncated =
    scope === "market" && selectedRun != null && selectedRun.marketAlertsFound > selectedRun.marketAlerts;
  const scopeEnabled = scope === "inventory" ? data.settings.inventoryEnabled : data.settings.marketEnabled;

  function emptyMessage(): string {
    if (selectedRun && !selectedRun.baselineDate) return "This was the first check, so there was nothing to compare yet.";
    if (search.trim() && beforeStockFilter === 0) return "No cards match your search.";
    if (filteringStock && beforeStockFilter > 0) {
      return stockFilter === "hide"
        ? "Every rise here is a card you stock. Change Show to All cards to see them."
        : "None of these rises are cards you stock.";
    }
    return scope === "inventory"
      ? "None of your cards rose past your alert level in this check."
      : "No Magic cards rose past your alert level in this check.";
  }

  return (
    <div className="gg-price-alerts">
      <SectionCard
        title="Daily price check"
        action={
          <Button variant="primary" size="sm" icon="trends" loading={checking} disabled={checking} onClick={() => void checkNow()}>
            {checking ? "Checking…" : "Check now"}
          </Button>
        }
      >
        <RunStatus run={data.latestRun} checking={checking} />
      </SectionCard>

      <SectionCard
        title="Price rises"
        action={<Tabs items={PRICE_ALERT_SCOPES.map((s) => ({ key: s.value, label: s.label, count: counts[s.value] }))} active={scope} onChange={(k) => { if (isScope(k)) { setScope(k); setPage(1); } }} ariaLabel="Which cards" />}
      >
        {data.runs.length === 0 ? (
          <EmptyState
            icon="trends"
            title="No price checks yet"
            message="The first check saves today's prices; alerts start with the check after that."
          />
        ) : (
          <>
            <div className="gg-filters">
              <SearchInput
                label="Search cards"
                placeholder="Search by card or set"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
              />
              <div className="gg-filters__selects">
                <SelectField
                  label="Check"
                  value={runId ?? ""}
                  onChange={(e) => {
                    setRunId(e.target.value);
                    void load(e.target.value);
                  }}
                >
                  {data.runs.map((r) => (
                    <option key={r.id} value={r.id}>
                      {formatPriceDate(r.priceDate)}
                      {r.baselineDate ? ` vs ${formatPriceDate(r.baselineDate)}` : " (first check)"}
                    </option>
                  ))}
                </SelectField>
                {scope === "market" && (
                  <SelectField
                    label="Show"
                    value={stockFilter}
                    onChange={(e) => {
                      if (!isStockFilter(e.target.value)) return;
                      setStockFilter(e.target.value);
                      saveStockFilter(e.target.value);
                      setPage(1);
                    }}
                  >
                    {STOCK_FILTERS.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.label}
                      </option>
                    ))}
                  </SelectField>
                )}
                <SelectField
                  label="Sort"
                  value={sort}
                  onChange={(e) => {
                    if (!isPriceAlertSort(e.target.value)) return;
                    setSort(e.target.value);
                    savePriceAlertSort(e.target.value);
                    setPage(1);
                  }}
                >
                  {PRICE_ALERT_SORTS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </SelectField>
              </div>
            </div>

            <p className="gg-muted gg-price-alerts__rule">
              {scopeEnabled ? describeRule(data.settings, scope) : "This alert is turned off in the settings below."}
              {selectedRun?.baselineDate &&
                ` · Prices on ${formatPriceDate(selectedRun.priceDate)} compared with ${formatPriceDate(selectedRun.baselineDate)}.`}
            </p>
            {truncated && selectedRun && (
              <p className="gg-price-alerts__note" role="note">
                Showing the {MARKET_ALERTS_PER_CHECK.toLocaleString("en-US")} biggest of{" "}
                {selectedRun.marketAlertsFound.toLocaleString("en-US")} rises. Raise the percent or minimum price below to
                narrow the list.
              </p>
            )}
            {filteringStock && !loading && (
              <p className="gg-muted gg-price-alerts__rule" aria-live="polite">
                Showing {rows.length.toLocaleString("en-US")} of {beforeStockFilter.toLocaleString("en-US")}
                {stockFilter === "hide" ? " — cards you stock are hidden." : " — only cards you stock."}
              </p>
            )}

            {loading ? (
              <TableSkeleton rows={6} cols={3} />
            ) : (
              <div className="gg-price-alerts__table">
                <DataTable
                  columns={columns}
                  rows={pageRows}
                  rowKey={(a) => a.id}
                  caption={scope === "inventory" ? "Inventory price rises" : "Magic card price rises"}
                  emptyContent={emptyMessage()}
                />
                {rows.length > PAGE_SIZE && (
                  <Pagination page={page} pageSize={PAGE_SIZE} total={rows.length} onPage={setPage} />
                )}
              </div>
            )}
          </>
        )}
      </SectionCard>

      <SettingsCard
        // Remount with the stored values whenever they're saved.
        key={data.settingsUpdatedAt}
        settings={data.settings}
        updatedAt={data.settingsUpdatedAt}
        onSaved={(next) => {
          setData(next);
          setRunId(next.selectedRunId);
        }}
      />
    </div>
  );
}

function RunStatus({ run, checking }: { run: PriceWatchRun | null; checking: boolean }) {
  if (checking) {
    return <p className="gg-muted">Reading today&rsquo;s prices from Scryfall. This takes up to a minute.</p>;
  }
  if (!run) {
    return (
      <p className="gg-muted">
        No checks yet. Prices are checked automatically every morning (about 8&ndash;9 AM Central), or tap Check now to save
        today&rsquo;s prices. Alerts start with the check after the first one.
      </p>
    );
  }
  const when = run.finishedAt ?? run.startedAt;
  if (run.status === "running") {
    return (
      <div className="gg-price-alerts__status">
        <Badge tone="info" dot>Checking</Badge>
        <span className="gg-price-alerts__status-text">Started {timeAgo(run.startedAt)}.</span>
      </div>
    );
  }
  if (run.status === "failed") {
    return (
      <div className="gg-price-alerts__status">
        <Badge tone="danger" dot>Last check failed</Badge>
        <span className="gg-price-alerts__status-text">
          {formatPriceDate(run.priceDate)} · {timeAgo(when)}. {run.error ?? "Unknown error."} It tries again tomorrow, or tap
          Check now.
        </span>
      </div>
    );
  }
  return (
    <div className="gg-price-alerts__status">
      <Badge tone="success" dot>Up to date</Badge>
      <span className="gg-price-alerts__status-text">
        Prices from {formatPriceDate(run.priceDate)}
        {run.baselineDate
          ? `, compared with ${formatPriceDate(run.baselineDate)}: ${plural(run.inventoryAlerts, "of your cards", "of your cards")} and ${plural(
              Math.max(run.marketAlerts, run.marketAlertsFound),
              "Magic card",
            )} rose.`
          : ". First check — today's prices are saved, and alerts start with the next check."}{" "}
        <span className="gg-muted">
          {plural(run.printingsChecked, "printing")} checked {timeAgo(when)}.
        </span>
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

type FormState = {
  inventoryEnabled: boolean;
  inventoryRisePct: string;
  inventoryMinPrice: string;
  marketEnabled: boolean;
  marketRisePct: string;
  marketMinPrice: string;
  lookbackDays: string;
};

function toForm(s: PriceWatchSettings): FormState {
  return {
    inventoryEnabled: s.inventoryEnabled,
    inventoryRisePct: String(s.inventoryRisePct),
    inventoryMinPrice: (s.inventoryMinPriceCents / 100).toFixed(2),
    marketEnabled: s.marketEnabled,
    marketRisePct: String(s.marketRisePct),
    marketMinPrice: (s.marketMinPriceCents / 100).toFixed(2),
    lookbackDays: String(s.lookbackDays),
  };
}

function dollarsToCents(value: string): number {
  const trimmed = value.trim().replace(/^\$/, "");
  if (!/^\d+(\.\d{0,2})?$/.test(trimmed)) return Number.NaN;
  return Math.round(Number.parseFloat(trimmed) * 100);
}

function fromForm(f: FormState): unknown {
  return {
    inventoryEnabled: f.inventoryEnabled,
    inventoryRisePct: f.inventoryRisePct.trim() === "" ? Number.NaN : Number(f.inventoryRisePct),
    inventoryMinPriceCents: dollarsToCents(f.inventoryMinPrice),
    marketEnabled: f.marketEnabled,
    marketRisePct: f.marketRisePct.trim() === "" ? Number.NaN : Number(f.marketRisePct),
    marketMinPriceCents: dollarsToCents(f.marketMinPrice),
    lookbackDays: Number(f.lookbackDays),
  };
}

function SettingsCard({
  settings,
  updatedAt,
  onSaved,
}: {
  settings: PriceWatchSettings;
  updatedAt: string;
  onSaved: (next: PriceAlertsResponse) => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState<FormState>(() => toForm(settings));
  const [saving, setSaving] = useState(false);

  const parsed = validatePriceWatchSettings(fromForm(form));
  const changed = JSON.stringify(form) !== JSON.stringify(toForm(settings));
  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!parsed.ok || !changed) return;
    setSaving(true);
    try {
      onSaved(await adminFetch<PriceAlertsResponse>(ENDPOINT, { method: "PUT", body: { settings: parsed.settings } }));
      toast.success("Price alert settings saved. They apply from the next check.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save price alert settings.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard title="Alert settings">
      <form className="gg-price-alerts__form" onSubmit={save}>
        <fieldset className="gg-price-alerts__fieldset">
          <legend>Your inventory</legend>
          <label className="gg-check-inline">
            <input
              type="checkbox"
              checked={form.inventoryEnabled}
              onChange={(e) => set({ inventoryEnabled: e.target.checked })}
            />
            Alert me when cards I have in stock go up
          </label>
          <div className="gg-price-alerts__pair">
            <TextField
              label="Rise of at least (%)"
              type="number"
              inputMode="numeric"
              min={RISE_PCT_MIN}
              max={RISE_PCT_MAX}
              step={1}
              value={form.inventoryRisePct}
              disabled={!form.inventoryEnabled}
              onChange={(e) => set({ inventoryRisePct: e.target.value })}
            />
            <TextField
              label="Card now worth at least ($)"
              type="number"
              inputMode="decimal"
              min={0}
              step="0.01"
              value={form.inventoryMinPrice}
              disabled={!form.inventoryEnabled}
              onChange={(e) => set({ inventoryMinPrice: e.target.value })}
            />
          </div>
        </fieldset>

        <fieldset className="gg-price-alerts__fieldset">
          <legend>All Magic cards</legend>
          <label className="gg-check-inline">
            <input type="checkbox" checked={form.marketEnabled} onChange={(e) => set({ marketEnabled: e.target.checked })} />
            Alert me when any Magic card goes up
          </label>
          <div className="gg-price-alerts__pair">
            <TextField
              label="Rise of at least (%)"
              type="number"
              inputMode="numeric"
              min={RISE_PCT_MIN}
              max={RISE_PCT_MAX}
              step={1}
              value={form.marketRisePct}
              disabled={!form.marketEnabled}
              onChange={(e) => set({ marketRisePct: e.target.value })}
            />
            <TextField
              label="Card now worth at least ($)"
              type="number"
              inputMode="decimal"
              min={0}
              step="0.01"
              value={form.marketMinPrice}
              disabled={!form.marketEnabled}
              onChange={(e) => set({ marketMinPrice: e.target.value })}
              hint="Cheap cards swing 10% on a few cents, so a minimum keeps this list useful."
            />
          </div>
        </fieldset>

        <SelectField
          label="Compare today's price with the price from"
          value={form.lookbackDays}
          onChange={(e) => set({ lookbackDays: e.target.value })}
        >
          {PRICE_WATCH_LOOKBACKS.map((l) => (
            <option key={l.value} value={String(l.value)}>
              {l.label}
            </option>
          ))}
        </SelectField>

        {!parsed.ok && changed && <p className="gg-field__error" role="alert">{parsed.error}</p>}

        <p className="gg-muted gg-price-alerts__help">
          Market prices are TCGplayer&rsquo;s, from Scryfall, checked once a day. Each rise is reported once; if a card keeps
          climbing by your percent again, you hear about it again. Phone notifications are under Notification settings
          &rarr; Price alerts. Last changed {timeAgo(updatedAt)}.
        </p>

        <div className="gg-btn-row">
          <Button type="submit" variant="primary" icon="check" loading={saving} disabled={saving || !changed || !parsed.ok}>
            Save
          </Button>
          {changed && (
            <Button type="button" variant="ghost" disabled={saving} onClick={() => setForm(toForm(settings))}>
              Cancel
            </Button>
          )}
        </div>
      </form>
    </SectionCard>
  );
}
