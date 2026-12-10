import type { IconName } from "../ui/Icon";
import { ADMIN_BASE } from "../../hooks/useRouter";
import { MI_ADMIN_BASE, MI_SUBSECTIONS } from "../../utils/marketIntel";
import { BIZ_ADMIN_BASE, BIZ_SUBSECTIONS } from "../../utils/business";

export interface NavChild {
  key: string;
  label: string;
  path: string;
}

/**
 * Sidebar groups. Each collapses to one row so the menu stays short; the group
 * holding the open page opens itself, and the rest remember how they were
 * left. Items without a group (Overview, Business) always show at the top.
 */
export const NAV_GROUPS = [
  { key: "selling", label: "Sales", icon: "orders" },
  { key: "stock", label: "Stock", icon: "inventory" },
  { key: "buying", label: "Buying", icon: "dollar" },
  { key: "promotion", label: "Marketing & Events", icon: "announcements" },
  { key: "insights", label: "Insights", icon: "trends" },
  { key: "settings", label: "Settings", icon: "settings" },
] as const satisfies readonly { key: string; label: string; icon: IconName }[];

export type NavGroupKey = (typeof NAV_GROUPS)[number]["key"];

export interface NavItem {
  key: string;
  label: string;
  icon: IconName;
  path: string;
  /** The sidebar group it sits in; none = always visible at the top. */
  group?: NavGroupKey;
  /** Shown under the item while its section is open. */
  children?: NavChild[];
  /** Only the store owner (role "admin") sees it; the API enforces the same. */
  ownerOnly?: boolean;
}

const at = (key: string) => `${ADMIN_BASE}/${key}`;

// In sidebar order: the top items, then each group's items in turn.
export const NAV_ITEMS: NavItem[] = [
  { key: "overview", label: "Overview", icon: "overview", path: ADMIN_BASE },
  {
    key: "business",
    label: "Business",
    icon: "briefcase",
    path: BIZ_ADMIN_BASE,
    ownerOnly: true,
    children: BIZ_SUBSECTIONS.map((s) => ({
      key: s.key,
      label: s.label,
      path: s.key === "overview" ? BIZ_ADMIN_BASE : `${BIZ_ADMIN_BASE}/${s.key}`,
    })),
  },

  // Sales: everything that sells cards, online and in person.
  { key: "orders", label: "Orders", icon: "orders", path: at("orders"), group: "selling" },
  { key: "pos", label: "Register", icon: "dollar", path: at("pos"), group: "selling" },
  { key: "trade-evaluator", label: "Trade Evaluator", icon: "swap", path: at("trade-evaluator"), group: "selling" },
  { key: "trades", label: "Trades", icon: "cards", path: at("trades"), group: "selling" },
  { key: "pickup", label: "Pickup Requests", icon: "package", path: at("pickup"), group: "selling" },
  { key: "consignments", label: "Consignments", icon: "box", path: at("consignments"), group: "selling" },

  // Stock: the cards on hand.
  { key: "inventory", label: "Inventory", icon: "inventory", path: at("inventory"), group: "stock" },
  { key: "scanning", label: "Card Scanning", icon: "scan", path: at("scanning"), group: "stock" },
  { key: "cube-checklist", label: "Cube Checklist", icon: "check", path: at("cube-checklist"), group: "stock" },

  // Buying: where collections come from.
  { key: "buying-leads", label: "Buying Leads", icon: "dollar", path: at("buying-leads"), group: "buying" },
  { key: "acquisitions", label: "Acquisitions", icon: "trends", path: at("acquisitions"), group: "buying" },
  { key: "sorting", label: "Collection Sorting", icon: "layers", path: at("sorting"), group: "buying" },
  { key: "partner-leads", label: "Partner Leads", icon: "users", path: at("partner-leads"), group: "buying" },
  { key: "partners", label: "Partners", icon: "store", path: at("partners"), group: "buying" },

  // Marketing & Events: getting the word out, sales and events.
  { key: "announcements", label: "Announcements", icon: "announcements", path: at("announcements"), group: "promotion" },
  { key: "marketing", label: "Marketing", icon: "qr", path: at("marketing"), group: "promotion" },
  { key: "sale", label: "Storewide Sale", icon: "sparkle", path: at("sale"), group: "promotion" },
  { key: "yard-sale", label: "Yard Sale Mode", icon: "tag", path: at("yard-sale"), group: "promotion" },
  { key: "tournaments", label: "Tournaments", icon: "trophy", path: at("tournaments"), group: "promotion" },

  // Insights: how the store and the market are doing.
  { key: "trends", label: "Trends", icon: "trends", path: at("trends"), group: "insights" },
  { key: "market-insights", label: "Market Insights", icon: "layers", path: at("market-insights"), group: "insights" },
  {
    key: "market-intel",
    label: "Market Intelligence",
    icon: "target",
    path: MI_ADMIN_BASE,
    group: "insights",
    ownerOnly: true,
    children: MI_SUBSECTIONS.map((s) => ({
      key: s.key,
      label: s.label,
      path: s.key === "overview" ? MI_ADMIN_BASE : `${MI_ADMIN_BASE}/${s.key}`,
    })),
  },

  // Settings: people, store rules and the record of changes.
  { key: "users", label: "Users", icon: "users", path: at("users"), group: "settings" },
  { key: "checkout-settings", label: "Checkout Settings", icon: "settings", path: at("checkout-settings"), group: "settings" },
  { key: "vacation", label: "Vacation Mode", icon: "pause", path: at("vacation"), group: "settings" },
  { key: "audit-log", label: "Audit Log", icon: "clock", path: at("audit-log"), group: "settings" },
];

/** The items this role sees (owner-only ones only for "admin"). */
export function navItemsFor(role: string | null): NavItem[] {
  return NAV_ITEMS.filter((item) => !item.ownerOnly || role === "admin");
}

/** The group a section belongs to, if any. */
export function navGroupOf(sectionKey: string): NavGroupKey | null {
  return NAV_ITEMS.find((item) => item.key === sectionKey)?.group ?? null;
}

export const SECTION_TITLES: Record<string, string> = {
  overview: "Overview",
  business: "Business",
  inventory: "Inventory",
  orders: "Orders",
  pos: "Register",
  "trade-evaluator": "Trade Evaluator",
  trades: "Trades",
  consignments: "Consignments",
  pickup: "Pickup Requests",
  scanning: "Card Scanning",
  announcements: "Announcements",
  "buying-leads": "Buying Leads",
  acquisitions: "Acquisitions",
  sorting: "Collection Sorting",
  "partner-leads": "Partner Leads",
  partners: "Partners",
  marketing: "Marketing",
  users: "Users",
  trends: "Trends",
  "market-insights": "Market Insights",
  "market-intel": "Market Intelligence",
  sale: "Storewide Sale",
  "yard-sale": "Yard Sale Mode",
  vacation: "Vacation Mode",
  "checkout-settings": "Checkout Settings",
  "audit-log": "Audit Log",
  "cube-checklist": "Cube Checklist",
  tournaments: "Tournaments",
};
