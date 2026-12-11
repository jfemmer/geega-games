import { useCallback, useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { PageHeader } from "../components/layout/PageHeader";
import { SectionCard } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { Badge } from "../components/ui/Badge";
import { Icon } from "../components/ui/Icon";
import { SearchInput } from "../components/ui/Field";
import { Tabs } from "../components/ui/Nav";
import { DataTable, type Column } from "../components/ui/DataTable";
import { TableSkeleton, ErrorState, EmptyState } from "../components/ui/States";
import { Modal } from "../components/ui/Modal";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { ShipModal } from "./ShipModal";
import { bizTimer } from "../services/bizTimer";
import { LabelPrintView, type LabelPrintJob } from "../components/orders/LabelPrintView";
import { OrderCardImage } from "../components/cards/OrderCardImage";
import { CardPrintingBadges } from "../components/cards/CardPrintingBadges";
import { useAsync } from "../hooks/useAsync";
import { useToast } from "../hooks/useToast";
import { orderRepository } from "../repositories";
import { useCurrentAdmin } from "../hooks/useCurrentAdmin";
import {
  formatCents,
  formatDateTime,
  timeAgo,
  waitingSince,
} from "../utils/format";
import {
  ORDER_STATUS_LABELS,
  ORDER_STATUS_TONE,
  PAYMENT_STATUS_LABELS,
  PAYMENT_STATUS_TONE,
  EMAIL_STATUS_LABELS,
  EMAIL_STATUS_TONE,
  FINISH_LABELS,
  orderEmailTypeLabel,
} from "../utils/labels";
import {
  DEFAULT_PWE_LABEL_FORMAT,
  PWE_LABEL_FORMATS,
  hasPrintableAddress,
  isImageLabel,
  isTrackingProblem,
  trackingStatusLabel,
  type PweLabelFormat,
} from "../utils/shippingLabels";
import {
  ORDER_SORTS,
  PULL_SORTS,
  cardCount,
  defaultOrderSort,
  groupPullItems,
  isOrderSort,
  isPullSort,
  loadHidePacked,
  loadOrderSort,
  loadPullSort,
  saveHidePacked,
  saveOrderSort,
  savePullSort,
  serverOrderFor,
  sortOrders,
  type OrderSort,
  type PullSort,
} from "../components/orders/orderSorts";
import type { Order, OrderQuery, OrderStatus } from "../types";
import { PICKUP_PAYMENT_LABELS, isLocalPickupOrder, type PickupPaymentMethod } from "../utils/localPickup";

type TabKey =
  | "awaiting_payment"
  | "needs_packing"
  | "packing"
  | "ready_to_ship"
  | "shipped"
  | "delivered"
  | "cancelled"
  | "all";

const TAB_TO_STATUS: Record<TabKey, OrderQuery["status"]> = {
  awaiting_payment: "awaiting_payment",
  needs_packing: "needs_packing",
  packing: "packing",
  ready_to_ship: "ready_to_ship",
  shipped: "shipped",
  delivered: "delivered",
  cancelled: "cancelled",
  all: "all",
};

export function OrdersPage({
  query,
  onNavigate,
}: {
  query: URLSearchParams;
  onNavigate: (path: string) => void;
}) {
  const toast = useToast();
  const currentAdmin = useCurrentAdmin();
  const [tab, setTab] = useState<TabKey>("needs_packing");
  const [search, setSearch] = useState("");
  // Null until staff pick one: then each tab uses its own default (the queue
  // oldest first, history newest first). A pick is remembered on this device.
  const [sortChoice, setSortChoice] = useState<OrderSort | null>(() => loadOrderSort());
  const sort = sortChoice ?? defaultOrderSort(tab);
  const [detail, setDetail] = useState<Order | null>(null);
  const [shipOpen, setShipOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Order | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [printJob, setPrintJob] = useState<LabelPrintJob | null>(null);
  // The envelope a PWE order's label goes on: the usual 3⅝ × 6½ unless
  // another size is picked for that order. The #10 is occasional, so the
  // choice belongs to the order and never carries over to the next one.
  const [envelopeChoice, setEnvelopeChoice] = useState<{ orderId: string; format: PweLabelFormat } | null>(null);
  const [easypostConnected, setEasypostConnected] = useState<boolean | null>(null);

  useEffect(() => {
    orderRepository
      .shippingSetup()
      .then((setup) => setEasypostConnected(setup.easypostConnected))
      .catch(() => setEasypostConnected(null));
  }, []);

  function envelopeFor(orderId: string | undefined): PweLabelFormat {
    return envelopeChoice && envelopeChoice.orderId === orderId ? envelopeChoice.format : DEFAULT_PWE_LABEL_FORMAT;
  }
  const pweFormat = envelopeFor(detail?.id);

  function changePweFormat(format: PweLabelFormat) {
    if (detail) setEnvelopeChoice({ orderId: detail.id, format });
  }

  // One click to print: rendering the print view synchronously keeps the
  // print dialog inside the click (browsers are pickier about print() later).
  function printLabel(order: Order) {
    let job: LabelPrintJob | null = null;
    if (order.shippingMethod === "pwe") {
      job = { kind: "pwe", order, format: envelopeFor(order.id) };
    } else if (order.labelUrl && isImageLabel(order.labelUrl)) {
      job = { kind: "postage", order, labelUrl: order.labelUrl };
    } else if (order.labelUrl) {
      // An older PDF label can't be printed from here; open it to print.
      window.open(order.labelUrl, "_blank", "noopener,noreferrer");
      return;
    }
    if (!job) return;
    const next = job;
    flushSync(() => setPrintJob(next));
  }

  const closePrint = useCallback(() => setPrintJob(null), []);

  const q: OrderQuery = useMemo(
    () => ({
      status: TAB_TO_STATUS[tab],
      search: search.trim() || undefined,
      // Date and total sorts run on the server too, so the right 500 come back.
      ...serverOrderFor(sort),
    }),
    [tab, search, sort],
  );

  const orders = useAsync(() => orderRepository.list(q), [q]);

  function refreshCounts() {
    orderRepository.counts().then(setCounts);
  }
  useEffect(() => {
    refreshCounts();
  }, [orders.data]);

  // Deep link ?order=<id>
  useEffect(() => {
    const id = query.get("order");
    if (id) {
      orderRepository.get(id).then((o) => {
        if (o) setDetail(o);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const tabs = [
    // Local pickup orders waiting on an in-person payment. Only shown while
    // there are some (or while it's the open tab).
    ...((counts.awaiting_payment ?? 0) > 0 || tab === "awaiting_payment"
      ? [{ key: "awaiting_payment", label: "Awaiting payment", count: counts.awaiting_payment }]
      : []),
    { key: "needs_packing", label: "Needs packing", count: counts.needs_packing },
    { key: "packing", label: "Packing", count: counts.packing },
    { key: "ready_to_ship", label: "Ready to ship", count: counts.ready_to_ship },
    { key: "shipped", label: "Shipped", count: counts.shipped },
    { key: "delivered", label: "Delivered", count: counts.delivered },
    { key: "cancelled", label: "Cancelled", count: counts.cancelled },
    { key: "all", label: "All", count: counts.all },
  ];

  function closeDetail() {
    setDetail(null);
    if (query.get("order")) onNavigate("/admin_dashboard/orders");
  }

  async function refreshDetail(id: string) {
    const fresh = await orderRepository.get(id);
    setDetail(fresh);
    orders.reload();
    refreshCounts();
  }

  const rows = useMemo(() => sortOrders(orders.data ?? [], sort), [orders.data, sort]);

  const columns: Column<Order>[] = [
    {
      key: "order",
      header: "Order",
      render: (o) => (
        <div className="gg-ordercell">
          <span className="gg-ordercell__num">{o.orderNumber}</span>
          <span className="gg-ordercell__cust">{o.customerName}</span>
        </div>
      ),
    },
    {
      key: "items",
      header: "Items",
      align: "right",
      render: (o) => cardCount(o),
    },
    {
      key: "shipping",
      header: "Ship",
      secondary: true,
      render: (o) =>
        o.shippingMethod === "pwe"
          ? "Envelope"
          : o.shippingMethod === "tracked"
            ? "Tracked"
            : isLocalPickupOrder(o)
              ? "Pickup"
              : "—",
    },
    {
      key: "total",
      header: "Total",
      align: "right",
      render: (o) => formatCents(o.totalCents),
    },
    {
      key: "payment",
      header: "Payment",
      secondary: true,
      render: (o) => (
        <Badge tone={PAYMENT_STATUS_TONE[o.paymentStatus]}>
          {PAYMENT_STATUS_LABELS[o.paymentStatus]}
        </Badge>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (o) => (
        <Badge tone={ORDER_STATUS_TONE[o.status]}>
          {ORDER_STATUS_LABELS[o.status]}
        </Badge>
      ),
    },
    {
      key: "waiting",
      header: "Age",
      align: "right",
      secondary: true,
      render: (o) => (
        <span title={formatDateTime(o.createdAt)}>
          {o.status === "paid"
            ? waitingSince(o.paidAt ?? o.createdAt)
            : timeAgo(o.createdAt)}
        </span>
      ),
    },
  ];

  return (
    <div className="gg-page">
      <PageHeader
        title="Orders"
        description="Fulfillment first — pack what's waiting, then ship it."
      />

      <SectionCard title="">
        <div className="gg-orders-toolbar">
          <Tabs
            items={tabs}
            active={tab}
            onChange={(k) => setTab(k as TabKey)}
            ariaLabel="Order status"
          />
          <div className="gg-orders-toolbar__right">
            <SearchInput
              label="Search orders"
              placeholder="Order # or customer…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="gg-select-wrap">
              <select
                className="gg-input gg-select gg-orders-sort"
                aria-label="Sort orders"
                value={sort}
                onChange={(e) => {
                  if (!isOrderSort(e.target.value)) return;
                  setSortChoice(e.target.value);
                  saveOrderSort(e.target.value);
                }}
              >
                {ORDER_SORTS.map((o) => (
                  <option key={o.value} value={o.value}>
                    Sort: {o.label}
                  </option>
                ))}
              </select>
              <Icon name="chevronDown" size={16} className="gg-select-caret" />
            </div>
          </div>
        </div>

        {orders.loading ? (
          <TableSkeleton rows={6} cols={6} />
        ) : orders.error ? (
          <ErrorState message="Could not load orders." onRetry={orders.reload} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={tab === "needs_packing" ? "checkCircle" : "orders"}
            title={
              tab === "needs_packing"
                ? "Nothing to pack"
                : tab === "awaiting_payment"
                  ? "No pickup orders waiting"
                  : search.trim()
                    ? "No matching orders"
                    : "No orders here"
            }
            message={
              tab === "needs_packing"
                ? "Paid orders will appear here the moment they arrive."
                : tab === "awaiting_payment"
                  ? "Local pickup orders wait here until you mark them paid."
                  : "Try another tab or search."
            }
          />
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(o) => o.id}
            onRowClick={(o) => setDetail(o)}
            caption="Orders"
          />
        )}
      </SectionCard>

      <OrderDetail
        order={detail}
        onClose={closeDetail}
        onShip={() => setShipOpen(true)}
        onCancel={(o) => setCancelTarget(o)}
        onChanged={() => detail && refreshDetail(detail.id)}
        onPrintLabel={printLabel}
        pweFormat={pweFormat}
        onPweFormatChange={changePweFormat}
      />

      <ShipModal
        order={detail}
        open={shipOpen}
        onClose={() => setShipOpen(false)}
        onShipped={(updated) => {
          setDetail(updated);
          orders.reload();
          refreshCounts();
        }}
        onPrintLabel={printLabel}
        pweFormat={pweFormat}
        onPweFormatChange={changePweFormat}
        easypostConnected={easypostConnected}
      />

      {printJob && <LabelPrintView job={printJob} onClose={closePrint} />}

      <ConfirmDialog
        open={!!cancelTarget}
        title="Cancel this order?"
        message={
          cancelTarget
            ? cancelTarget.paymentStatus === "unpaid" && cancelTarget.status === "pending_payment"
              ? `${cancelTarget.orderNumber} will be cancelled, its cards go back on sale, and the customer is emailed that it was. Nothing was paid, so there's nothing to refund.`
              : `${cancelTarget.orderNumber} will be marked cancelled and the customer emailed that it was. Refunds aren't automatic: issue it in Stripe or PayPal.`
            : ""
        }
        confirmLabel="Cancel order"
        tone="danger"
        onConfirm={async () => {
          if (!cancelTarget) return;
          await orderRepository.setStatus(
            cancelTarget.id,
            "cancelled",
            currentAdmin.name,
          );
          toast.success(`${cancelTarget.orderNumber} cancelled.`);
          void bizTimer.refresh(); // cancelling may end the owner's packing timer
          const id = cancelTarget.id;
          setCancelTarget(null);
          refreshDetail(id);
        }}
        onCancel={() => setCancelTarget(null)}
      />
    </div>
  );
}

/* --------------------------- Order detail --------------------------- */

const SHIPPING_METHOD_LABELS: Record<string, string> = {
  pwe: "Plain White Envelope (no tracking)",
  tracked: "Tracked",
};

function OrderDetail({
  order,
  onClose,
  onShip,
  onCancel,
  onChanged,
  onPrintLabel,
  pweFormat,
  onPweFormatChange,
}: {
  order: Order | null;
  onClose: () => void;
  onShip: () => void;
  onCancel: (o: Order) => void;
  onChanged: () => void;
  /** One-click print of this order's envelope or postage label. */
  onPrintLabel: (o: Order) => void;
  pweFormat: PweLabelFormat;
  onPweFormatChange: (format: PweLabelFormat) => void;
}) {
  const toast = useToast();
  const currentAdmin = useCurrentAdmin();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  // How the cards are listed for pulling, and whether packed ones drop out of
  // the way; both remembered on this device.
  const [pullSort, setPullSort] = useState<PullSort>(() => loadPullSort());
  const [hidePacked, setHidePacked] = useState<boolean>(() => loadHidePacked());
  // The in-person payment being confirmed for a local pickup order.
  const [payWith, setPayWith] = useState<PickupPaymentMethod | null>(null);

  useEffect(() => {
    setNote(order?.internalNotes ?? "");
  }, [order]);

  const items = order?.items;
  const groups = useMemo(() => groupPullItems(items ?? [], pullSort), [items, pullSort]);

  if (!order) return null;

  const packedCount = order.items.filter((i) => i.packed).length;
  const allPacked = packedCount === order.items.length;
  // Local pickup: paid in person, then handed over; it never ships.
  const pickup = isLocalPickupOrder(order);
  const awaitingPickupPayment = pickup && order.status === "pending_payment" && order.paymentStatus === "unpaid";
  const canPickUp =
    pickup && order.paymentStatus === "paid" && ["paid", "packing", "ready_to_ship"].includes(order.status);
  const canStartPacking = order.status === "paid";
  const canReady = order.status === "packing" && allPacked;
  const canShip = !pickup && order.status === "ready_to_ship";
  const isClosed = ["shipped", "delivered", "cancelled", "refunded"].includes(
    order.status,
  );
  const isPwe = order.shippingMethod === "pwe";
  const addressOk = hasPrintableAddress(order);
  // Envelopes print from packing on (and again later, if one gets smudged).
  const canPrintEnvelope =
    isPwe && addressOk && ["packing", "ready_to_ship", "shipped", "delivered"].includes(order.status);
  const canPrintPostage = !isPwe && Boolean(order.labelUrl);
  // Packed cards only hide while packing (before that nothing is packed).
  const hiding = hidePacked && order.status === "packing";
  const shownGroups = hiding
    ? groups.map((g) => ({ ...g, items: g.items.filter((it) => !it.packed) })).filter((g) => g.items.length > 0)
    : groups;
  const trackingLine =
    !isPwe && (order.status === "shipped" || order.status === "delivered")
      ? trackingStatusLabel(order.trackingStatus)
      : null;

  async function toggleItem(itemId: string) {
    if (!order) return;
    await orderRepository.toggleItemPacked(order.id, itemId);
    onChanged();
  }

  async function setStatus(status: OrderStatus, label: string) {
    if (!order) return;
    setBusy(true);
    try {
      await orderRepository.setStatus(order.id, status, currentAdmin.name);
      toast.success(label);
      // Starting or finishing packing starts or stops the owner's packing timer
      // (server side); show it in the top bar now rather than at the next poll.
      void bizTimer.refresh();
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function recordPickupPayment(paymentMethod: PickupPaymentMethod) {
    if (!order) return;
    try {
      await orderRepository.markPickupPaid(order.id, paymentMethod);
      toast.success(`${order.orderNumber} marked paid (${PICKUP_PAYMENT_LABELS[paymentMethod]}). The customer's receipt is on its way.`);
      setPayWith(null);
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't record the payment.");
    }
  }

  async function handOver() {
    if (!order) return;
    setBusy(true);
    try {
      await orderRepository.markPickedUp(order.id);
      toast.success(`${order.orderNumber} picked up.`);
      void bizTimer.refresh(); // handing it over may end the owner's packing timer
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't mark it picked up.");
    } finally {
      setBusy(false);
    }
  }

  async function saveNote() {
    if (!order) return;
    await orderRepository.addNote(order.id, note.trim());
    toast.success("Note saved.");
    onChanged();
  }

  return (
    <Modal
      open={!!order}
      onClose={onClose}
      title={order.orderNumber}
      variant="drawer"
      size="lg"
      headerExtra={
        <Badge tone={ORDER_STATUS_TONE[order.status]}>
          {ORDER_STATUS_LABELS[order.status]}
        </Badge>
      }
      footer={
        <div className="gg-drawer-actions__buttons">
          {!isClosed && (
            <Button
              variant="ghost"
              onClick={() => onCancel(order)}
              disabled={busy}
            >
              Cancel order
            </Button>
          )}
          {awaitingPickupPayment && (
            <>
              <Button variant="primary" icon="dollar" disabled={busy} onClick={() => setPayWith("venmo")}>
                Paid by Venmo
              </Button>
              <Button variant="secondary" icon="dollar" disabled={busy} onClick={() => setPayWith("cash")}>
                Paid in cash
              </Button>
            </>
          )}
          {canStartPacking && (
            <Button
              variant={pickup ? "secondary" : "primary"}
              icon="package"
              loading={busy}
              onClick={() => setStatus("packing", "Started packing.")}
            >
              Start packing
            </Button>
          )}
          {order.status === "packing" && (
            <Button
              variant="primary"
              icon="check"
              loading={busy}
              disabled={!canReady}
              onClick={() =>
                setStatus("ready_to_ship", pickup ? "Marked ready for pickup." : "Marked ready to ship.")
              }
            >
              {allPacked
                ? pickup
                  ? "Mark ready for pickup"
                  : "Mark ready to ship"
                : `Pack all items (${packedCount}/${order.items.length})`}
            </Button>
          )}
          {canPickUp && (
            <Button variant="primary" icon="checkCircle" loading={busy} onClick={handOver}>
              Mark picked up
            </Button>
          )}
          {(canPrintEnvelope || canPrintPostage) && (
            <Button variant="secondary" icon="printer" onClick={() => onPrintLabel(order)}>
              {canPrintEnvelope ? "Print envelope" : "Print label"}
            </Button>
          )}
          {canShip && (
            <Button variant="primary" icon="truck" onClick={onShip}>
              Ship order
            </Button>
          )}
          {isClosed && (
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          )}
        </div>
      }
    >
      <div className="gg-orderdetail">
        <div className="gg-orderdetail__cols">
          <section className="gg-orderdetail__main">
            <div className="gg-orderdetail__cardhead">
              <h3 className="gg-detail__h3">
                Packing checklist
                <span className="gg-orderdetail__progress">
                  {packedCount}/{order.items.length} packed
                  {!allPacked && order.items.length > 0
                    ? ` · ${order.items.length - packedCount} left`
                    : ""}
                </span>
              </h3>
              <div
                className="gg-packbar"
                role="progressbar"
                aria-valuenow={packedCount}
                aria-valuemin={0}
                aria-valuemax={order.items.length}
                aria-label="Packing progress"
              >
                <div
                  className={`gg-packbar__fill ${allPacked ? "gg-packbar__fill--done" : ""}`}
                  style={{
                    width: `${
                      order.items.length === 0
                        ? 0
                        : Math.round((packedCount / order.items.length) * 100)
                    }%`,
                  }}
                />
              </div>
            </div>
            {order.items.length > 1 && (
              <div className="gg-packcontrols">
                <div className="gg-select-wrap">
                  <select
                    className="gg-input gg-select gg-packcontrols__sort"
                    aria-label="Sort cards"
                    value={pullSort}
                    onChange={(e) => {
                      if (!isPullSort(e.target.value)) return;
                      setPullSort(e.target.value);
                      savePullSort(e.target.value);
                    }}
                  >
                    {PULL_SORTS.map((o) => (
                      <option key={o.value} value={o.value}>
                        Sort: {o.label}
                      </option>
                    ))}
                  </select>
                  <Icon name="chevronDown" size={16} className="gg-select-caret" />
                </div>
                {order.status === "packing" && (
                  <label className="gg-packcontrols__hide">
                    <input
                      type="checkbox"
                      checked={hidePacked}
                      onChange={(e) => {
                        setHidePacked(e.target.checked);
                        saveHidePacked(e.target.checked);
                      }}
                    />
                    Hide packed cards
                  </label>
                )}
              </div>
            )}
            {shownGroups.length === 0 && hiding && (
              <p className="gg-muted gg-orderdetail__hint">Every card is packed.</p>
            )}
            {shownGroups.map((group, gi) => (
              <div key={`${gi}-${group.label ?? "all"}`} className="gg-packgroup">
                {group.label && (
                  <h4 className="gg-packgroup__head">
                    {group.label}
                    <span className="gg-packgroup__count">
                      {group.items.reduce((n, it) => n + it.quantity, 0)}
                    </span>
                  </h4>
                )}
                <ul className="gg-packlist">
                  {group.items.map((it) => (
                    <li
                      key={it.id}
                      className={`gg-packitem ${it.packed ? "gg-packitem--done" : ""}`}
                    >
                      <label className="gg-packitem__check">
                        <input
                          type="checkbox"
                          checked={it.packed}
                          disabled={order.status !== "packing"}
                          onChange={() => toggleItem(it.id)}
                        />
                        <OrderCardImage
                          item={it}
                          size="xs"
                          className="gg-packitem__img"
                        />
                        <span className="gg-packitem__text">
                          <span className="gg-packitem__name">
                            {it.quantity}× {it.cardName}
                            {it.variantType && (
                              <Badge tone="gold">{it.variantType}</Badge>
                            )}
                          </span>
                          <span className="gg-packitem__meta">
                            {(it.setName ?? it.setCode) ? `${it.setName ?? it.setCode} · ` : ""}
                            {it.collectorNumber ? `#${it.collectorNumber} · ` : ""}
                            {it.condition} · {FINISH_LABELS[it.finish]}
                          </span>
                          <CardPrintingBadges
                            card={{
                              scryfallId: null,
                              setCode: it.setCode ?? "",
                              collectorNumber: it.collectorNumber ?? "",
                              imageUrl: it.imageUrl,
                              cardName: it.cardName,
                              finish: it.finish,
                            }}
                            showFinish
                            max={3}
                          />
                        </span>
                      </label>
                      <span className="gg-packitem__price">
                        {formatCents(it.lineTotalCents)}
                        {it.quantity > 1 && (
                          <span className="gg-packitem__each">{formatCents(it.unitPriceCents)} each</span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {awaitingPickupPayment && (
              <p className="gg-muted gg-orderdetail__hint">
                Local pickup, waiting for payment. These cards are held for the customer until you mark
                the order paid (Venmo or cash) or cancel it.
              </p>
            )}
            {order.status === "paid" && (
              <p className="gg-muted gg-orderdetail__hint">
                {pickup
                  ? "Start packing to use the checklist while you pull the cards, or mark it picked up when you hand them over."
                  : "Start packing to enable the checklist."}
              </p>
            )}

            <h3 className="gg-detail__h3">Internal notes</h3>
            <textarea
              className="gg-input gg-textarea"
              rows={2}
              value={note}
              placeholder="Notes visible to staff only…"
              onChange={(e) => setNote(e.target.value)}
            />
            <div className="gg-note-actions">
              <Button variant="secondary" size="sm" onClick={saveNote}>
                Save note
              </Button>
            </div>

            <h3 className="gg-detail__h3">Timeline</h3>
            <ul className="gg-timeline">
              {order.timeline.map((ev) => (
                <li key={ev.id} className="gg-timeline__row">
                  <span className="gg-timeline__dot" aria-hidden="true" />
                  <span className="gg-timeline__body">
                    <span className="gg-timeline__label">{ev.label}</span>
                    {ev.detail && (
                      <span className="gg-timeline__detail">{ev.detail}</span>
                    )}
                    <span className="gg-timeline__meta">
                      {ev.actor} · {formatDateTime(ev.at)}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <aside className="gg-orderdetail__side">
            <div className="gg-orderdetail__panel">
              <h3 className="gg-detail__h3">Summary</h3>
              <dl className="gg-summary">
                <div>
                  <dt>Subtotal</dt>
                  <dd>{formatCents(order.subtotalCents)}</dd>
                </div>
                {order.discountCents > 0 && (
                  // Online orders placed signed in without store credit: 5%
                  // off the cards (checkout_place_order_core). Refunds come from the
                  // amount paid, which is net of it.
                  <div>
                    <dt>Member discount</dt>
                    <dd>−{formatCents(order.discountCents)}</dd>
                  </div>
                )}
                <div>
                  <dt>Shipping</dt>
                  <dd>{formatCents(order.shippingCents)}</dd>
                </div>
                <div>
                  <dt>Tax</dt>
                  <dd>{formatCents(order.taxCents)}</dd>
                </div>
                <div className="gg-summary__total">
                  <dt>Total</dt>
                  <dd>{formatCents(order.totalCents)}</dd>
                </div>
              </dl>
            </div>

            <div className="gg-orderdetail__panel">
              <h3 className="gg-detail__h3">Customer</h3>
              <p className="gg-orderdetail__cust">
                {order.customerName}
                <br />
                <a href={`mailto:${order.customerEmail}`} className="gg-link">
                  {order.customerEmail}
                </a>
              </p>
              {pickup ? (
                <>
                  <h4 className="gg-orderdetail__h4">Delivery</h4>
                  <p>Local pickup &mdash; paid in person (Venmo or cash). Nothing ships.</p>
                </>
              ) : (
                <>
                  <h4 className="gg-orderdetail__h4">Ship to</h4>
                  <address className="gg-address">
                    {order.shipRecipient}
                    <br />
                    {order.shipLine1}
                    {order.shipLine2 && (
                      <>
                        <br />
                        {order.shipLine2}
                      </>
                    )}
                    <br />
                    {order.shipCity}, {order.shipState} {order.shipPostalCode}
                    <br />
                    {order.shipCountry}
                  </address>
                  <p className="gg-muted">
                    {order.shippingMethod
                      ? (SHIPPING_METHOD_LABELS[order.shippingMethod] ?? order.shippingMethod)
                      : "No shipping (in person)"}
                  </p>
                </>
              )}
              {order.trackingNumber && (
                <p className="gg-orderdetail__tracking">
                  <Icon name="truck" size={15} /> {order.carrier} ·{" "}
                  {order.trackingNumber}
                </p>
              )}
              {trackingLine && (
                <p
                  className={`gg-orderdetail__trackstatus${
                    isTrackingProblem(order.trackingStatus) ? " gg-orderdetail__trackstatus--problem" : ""
                  }`}
                >
                  {trackingLine}
                  {order.trackingCheckedAt ? ` · checked ${timeAgo(order.trackingCheckedAt)}` : ""}
                </p>
              )}
              {canPrintEnvelope && (
                <div className="gg-orderdetail__label">
                  <label className="gg-orderdetail__labelformat">
                    <span>Envelope size</span>
                    <select
                      className="gg-input"
                      value={pweFormat}
                      onChange={(e) => onPweFormatChange(e.target.value as PweLabelFormat)}
                    >
                      {PWE_LABEL_FORMATS.map((f) => (
                        <option key={f.value} value={f.value}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Button size="sm" variant="secondary" icon="printer" onClick={() => onPrintLabel(order)}>
                    Print envelope
                  </Button>
                </div>
              )}
              {canPrintPostage && (
                <p className="gg-muted">
                  Label bought
                  {order.postageCostCents != null ? ` (${formatCents(order.postageCostCents)})` : ""}.{" "}
                  <button type="button" className="gg-linkbutton" onClick={() => onPrintLabel(order)}>
                    Print label
                  </button>
                </p>
              )}
              {isPwe && !addressOk && (
                <p className="gg-muted">The address is incomplete, so there&rsquo;s no envelope to print.</p>
              )}
            </div>

            <div className="gg-orderdetail__panel">
              <h3 className="gg-detail__h3">Emails</h3>
              {order.emails.length === 0 ? (
                <p className="gg-muted">No emails yet.</p>
              ) : (
                <ul className="gg-emaillog">
                  {order.emails.map((em) => (
                    <li key={em.id} className="gg-emaillog__row">
                      <span className="gg-emaillog__type">{orderEmailTypeLabel(em.emailType)}</span>
                      <Badge tone={EMAIL_STATUS_TONE[em.status]}>
                        {EMAIL_STATUS_LABELS[em.status]}
                      </Badge>
                      <span className="gg-emaillog__time">
                        {timeAgo(em.at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>
        </div>
      </div>
      <ConfirmDialog
        open={payWith !== null}
        title={payWith === "cash" ? "Record a cash payment?" : "Record a Venmo payment?"}
        message={`Only once the money is in hand: ${formatCents(order.amountDueCents ?? order.totalCents)} for ${order.orderNumber}. The order moves to Needs packing, its cards stay sold, and the customer is emailed their receipt.`}
        confirmLabel={payWith === "cash" ? "Paid in cash" : "Paid by Venmo"}
        onConfirm={() => (payWith ? recordPickupPayment(payWith) : undefined)}
        onCancel={() => setPayWith(null)}
      />
    </Modal>
  );
}