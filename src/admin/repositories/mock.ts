// Mock repository implementations. All state is held in-memory and seeded from
// the *.mock.ts files. Mutations update the in-memory arrays so the UI behaves
// like a real app within a session. NOTHING here touches Supabase, Resend, or
// any network resource.

import {
  CARD_PRINTINGS,
  INVENTORY_MOVEMENTS_SEED,
  INVENTORY_SEED,
} from "../data/inventory.mock";
import { ORDERS_SEED } from "../data/orders.mock";
import {
  ADMIN_ACTIVITY_SEED,
  CUSTOMER_ACTIVITY_SEED,
  CAMPAIGNS_SEED,
  CUSTOMERS_SEED,
  STAFF_SEED,
  overviewMetricsFor,
  overviewSeriesFor,
  trendMetricsFor,
} from "../data/misc.mock";
import type {
  Campaign,
  CardCondition,
  CardFinish,
  CardPrinting,
  Customer,
  CustomerQuery,
  DateRangeKey,
  FloorableRarity,
  InventoryItem,
  InventoryMovement,
  InventoryPriceFloor,
  InventoryPrintingEdit,
  InventoryQuery,
  MarketResearchNote,
  Order,
  OrderGeographyRow,
  OrderQuery,
  Page,
  PickupRequest,
  PosSaleItem,
  PosSaleResult,
  PosSettings,
  PosTerminalLocation,
  SellerFormProgress,
  SiteTraffic,
  PosTerminalReader,
  ShippingCarrier,
  SourcingSignal,
  StaffMember,
} from "../types";
import { delay, mockId } from "../utils/format";
import { countRepriceable, isRepriceable, type RepriceCounts } from "../utils/pricing";
import type {
  AnalyticsRepository,
  CampaignRepository,
  InsightsRepository,
  InventoryRepository,
  OrderRepository,
  PickupRequestRepository,
  PosRepository,
  ReservationRepository,
  UserRepository,
} from "./types";
import { mockScryfallRepository } from "./scryfall.mock";
import { PICKUP_PAYMENT_LABELS, isLocalPickupOrder } from "../utils/localPickup";
import { __resetScanState } from "./scan.mock";

/**
 * Inventory ids the mock treats as referenced by historical business records
 * (an order/cart/scan). delete() refuses these with a 409-style Error so the
 * "unsafe delete is blocked" behavior is testable without a real database.
 * Seeded from any inventory row whose sku marks it referenced; defaults to the
 * first seed row so tests have a deterministic protected id.
 */
const REFERENCED_INVENTORY_IDS = new Set<string>(["inv_1"]);

// Clone seeds so the module owns its own mutable state.
let inventory: InventoryItem[] = INVENTORY_SEED.map((i) => ({ ...i }));
let priceFloors: InventoryPriceFloor[] = (
  ["common", "uncommon", "rare", "mythic"] as const
).map((rarity) => ({
  rarity,
  minPriceCents: 0,
  updatedAt: new Date().toISOString(),
  updatedBy: null,
}));
let movements: InventoryMovement[] = INVENTORY_MOVEMENTS_SEED.map((m) => ({
  ...m,
}));
let orders: Order[] = ORDERS_SEED.map((o) => ({
  ...o,
  items: o.items.map((it) => ({ ...it })),
  timeline: [...o.timeline],
  emails: [...o.emails],
}));
let campaigns: Campaign[] = CAMPAIGNS_SEED.map((c) => ({ ...c }));
let customers: Customer[] = CUSTOMERS_SEED.map((c) => ({ ...c }));
let staff: StaffMember[] = STAFF_SEED.map((s) => ({
  ...s,
  recentActivity: [...s.recentActivity],
}));
let posSettings: PosSettings = { salesTaxBps: 0 };
let posTerminalLocations: PosTerminalLocation[] = [];
let posTerminalReaders: PosTerminalReader[] = [
  { id: "tmr_mock1", label: "Front Counter", status: "online", deviceType: "stripe_s700" },
];
let pickupRequests: PickupRequest[] = [];

const LOW_STOCK_THRESHOLD = 2;

/**
 * Mirrors the server's repriceExistingInventory using the same shared
 * isRepriceable/countRepriceable rule: for each rarity with a floor above
 * 0, raises (apply=true) or just counts (apply=false) non-archived lines
 * priced below that floor. Never lowers a price.
 */
function repriceMockInventory(
  floors: Record<FloorableRarity, number>,
  apply: boolean,
): RepriceCounts {
  const counts = countRepriceable(inventory, floors);
  if (apply && counts.total > 0) {
    const rarities: FloorableRarity[] = ["common", "uncommon", "rare", "mythic"];
    const now = new Date().toISOString();
    inventory = inventory.map((i) => {
      const rarity = rarities.find((r) => isRepriceable(i, r, floors[r]));
      return rarity ? { ...i, priceCents: floors[rarity], updatedAt: now } : i;
    });
  }
  return counts;
}

/* ------------------------------------------------------------------ *
 * Inventory
 * ------------------------------------------------------------------ */

export const mockInventoryRepository: InventoryRepository = {
  async list(query: InventoryQuery): Promise<Page<InventoryItem>> {
    const {
      search = "",
      status = "all",
      stock = "all",
      condition = "all",
      finish = "all",
      setCode = "all",
      sortBy = "updated",
      sortDir = "desc",
      page = 1,
      pageSize = 10,
    } = query;

    let rows = inventory.filter((item) => {
      const q = search.trim().toLowerCase();
      const matchesSearch =
        !q ||
        item.cardName.toLowerCase().includes(q) ||
        (item.setName?.toLowerCase().includes(q) ?? false) ||
        item.setCode.toLowerCase().includes(q) ||
        (item.sku?.toLowerCase().includes(q) ?? false);
      const matchesStatus = status === "all" || item.status === status;
      const matchesStock =
        stock === "all" ||
        (stock === "in" && item.quantity > 0) ||
        (stock === "low" &&
          item.quantity > 0 &&
          item.quantity <= LOW_STOCK_THRESHOLD) ||
        (stock === "out" && item.quantity === 0);
      const matchesCondition =
        condition === "all" || item.condition === condition;
      const matchesFinish = finish === "all" || item.finish === finish;
      const matchesSet = setCode === "all" || item.setCode === setCode;
      return (
        matchesSearch &&
        matchesStatus &&
        matchesStock &&
        matchesCondition &&
        matchesFinish &&
        matchesSet
      );
    });

    rows = [...rows].sort((a, b) => {
      let cmp = 0;
      switch (sortBy) {
        case "name":
          cmp = a.cardName.localeCompare(b.cardName);
          break;
        case "quantity":
          cmp = a.quantity - b.quantity;
          break;
        case "price":
          cmp = a.priceCents - b.priceCents;
          break;
        case "updated":
          cmp = a.updatedAt.localeCompare(b.updatedAt);
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });

    const total = rows.length;
    const start = (page - 1) * pageSize;
    return delay({ rows: rows.slice(start, start + pageSize), total });
  },

  async get(id) {
    return delay(inventory.find((i) => i.id === id) ?? null, 150);
  },

  async setOptions() {
    const byCode = new Map<string, string>();
    for (const i of inventory) byCode.set(i.setCode, i.setName ?? i.setCode);
    return delay(
      Array.from(byCode, ([code, name]) => ({ code, name })).sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
      100,
    );
  },

  async create(input, adminName) {
    const item: InventoryItem = {
      ...input,
      id: mockId("inv"),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    inventory = [item, ...inventory];
    if (item.quantity > 0) {
      movements = [
        {
          id: mockId("mv"),
          inventoryItemId: item.id,
          cardName: item.cardName,
          delta: item.quantity,
          previousQuantity: 0,
          resultingQuantity: item.quantity,
          reason: "manual_add",
          relatedOrderNumber: null,
          actor: adminName,
          note: null,
          createdAt: new Date().toISOString(),
        },
        ...movements,
      ];
    }
    return delay(item, 250);
  },

  async update(id, patch) {
    inventory = inventory.map((i) =>
      i.id === id ? { ...i, ...patch, updatedAt: new Date().toISOString() } : i,
    );
    const updated = inventory.find((i) => i.id === id);
    if (!updated) throw new Error("Inventory item not found");
    return delay(updated, 200);
  },

  async adjustQuantity(id, delta, reason, adminName) {
    const item = inventory.find((i) => i.id === id);
    if (!item) throw new Error("Inventory item not found");
    const previousQuantity = item.quantity;
    const resultingQuantity = Math.max(0, previousQuantity + delta);
    inventory = inventory.map((i) =>
      i.id === id
        ? { ...i, quantity: resultingQuantity, updatedAt: new Date().toISOString() }
        : i,
    );
    movements = [
      {
        id: mockId("mv"),
        inventoryItemId: id,
        cardName: item.cardName,
        delta: resultingQuantity - previousQuantity,
        previousQuantity,
        resultingQuantity,
        reason,
        relatedOrderNumber: null,
        actor: adminName,
        note: null,
        createdAt: new Date().toISOString(),
      },
      ...movements,
    ];
    return delay(inventory.find((i) => i.id === id)!, 200);
  },

  async updatePrinting(id, input: InventoryPrintingEdit, adminName) {
    void adminName;
    const item = inventory.find((i) => i.id === id);
    if (!item) throw new Error("Inventory item not found");

    // Re-resolve the exact printing when the identity is changing, mirroring the
    // server's "never trust client metadata" rule. Prefer id, fall back to
    // set/collector. When only field edits are supplied, keep the printing.
    let printing: CardPrinting | null = null;
    const changingPrinting =
      input.scryfallId !== undefined ||
      input.setCode !== undefined ||
      input.collectorNumber !== undefined;
    if (changingPrinting) {
      printing = await mockScryfallRepository.resolveExact({
        scryfallId: input.scryfallId ?? null,
        setCode: input.setCode ?? null,
        collectorNumber: input.collectorNumber ?? null,
        cardName: input.cardName ?? null,
        finish: input.finish ?? item.finish,
      });
      if (!printing) {
        throw new Error("Could not resolve the selected printing.");
      }
    }

    const nextCondition: CardCondition = input.condition ?? item.condition;
    // Constrain the finish to the (possibly new) printing's available finishes.
    const available = printing?.availableFinishes ?? null;
    let nextFinish: CardFinish = input.finish ?? item.finish;
    if (available && !available.includes(nextFinish)) {
      if (input.finish && available.includes(input.finish)) {
        nextFinish = input.finish;
      } else {
        nextFinish = available[0] ?? "nonfoil";
      }
    }

    const nextScryfallId = printing?.scryfallId ?? item.scryfallId;

    // Duplicate-identity guard: another ACTIVE line with same printing +
    // condition + finish must block the edit.
    const collision = inventory.find(
      (i) =>
        i.id !== id &&
        i.status !== "archived" &&
        i.condition === nextCondition &&
        i.finish === nextFinish &&
        ((nextScryfallId && i.scryfallId === nextScryfallId) ||
          (!!printing &&
            i.setCode === printing.setCode &&
            i.collectorNumber === printing.collectorNumber)),
    );
    if (collision) {
      throw new Error(
        "This exact printing, condition, and finish already exists in inventory. Adjust the existing inventory line instead.",
      );
    }

    inventory = inventory.map((i) =>
      i.id === id
        ? {
            ...i,
            ...(printing
              ? {
                  scryfallId: printing.scryfallId,
                  cardName: printing.cardName,
                  setCode: printing.setCode,
                  setName: printing.setName,
                  collectorNumber: printing.collectorNumber,
                  rarity: printing.rarity,
                  cardType: printing.cardType,
                  imageUrl: printing.imageUrl,
                  scryfallPriceCents: printing.scryfallPriceCents,
                }
              : {}),
            condition: nextCondition,
            finish: nextFinish,
            ...(input.priceCents !== undefined
              ? { priceCents: input.priceCents }
              : {}),
            ...(input.costCents !== undefined
              ? { costCents: input.costCents }
              : {}),
            ...(input.storageLocation !== undefined
              ? { storageLocation: input.storageLocation }
              : {}),
            ...(input.sku !== undefined ? { sku: input.sku } : {}),
            ...(input.notes !== undefined ? { notes: input.notes } : {}),
            updatedAt: new Date().toISOString(),
          }
        : i,
    );
    const updated = inventory.find((i) => i.id === id);
    if (!updated) throw new Error("Inventory item not found");
    return delay(updated, 200);
  },

  async archive(id) {
    return this.update(id, { status: "archived" });
  },

  async restore(id) {
    return this.update(id, { status: "active" });
  },

  async delete(id) {
    const item = inventory.find((i) => i.id === id);
    if (!item) throw new Error("Inventory item not found");
    if (REFERENCED_INVENTORY_IDS.has(id)) {
      throw new Error(
        "This card is referenced by existing orders and can't be permanently deleted. Archive it instead.",
      );
    }
    inventory = inventory.filter((i) => i.id !== id);
    // Cascade the movement ledger for the deleted row (mirrors ON DELETE CASCADE).
    movements = movements.filter((m) => m.inventoryItemId !== id);
    return delay(undefined, 150);
  },

  async movements(itemId) {
    const rows = itemId
      ? movements.filter((m) => m.inventoryItemId === itemId)
      : movements;
    return delay([...rows], 150);
  },

  async findMatch(setCode, collectorNumber, condition, finish) {
    return delay(
      inventory.find(
        (i) =>
          i.setCode === setCode &&
          i.collectorNumber === collectorNumber &&
          i.condition === condition &&
          i.finish === finish &&
          i.status !== "archived",
      ) ?? null,
      150,
    );
  },

  async findMatchByScryfall(scryfallId, condition, finish) {
    return delay(
      inventory.find(
        (i) =>
          i.scryfallId === scryfallId &&
          i.condition === condition &&
          i.finish === finish &&
          i.status !== "archived",
      ) ?? null,
      150,
    );
  },

  async searchPrintings(term): Promise<CardPrinting[]> {
    const q = term.trim().toLowerCase();
    if (!q) return delay([], 120);
    return delay(
      CARD_PRINTINGS.filter(
        (p) =>
          p.cardName.toLowerCase().includes(q) ||
          p.setName.toLowerCase().includes(q) ||
          p.setCode.toLowerCase().includes(q),
      ),
      250,
    );
  },

  async getPriceFloors() {
    return delay(
      priceFloors.map((f) => ({ ...f })),
      100,
    );
  },

  async previewPriceFloors(floors) {
    return delay(repriceMockInventory(floors, false), 100);
  },

  async savePriceFloors(floors) {
    const now = new Date().toISOString();
    priceFloors = priceFloors.map((f) => ({
      ...f,
      minPriceCents: floors[f.rarity],
      updatedAt: now,
      updatedBy: "you@geega-games.com",
    }));
    const repriced = repriceMockInventory(floors, true);
    return delay(
      { floors: priceFloors.map((f) => ({ ...f })), repriced },
      150,
    );
  },
};

/* ------------------------------------------------------------------ *
 * Orders
 * ------------------------------------------------------------------ */

function statusEvent(label: string, detail: string | null, actor: string) {
  return {
    id: mockId("tl"),
    label,
    detail,
    actor,
    at: new Date().toISOString(),
  };
}

export const mockOrderRepository: OrderRepository = {
  async list(query: OrderQuery): Promise<Order[]> {
    const { search = "", status = "all", sortBy = "created", sortDir = "desc" } =
      query;
    let rows = orders.filter((o) => {
      const q = search.trim().toLowerCase();
      const matchesSearch =
        !q ||
        o.orderNumber.toLowerCase().includes(q) ||
        o.customerName.toLowerCase().includes(q) ||
        (o.customerEmail ?? "").toLowerCase().includes(q);
      let matchesStatus = true;
      if (status === "needs_packing") matchesStatus = o.status === "paid";
      else if (status === "awaiting_payment") {
        matchesStatus = o.status === "pending_payment" && isLocalPickupOrder(o);
      } else if (status !== "all") matchesStatus = o.status === status;
      return matchesSearch && matchesStatus;
    });

    rows = [...rows].sort((a, b) => {
      let cmp = 0;
      switch (sortBy) {
        case "created":
          cmp = a.createdAt.localeCompare(b.createdAt);
          break;
        case "total":
          cmp = a.totalCents - b.totalCents;
          break;
        case "waiting":
          cmp = a.createdAt.localeCompare(b.createdAt);
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
    return delay(rows, 300);
  },

  async get(id) {
    return delay(orders.find((o) => o.id === id) ?? null, 150);
  },

  async setStatus(id, status, adminName) {
    const labels: Record<string, string> = {
      packing: "Packing started",
      ready_to_ship: "Marked ready to ship",
      cancelled: "Cancelled",
      paid: "Reopened",
    };
    // Mirrors the server: "packed" email on ready-to-ship (once), and a
    // cancellation email on cancel.
    const emailFor: Record<string, string> = { ready_to_ship: "order_packed", cancelled: "order_cancelled" };
    const at = new Date().toISOString();
    orders = orders.map((o) => {
      if (o.id !== id) return o;
      const emailType = emailFor[status];
      const sendEmail =
        emailType !== undefined &&
        o.channel === "online" &&
        !o.emails.some((e) => e.emailType === emailType);
      return {
        ...o,
        status,
        timeline: [
          ...o.timeline,
          statusEvent(labels[status] ?? `Status → ${status}`, null, adminName),
        ],
        emails: sendEmail
          ? [
              ...o.emails,
              { id: mockId("em"), emailType, toEmail: o.customerEmail ?? "unknown", status: "sent", at },
            ]
          : o.emails,
      };
    });
    return delay(orders.find((o) => o.id === id)!, 200);
  },

  async toggleItemPacked(orderId, itemId) {
    orders = orders.map((o) =>
      o.id === orderId
        ? {
            ...o,
            items: o.items.map((it) =>
              it.id === itemId ? { ...it, packed: !it.packed } : it,
            ),
          }
        : o,
    );
    return delay(orders.find((o) => o.id === orderId)!, 120);
  },

  async addNote(orderId, note) {
    orders = orders.map((o) =>
      o.id === orderId ? { ...o, internalNotes: note } : o,
    );
    return delay(orders.find((o) => o.id === orderId)!, 150);
  },

  async ship(orderId, carrier, trackingNumber, adminName) {
    const at = new Date().toISOString();
    orders = orders.map((o) =>
      o.id === orderId
        ? {
            ...o,
            status: "shipped",
            carrier,
            trackingNumber,
            shippedAt: at,
            timeline: [
              ...o.timeline,
              statusEvent(
                "Shipped",
                carrier && trackingNumber
                  ? `${carrier} ${trackingNumber}`
                  : "Plain White Envelope (no tracking)",
                adminName,
              ),
            ],
            emails: [
              ...o.emails,
              {
                id: mockId("em"),
                emailType: "order_shipped",
                toEmail: o.customerEmail ?? "unknown",
                status: "sent",
                at,
              },
            ],
          }
        : o,
    );
    return delay(orders.find((o) => o.id === orderId)!, 250);
  },

  async shippingSetup() {
    // Mock mode simulates label purchases, so the flow can be tried end to end.
    return delay({ easypostConnected: true }, 60);
  },

  async buyLabel(orderId) {
    // No real EasyPost account in mock mode — simulate a purchase so the
    // admin UI flow can be exercised end-to-end without live credentials.
    const at = new Date().toISOString();
    orders = orders.map((o) =>
      o.id === orderId
        ? {
            ...o,
            status: "shipped",
            carrier: "USPS",
            trackingNumber: `9400${Math.floor(Math.random() * 1e15)}`,
            labelUrl: "https://example.com/mock-label.png",
            postageCostCents: 487,
            shippingService: "First",
            shippedAt: at,
            timeline: [
              ...o.timeline,
              statusEvent("Shipped", "USPS (mock label)", "EasyPost"),
            ],
            emails: [
              ...o.emails,
              {
                id: mockId("em"),
                emailType: "order_shipped",
                toEmail: o.customerEmail ?? "unknown",
                status: "sent",
                at,
              },
            ],
          }
        : o,
    );
    return delay(orders.find((o) => o.id === orderId)!, 250);
  },

  async markPickupPaid(orderId, paymentMethod) {
    const at = new Date().toISOString();
    const target = orders.find((o) => o.id === orderId);
    if (!target || !isLocalPickupOrder(target)) throw new Error("That isn't a local pickup order.");
    if (target.paymentStatus === "paid") throw new Error("This order is already paid.");
    orders = orders.map((o) =>
      o.id === orderId
        ? {
            ...o,
            status: "paid",
            paymentStatus: "paid",
            paymentProvider: "manual",
            paidAt: at,
            timeline: [...o.timeline, statusEvent("Paid", `via ${PICKUP_PAYMENT_LABELS[paymentMethod]} (in person)`, "Staff")],
            emails: [
              ...o.emails,
              { id: mockId("em"), emailType: "order_confirmation", toEmail: o.customerEmail ?? "unknown", status: "sent", at },
            ],
          }
        : o,
    );
    return delay(orders.find((o) => o.id === orderId)!, 200);
  },

  async markPickedUp(orderId) {
    const at = new Date().toISOString();
    const target = orders.find((o) => o.id === orderId);
    if (!target || !isLocalPickupOrder(target)) throw new Error("That isn't a local pickup order.");
    if (target.paymentStatus !== "paid") throw new Error("Mark this order paid before handing it over.");
    orders = orders.map((o) =>
      o.id === orderId
        ? { ...o, status: "delivered", deliveredAt: at, timeline: [...o.timeline, statusEvent("Picked up", null, "Staff")] }
        : o,
    );
    return delay(orders.find((o) => o.id === orderId)!, 200);
  },

  async counts() {
    const by = (s: Order["status"]) =>
      orders.filter((o) => o.status === s).length;
    return delay(
      {
        awaiting_payment: orders.filter((o) => o.status === "pending_payment" && isLocalPickupOrder(o)).length,
        needs_packing: by("paid"),
        packing: by("packing"),
        ready_to_ship: by("ready_to_ship"),
        shipped: by("shipped"),
        delivered: by("delivered"),
        cancelled: by("cancelled") + by("refunded"),
        all: orders.length,
      },
      100,
    );
  },
};

/* ------------------------------------------------------------------ *
 * Campaigns
 * ------------------------------------------------------------------ */

// Fallback-only audience counts (no Supabase). The LIVE campaign repository
// derives recipient counts from real newsletter_subscribers / customers rows.
const AUDIENCE_COUNTS: Record<Campaign["audience"], number> = {
  active_subscribers: 851,
  confirmed_recent: 604,
  all_customers: 1230,
};

export const mockCampaignRepository: CampaignRepository = {
  async list() {
    return delay([...campaigns], 300);
  },
  async get(id) {
    return delay(campaigns.find((c) => c.id === id) ?? null, 150);
  },
  async save(input) {
    if (input.id) {
      campaigns = campaigns.map((c) =>
        c.id === input.id ? { ...c, ...input } : c,
      );
      return delay(campaigns.find((c) => c.id === input.id)!, 250);
    }
    const campaign: Campaign = {
      ...input,
      id: mockId("cmp"),
      createdAt: new Date().toISOString(),
      sentAt: null,
      deliveredCount: 0,
      bounceCount: 0,
      openCount: null,
      clickCount: null,
    };
    campaigns = [campaign, ...campaigns];
    return delay(campaign, 250);
  },
  async send(id) {
    // Fallback-only (no Supabase). The LIVE campaign repository does NOT send or
    // simulate; this mock's simulated stats are never used in a configured
    // runtime. Kept so the no-backend UI remains interactive.
    campaigns = campaigns.map((c) =>
      c.id === id
        ? {
            ...c,
            status: "sent",
            sentAt: new Date().toISOString(),
            deliveredCount: Math.round(c.recipientCount * 0.98),
            bounceCount: Math.round(c.recipientCount * 0.01),
            openCount: Math.round(c.recipientCount * 0.42),
            clickCount: Math.round(c.recipientCount * 0.15),
          }
        : c,
    );
    return delay(campaigns.find((c) => c.id === id)!, 400);
  },
  async cancel(id) {
    campaigns = campaigns.map((c) =>
      c.id === id ? { ...c, status: "cancelled" } : c,
    );
    return delay(campaigns.find((c) => c.id === id)!, 200);
  },
  async recipientCount(audience) {
    return delay(AUDIENCE_COUNTS[audience], 120);
  },
};

/* ------------------------------------------------------------------ *
 * Users
 * ------------------------------------------------------------------ */

export const mockUserRepository: UserRepository = {
  async listCustomers(query: CustomerQuery) {
    const { search = "", accountStatus = "all", subscriber = "all" } = query;
    const rows = customers.filter((c) => {
      const q = search.trim().toLowerCase();
      const matchesSearch =
        !q ||
        c.email.toLowerCase().includes(q) ||
        `${c.firstName} ${c.lastName}`.toLowerCase().includes(q);
      const matchesStatus =
        accountStatus === "all" || c.accountStatus === accountStatus;
      const isSubscribed = c.subscriberStatus === "active";
      const matchesSub =
        subscriber === "all" ||
        (subscriber === "subscribed" && isSubscribed) ||
        (subscriber === "not_subscribed" && !isSubscribed);
      return matchesSearch && matchesStatus && matchesSub;
    });
    return delay(rows, 300);
  },
  async getCustomer(id) {
    return delay(customers.find((c) => c.id === id) ?? null, 150);
  },
  async addCustomer({ email, firstName, lastName }) {
    const normalized = email.trim().toLowerCase();
    const existing = customers.find(
      (c) => c.email.toLowerCase() === normalized,
    );
    if (existing) {
      return delay({ customer: existing, created: false }, 200);
    }
    const customer: Customer = {
      id: mockId("cus"),
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: normalized,
      createdAt: new Date().toISOString(),
      lastSignInAt: null,
      orderCount: 0,
      lifetimeSpendCents: 0,
      lastOrderAt: null,
      accountStatus: "active",
      subscriberStatus: null,
    };
    customers = [customer, ...customers];
    return delay({ customer, created: true }, 250);
  },
  async setCustomerStatus(id, status) {
    customers = customers.map((c) =>
      c.id === id ? { ...c, accountStatus: status } : c,
    );
    return delay(customers.find((c) => c.id === id)!, 200);
  },
  async listStaff() {
    return delay([...staff], 250);
  },
  async inviteStaff(email, firstName, lastName, role) {
    const member: StaffMember = {
      id: mockId("stf"),
      firstName,
      lastName,
      email,
      role,
      status: "active",
      lastActiveAt: null,
      recentActivity: [],
    };
    staff = [...staff, member];
    return delay(member, 300);
  },
  async setStaffRole(id, role) {
    staff = staff.map((s) => (s.id === id ? { ...s, role } : s));
    return delay(staff.find((s) => s.id === id)!, 200);
  },
  async setStaffStatus(id, status) {
    staff = staff.map((s) => (s.id === id ? { ...s, status } : s));
    return delay(staff.find((s) => s.id === id)!, 200);
  },
};

/* ------------------------------------------------------------------ *
 * Reservations (in-memory fallback for local/dev with no Supabase)
 * ------------------------------------------------------------------ */

export const mockReservationRepository: ReservationRepository = {
  async listGrouped() {
    return delay([], 150);
  },
  async listForItem() {
    return delay([], 120);
  },
  async create() {
    throw new Error(
      "Reservations require a configured Supabase backend. Configure Supabase to reserve stock.",
    );
  },
  async release() {
    throw new Error("Reservations require a configured Supabase backend.");
  },
  async releaseAllForCustomer() {
    throw new Error("Reservations require a configured Supabase backend.");
  },
};

/* ------------------------------------------------------------------ *
 * POS — the in-store register
 * ------------------------------------------------------------------ */

export const mockPosRepository: PosRepository = {
  async createSale(items: PosSaleItem[], customerId, notes) {
    if (items.length === 0) throw new Error("Add at least one item to the sale.");
    const customer = customerId ? customers.find((c) => c.id === customerId) : undefined;

    let subtotalCents = 0;
    const orderItems = items.map((line) => {
      const inv = inventory.find((i) => i.id === line.inventoryItemId);
      if (!inv) throw new Error("Item no longer available.");
      if (inv.priceCents == null) throw new Error(`Item has no price: ${inv.cardName}`);
      if (inv.quantity < line.quantity) {
        throw new Error(
          `Insufficient stock for ${inv.cardName} (sellable ${inv.quantity}, need ${line.quantity})`,
        );
      }
      const lineTotal = inv.priceCents * line.quantity;
      subtotalCents += lineTotal;
      return {
        id: mockId("oi"),
        cardName: inv.cardName,
        setCode: inv.setCode,
        setName: inv.setName,
        collectorNumber: inv.collectorNumber,
        condition: inv.condition,
        finish: inv.finish,
        quantity: line.quantity,
        unitPriceCents: inv.priceCents,
        lineTotalCents: lineTotal,
        imageUrl: inv.imageUrl,
        packed: false,
      };
    });
    if (subtotalCents === 0) throw new Error("A sale needs at least one priced item.");

    inventory = inventory.map((inv) => {
      const line = items.find((l) => l.inventoryItemId === inv.id);
      return line ? { ...inv, quantity: inv.quantity - line.quantity } : inv;
    });

    const taxCents = Math.round((subtotalCents * posSettings.salesTaxBps) / 10000);
    const totalCents = subtotalCents + taxCents;
    const now = new Date().toISOString();
    const orderId = mockId("ord");

    const order: Order = {
      id: orderId,
      orderNumber: `#${orderId.slice(-8).toUpperCase()}`,
      channel: "pos",
      customerId: customerId ?? null,
      customerName: customer
        ? `${customer.firstName} ${customer.lastName}`.trim()
        : "Walk-in customer",
      customerEmail: customer?.email ?? null,
      shipRecipient: "",
      shipLine1: "",
      shipLine2: null,
      shipCity: "",
      shipState: "",
      shipPostalCode: "",
      shipCountry: "",
      paymentStatus: "unpaid",
      paymentProvider: null,
      status: "pending_payment",
      carrier: null,
      trackingNumber: null,
      shippingMethod: null,
      labelUrl: null,
      postageCostCents: null,
      shippingService: null,
      items: orderItems,
      subtotalCents,
      discountCents: 0,
      shippingCents: 0,
      taxCents,
      totalCents,
      internalNotes: notes ?? null,
      timeline: [statusEvent("Sale started at register", null, "Staff")],
      emails: [],
      createdAt: now,
      paidAt: null,
      shippedAt: null,
      deliveredAt: null,
      cancelledAt: null,
    };
    orders = [order, ...orders];

    return delay(
      { orderId, subtotalCents, taxCents, totalCents, amountDueCents: totalCents } as PosSaleResult,
      200,
    );
  },

  async markCashPaid(orderId, tenderedCents) {
    const order = orders.find((o) => o.id === orderId);
    if (!order || order.channel !== "pos") throw new Error("Order not found.");
    if (order.paymentStatus === "paid") throw new Error("This sale is already paid.");
    if (tenderedCents < order.totalCents) throw new Error("Cash tendered must cover the amount due.");
    const changeCents = tenderedCents - order.totalCents;
    const now = new Date().toISOString();
    orders = orders.map((o) =>
      o.id === orderId
        ? {
            ...o,
            paymentStatus: "paid",
            paymentProvider: "manual",
            status: "paid",
            paidAt: now,
            timeline: [
              ...o.timeline,
              statusEvent(
                `Paid with cash (tendered $${(tenderedCents / 100).toFixed(2)}, change $${(changeCents / 100).toFixed(2)})`,
                null,
                "Staff",
              ),
            ],
          }
        : o,
    );
    return delay({ changeCents }, 150);
  },

  async voidSale(orderId, reason) {
    const order = orders.find((o) => o.id === orderId);
    if (!order || order.channel !== "pos") throw new Error("Order not found.");
    if (order.paymentStatus === "paid") throw new Error("A paid sale can't be voided here.");
    inventory = inventory.map((inv) => {
      const line = order.items.find((it) => it.cardName === inv.cardName);
      return line ? { ...inv, quantity: inv.quantity + line.quantity } : inv;
    });
    orders = orders.map((o) =>
      o.id === orderId
        ? {
            ...o,
            status: "cancelled",
            cancelledAt: new Date().toISOString(),
            timeline: [...o.timeline, statusEvent("Voided at register", reason ?? null, "Staff")],
          }
        : o,
    );
    return delay(undefined, 100);
  },

  async getSettings() {
    return delay({ ...posSettings }, 80);
  },

  async saveSettings(salesTaxBps) {
    posSettings = { salesTaxBps };
    return delay({ ...posSettings }, 120);
  },

  async terminalConnectionToken() {
    return delay("mock_connection_token", 100);
  },

  async terminalCreateIntent(orderId) {
    return delay(
      { clientSecret: `pi_mock_${orderId}_secret`, paymentIntentId: `pi_mock_${orderId}` },
      150,
    );
  },

  async terminalLocations() {
    return delay([...posTerminalLocations], 100);
  },

  async terminalCreateLocation(input) {
    const location: PosTerminalLocation = { id: mockId("tml"), displayName: input.displayName };
    posTerminalLocations = [...posTerminalLocations, location];
    return delay(location, 150);
  },

  async terminalReaders() {
    return delay([...posTerminalReaders], 100);
  },
};

/* ------------------------------------------------------------------ *
 * Pickup requests (kiosk queue)
 * ------------------------------------------------------------------ */

export const mockPickupRequestRepository: PickupRequestRepository = {
  async list() {
    return delay(
      {
        requests: pickupRequests.filter((r) => r.status === "waiting" || r.status === "ready"),
        yardSales: [],
        taxBps: posSettings.salesTaxBps,
      },
      120,
    );
  },

  async removeItem(itemId, quantity) {
    const request = pickupRequests.find((r) => r.items.some((it) => it.id === itemId));
    const item = request?.items.find((it) => it.id === itemId);
    if (!request || !item) throw new Error("That card isn't on the list anymore.");
    const removed = Math.min(quantity ?? item.quantity, item.quantity);
    const items = request.items
      .map((it) => (it.id === itemId ? { ...it, quantity: it.quantity - removed } : it))
      .filter((it) => it.quantity > 0);
    pickupRequests = pickupRequests.map((r) =>
      r.id === request.id ? { ...r, items, status: items.length === 0 ? "cancelled" : r.status } : r,
    );
    return delay(
      { cardName: item.cardName, removed, itemsLeft: items.length, listClosed: items.length === 0 },
      80,
    );
  },

  async completeYardSaleList() {
    throw new Error("Yard sale lists can't be completed in the demo admin.");
  },

  async toggleItem(itemId) {
    pickupRequests = pickupRequests.map((r) => ({
      ...r,
      items: r.items.map((it) => (it.id === itemId ? { ...it, pulled: !it.pulled } : it)),
    }));
    return delay(undefined, 80);
  },

  async markReady(requestId) {
    pickupRequests = pickupRequests.map((r) =>
      r.id === requestId && r.status === "waiting" ? { ...r, status: "ready" } : r,
    );
    return delay(undefined, 80);
  },

  async cancel(requestId) {
    const request = pickupRequests.find((r) => r.id === requestId);
    if (request) {
      inventory = inventory.map((inv) => {
        const line = request.items.find((it) => it.inventoryItemId === inv.id);
        return line ? { ...inv, quantity: inv.quantity + line.quantity } : inv;
      });
    }
    pickupRequests = pickupRequests.map((r) =>
      r.id === requestId ? { ...r, status: "cancelled" } : r,
    );
    return delay(undefined, 100);
  },

  async completeSale(requestId, customerId) {
    const request = pickupRequests.find((r) => r.id === requestId);
    if (!request) throw new Error("Pickup request not found.");
    const customer = customerId ? customers.find((c) => c.id === customerId) : undefined;

    let subtotalCents = 0;
    for (const line of request.items) {
      const inv = inventory.find((i) => i.id === line.inventoryItemId);
      if (!inv) throw new Error(`Item no longer available: ${line.cardName}`);
      subtotalCents += inv.priceCents * line.quantity;
    }

    inventory = inventory.map((inv) => {
      const line = request.items.find((it) => it.inventoryItemId === inv.id);
      return line ? { ...inv, quantity: inv.quantity - line.quantity } : inv;
    });

    const taxCents = Math.round((subtotalCents * posSettings.salesTaxBps) / 10000);
    const totalCents = subtotalCents + taxCents;
    const orderId = mockId("ord");
    const now = new Date().toISOString();

    const order: Order = {
      id: orderId,
      orderNumber: `#${orderId.slice(-8).toUpperCase()}`,
      channel: "pos",
      customerId: customerId ?? null,
      customerName: customer
        ? `${customer.firstName} ${customer.lastName}`.trim()
        : request.customerName,
      customerEmail: customer?.email ?? null,
      shipRecipient: "",
      shipLine1: "",
      shipLine2: null,
      shipCity: "",
      shipState: "",
      shipPostalCode: "",
      shipCountry: "",
      paymentStatus: "unpaid",
      paymentProvider: null,
      status: "pending_payment",
      carrier: null,
      trackingNumber: null,
      shippingMethod: null,
      labelUrl: null,
      postageCostCents: null,
      shippingService: null,
      items: request.items.map((it) => ({
        id: mockId("oi"),
        cardName: it.cardName,
        setCode: it.setCode,
        setName: it.setName,
        collectorNumber: it.collectorNumber,
        condition: it.condition,
        finish: it.finish,
        quantity: it.quantity,
        unitPriceCents: it.unitPriceCents,
        lineTotalCents: it.unitPriceCents * it.quantity,
        imageUrl: it.imageUrl,
        packed: false,
      })),
      subtotalCents,
      discountCents: 0,
      shippingCents: 0,
      taxCents,
      totalCents,
      internalNotes: `Kiosk pickup for ${request.customerName}`,
      timeline: [statusEvent("Pickup request completed at register", null, "Staff")],
      emails: [],
      createdAt: now,
      paidAt: null,
      shippedAt: null,
      deliveredAt: null,
      cancelledAt: null,
    };
    orders = [order, ...orders];
    pickupRequests = pickupRequests.map((r) =>
      r.id === requestId ? { ...r, status: "completed" } : r,
    );

    return delay(
      { orderId, subtotalCents, taxCents, totalCents, amountDueCents: totalCents },
      200,
    );
  },
};

/* ------------------------------------------------------------------ *
 * Analytics
 * ------------------------------------------------------------------ */

export const mockAnalyticsRepository: AnalyticsRepository = {
  async overview(range: DateRangeKey) {
    const { revenue, orders: orderSeries } = overviewSeriesFor(range);
    return delay(
      {
        metrics: overviewMetricsFor(range),
        revenue,
        orders: orderSeries,
        recentActivity: [...ADMIN_ACTIVITY_SEED],
        customerActivity: [...CUSTOMER_ACTIVITY_SEED],
      },
      350,
    );
  },
  async trends(range: DateRangeKey) {
    return delay(trendMetricsFor(range), 350);
  },
  async traffic(range: DateRangeKey): Promise<SiteTraffic> {
    // Illustrative only (mock mode): visitors track the mock order series.
    const series = overviewSeriesFor(range).orders.map((p) => ({
      date: p.date,
      value: 18 + p.value * 9,
    }));
    const visitors = series.reduce((a, p) => a + p.value, 0);
    return delay(
      {
        visitors,
        visitorsPrev: Math.round(visitors * 0.86),
        pageViews: Math.round(visitors * 3.4),
        pageViewsPrev: Math.round(visitors * 2.9),
        liveNow: 3,
        series,
        topPages: [
          { label: "/", value: Math.round(visitors * 0.9) },
          { label: "/shop", value: Math.round(visitors * 0.7) },
          { label: "/shop/sets", value: Math.round(visitors * 0.3) },
          { label: "/sell-my-collection", value: Math.round(visitors * 0.2) },
        ],
        referrers: [
          { label: "Direct / unknown", value: Math.round(visitors * 0.5) },
          { label: "google.com", value: Math.round(visitors * 0.3) },
          { label: "facebook.com", value: Math.round(visitors * 0.15) },
        ],
        devices: [
          { label: "Mobile", value: Math.round(visitors * 0.62) },
          { label: "Desktop", value: Math.round(visitors * 0.33) },
          { label: "Tablet", value: Math.round(visitors * 0.05) },
        ],
        countries: [
          { label: "US", value: Math.round(visitors * 0.9) },
          { label: "CA", value: Math.round(visitors * 0.06) },
        ],
        cities: [
          { city: "Springfield", region: "MO", country: "US", value: Math.round(visitors * 0.22) },
          { city: "Kansas City", region: "MO", country: "US", value: Math.round(visitors * 0.14) },
          { city: "St. Louis", region: "MO", country: "US", value: Math.round(visitors * 0.11) },
          { city: "Tulsa", region: "OK", country: "US", value: Math.round(visitors * 0.05) },
          { city: "Toronto", region: "ON", country: "CA", value: Math.round(visitors * 0.03) },
        ],
        regions: [
          { region: "MO", country: "US", value: Math.round(visitors * 0.55) },
          { region: "AR", country: "US", value: Math.round(visitors * 0.09) },
          { region: "OK", country: "US", value: Math.round(visitors * 0.07) },
          { region: "ON", country: "CA", value: Math.round(visitors * 0.03) },
        ],
        recentVisitors: [
          {
            lastSeen: new Date(Date.now() - 2 * 60_000).toISOString(),
            city: "Springfield",
            region: "MO",
            country: "US",
            device: "mobile",
            referrer: "google.com",
            lastPage: "/shop/card/sol-ring-cmm-410",
            pages: 4,
          },
          {
            lastSeen: new Date(Date.now() - 38 * 60_000).toISOString(),
            city: "Tulsa",
            region: "OK",
            country: "US",
            device: "desktop",
            referrer: null,
            lastPage: "/sell-my-collection",
            pages: 2,
          },
          {
            lastSeen: new Date(Date.now() - 3 * 3_600_000).toISOString(),
            city: null,
            region: null,
            country: "US",
            device: "tablet",
            referrer: "facebook.com",
            lastPage: "/",
            pages: 1,
          },
        ],
        filteredVisits: Math.round(visitors * 0.3),
        searches: [
          { query: "sol ring", searches: 14, people: 9, results: 6, lastSearchedAt: new Date(Date.now() - 50 * 60_000).toISOString() },
          { query: "sheoldred", searches: 9, people: 6, results: 0, lastSearchedAt: new Date(Date.now() - 3 * 3_600_000).toISOString() },
          { query: "lightning bolt", searches: 7, people: 5, results: 3, lastSearchedAt: new Date(Date.now() - 26 * 3_600_000).toISOString() },
          { query: "the one ring", searches: 4, people: 4, results: 0, lastSearchedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() },
        ],
        missedSearches: [
          { query: "sheoldred", searches: 9, people: 6, results: 0, lastSearchedAt: new Date(Date.now() - 3 * 3_600_000).toISOString() },
          { query: "the one ring", searches: 4, people: 4, results: 0, lastSearchedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() },
        ],
        campaigns: [
          { source: "facebook", campaign: "picks-2026-10-24", value: 11 },
          { source: "facebook", campaign: "sheoldred-the-apocalypse", value: 4 },
        ],
      },
      300,
    );
  },
  async formProgress(): Promise<SellerFormProgress> {
    // Illustrative only (mock mode).
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    return delay(
      {
        forms: [
          { form: "quick_quote", started: 14, attempted: 6, sent: 4, stoppedAt: [{ step: 1, sessions: 6 }, { step: 2, sessions: 8 }] },
          { form: "sell", started: 5, attempted: 1, sent: 1, stoppedAt: [{ step: 1, sessions: 3 }, { step: 3, sessions: 1 }, { step: 4, sessions: 1 }] },
          { form: "referral", started: 3, attempted: 2, sent: 2, stoppedAt: [{ step: 1, sessions: 3 }] },
        ],
        pages: [
          { form: "quick_quote", path: "/sell-my-collection", started: 11, sent: 3 },
          { form: "sell", path: "/sell", started: 5, sent: 1 },
          { form: "quick_quote", path: "/sell-magic-cards/st-louis", started: 3, sent: 1 },
          { form: "referral", path: "/sell-pokemon-cards", started: 3, sent: 2 },
        ],
        recent: [
          { id: "m1", form: "quick_quote", path: "/sell-my-collection", startedAt: ago(40), updatedAt: ago(36), device: "mobile", city: "Florissant", region: "MO", country: "US", furthestStep: 2, furthestStepLabel: "Where to send your offer", lastField: "Email", photos: 0, submitAttempts: 1, lastError: "Please enter your first name, last name and a valid email address.", sent: false },
          { id: "m2", form: "quick_quote", path: "/sell-my-collection", startedAt: ago(190), updatedAt: ago(171), device: "mobile", city: "Belleville", region: "IL", country: "US", furthestStep: 2, furthestStepLabel: "Where to send your offer", lastField: "Photos of your cards (optional, for a faster offer)", photos: 12, submitAttempts: 1, lastError: null, sent: true },
          { id: "m3", form: "quick_quote", path: "/sell-magic-cards/st-louis", startedAt: ago(1500), updatedAt: ago(1499), device: "desktop", city: "St. Louis", region: "MO", country: "US", furthestStep: 1, furthestStepLabel: "What you're selling", lastField: "About how many cards?", photos: 0, submitAttempts: 0, lastError: null, sent: false },
        ],
      },
      250,
    );
  },
};

const SOURCING_SIGNALS_SEED: SourcingSignal[] = [
  {
    oracleId: "mock-oracle-1",
    cardName: "Sol Ring",
    wishlistCount: 4,
    stockAlertCount: 2,
    totalDemand: 6,
    currentlyInStock: false,
    inStockQuantity: 0,
  },
  {
    oracleId: "mock-oracle-2",
    cardName: "Dark Ritual",
    wishlistCount: 1,
    stockAlertCount: 0,
    totalDemand: 1,
    currentlyInStock: true,
    inStockQuantity: 6,
  },
];

const ORDER_GEOGRAPHY_SEED: OrderGeographyRow[] = [
  { shipState: "Missouri", shipCity: "St. Louis", orderCount: 42, totalRevenueCents: 215000, samplePostalCode: "63101" },
  { shipState: "Missouri", shipCity: "Kansas City", orderCount: 9, totalRevenueCents: 41000, samplePostalCode: "64105" },
  { shipState: "Illinois", shipCity: "Chicago", orderCount: 27, totalRevenueCents: 148000, samplePostalCode: "60601" },
  { shipState: "Tennessee", shipCity: "Nashville", orderCount: 14, totalRevenueCents: 71000, samplePostalCode: "37201" },
  { shipState: "Indiana", shipCity: "Indianapolis", orderCount: 11, totalRevenueCents: 56000, samplePostalCode: "46204" },
  { shipState: "Texas", shipCity: "Austin", orderCount: 16, totalRevenueCents: 84000, samplePostalCode: "78701" },
  { shipState: "Texas", shipCity: "Dallas", orderCount: 13, totalRevenueCents: 69000, samplePostalCode: "75201" },
  { shipState: "Georgia", shipCity: "Atlanta", orderCount: 19, totalRevenueCents: 97000, samplePostalCode: "30303" },
  { shipState: "New York", shipCity: "New York", orderCount: 31, totalRevenueCents: 178000, samplePostalCode: "10001" },
  { shipState: "Massachusetts", shipCity: "Boston", orderCount: 15, totalRevenueCents: 79000, samplePostalCode: "02108" },
  { shipState: "Florida", shipCity: "Miami", orderCount: 10, totalRevenueCents: 52000, samplePostalCode: "33130" },
  { shipState: "Colorado", shipCity: "Denver", orderCount: 8, totalRevenueCents: 39000, samplePostalCode: "80202" },
  { shipState: "Arizona", shipCity: "Phoenix", orderCount: 6, totalRevenueCents: 27000, samplePostalCode: "85003" },
  { shipState: "California", shipCity: "Los Angeles", orderCount: 22, totalRevenueCents: 121000, samplePostalCode: "90012" },
  { shipState: "Washington", shipCity: "Seattle", orderCount: 12, totalRevenueCents: 63000, samplePostalCode: "98101" },
  { shipState: "Minnesota", shipCity: "Minneapolis", orderCount: 7, totalRevenueCents: 33000, samplePostalCode: "55401" },
].map((r, i) => ({
  ...r,
  firstOrderAt: new Date(Date.now() - (60 - i) * 86400000).toISOString(),
  lastOrderAt: new Date(Date.now() - i * 86400000).toISOString(),
}));

const MARKET_RESEARCH_NOTES_SEED: MarketResearchNote[] = [
  {
    id: "mock-note-1",
    regionLabel: "St. Louis, MO",
    state: "Missouri",
    competitorCount: 6,
    population: 300000,
    notes: "Home market — already have order history here.",
    createdAt: "2026-08-01T00:00:00Z",
    updatedAt: "2026-08-01T00:00:00Z",
  },
];
let marketResearchNotes: MarketResearchNote[] = MARKET_RESEARCH_NOTES_SEED.map((n) => ({ ...n }));

export const mockInsightsRepository: InsightsRepository = {
  async sourcingSignals() {
    return delay([...SOURCING_SIGNALS_SEED], 300);
  },
  async orderGeography() {
    return delay([...ORDER_GEOGRAPHY_SEED], 300);
  },
  async listMarketResearchNotes() {
    return delay([...marketResearchNotes], 300);
  },
  async saveMarketResearchNote(id, input) {
    const now = new Date().toISOString();
    if (id) {
      const idx = marketResearchNotes.findIndex((n) => n.id === id);
      if (idx === -1) throw new Error("Note not found.");
      const updated: MarketResearchNote = { ...marketResearchNotes[idx], ...input, updatedAt: now };
      marketResearchNotes = [
        ...marketResearchNotes.slice(0, idx),
        updated,
        ...marketResearchNotes.slice(idx + 1),
      ];
      return delay(updated, 250);
    }
    const created: MarketResearchNote = {
      id: mockId("note"),
      ...input,
      createdAt: now,
      updatedAt: now,
    };
    marketResearchNotes = [...marketResearchNotes, created];
    return delay(created, 250);
  },
  async deleteMarketResearchNote(id) {
    marketResearchNotes = marketResearchNotes.filter((n) => n.id !== id);
    return delay(undefined, 200);
  },
};

/** Reset all mock state — used by tests to isolate runs. */
export function __resetMockState() {
  inventory = INVENTORY_SEED.map((i) => ({ ...i }));
  movements = INVENTORY_MOVEMENTS_SEED.map((m) => ({ ...m }));
  orders = ORDERS_SEED.map((o) => ({
    ...o,
    items: o.items.map((it) => ({ ...it })),
    timeline: [...o.timeline],
    emails: [...o.emails],
  }));
  campaigns = CAMPAIGNS_SEED.map((c) => ({ ...c }));
  customers = CUSTOMERS_SEED.map((c) => ({ ...c }));
  staff = STAFF_SEED.map((s) => ({ ...s, recentActivity: [...s.recentActivity] }));
  posSettings = { salesTaxBps: 0 };
  posTerminalLocations = [];
  pickupRequests = [];
  marketResearchNotes = MARKET_RESEARCH_NOTES_SEED.map((n) => ({ ...n }));
  __resetScanState();
}

// Export the carrier type re-export for convenience in the ship() consumers.
export type { ShippingCarrier };