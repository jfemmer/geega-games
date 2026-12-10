import type { IconName } from "../ui/Icon";
import { ADMIN_BASE } from "../../hooks/useRouter";
import { MI_ADMIN_BASE, MI_SUBSECTIONS } from "../../utils/marketIntel";
import { BIZ_ADMIN_BASE, BIZ_SUBSECTIONS } from "../../utils/business";

export interface NavChild {
  key: string;
  label: string;
  path: string;
}

export interface NavItem {
  key: string;
  label: string;
  icon: IconName;
  path: string;
  /** Shown under the item while its section is open. */
  children?: NavChild[];
  /** Only the store owner (role "admin") sees it; the API enforces the same. */
  ownerOnly?: boolean;
}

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
  {
    key: "inventory",
    label: "Inventory",
    icon: "inventory",
    path: `${ADMIN_BASE}/inventory`,
  },
  { key: "orders", label: "Orders", icon: "orders", path: `${ADMIN_BASE}/orders` },
  { key: "pos", label: "Register", icon: "dollar", path: `${ADMIN_BASE}/pos` },
  {
    key: "trade-evaluator",
    label: "Trade Evaluator",
    icon: "swap",
    path: `${ADMIN_BASE}/trade-evaluator`,
  },
  {
    key: "trades",
    label: "Trades",
    icon: "cards",
    path: `${ADMIN_BASE}/trades`,
  },
  {
    key: "consignments",
    label: "Consignments",
    icon: "box",
    path: `${ADMIN_BASE}/consignments`,
  },
  {
    key: "pickup",
    label: "Pickup Requests",
    icon: "package",
    path: `${ADMIN_BASE}/pickup`,
  },
  {
    key: "scanning",
    label: "Card Scanning",
    icon: "scan",
    path: `${ADMIN_BASE}/scanning`,
  },
  {
    key: "announcements",
    label: "Announcements",
    icon: "announcements",
    path: `${ADMIN_BASE}/announcements`,
  },
  {
    key: "buying-leads",
    label: "Buying Leads",
    icon: "dollar",
    path: `${ADMIN_BASE}/buying-leads`,
  },
  {
    key: "acquisitions",
    label: "Acquisitions",
    icon: "trends",
    path: `${ADMIN_BASE}/acquisitions`,
  },
  {
    key: "sorting",
    label: "Collection Sorting",
    icon: "layers",
    path: `${ADMIN_BASE}/sorting`,
  },
  {
    key: "partner-leads",
    label: "Partner Leads",
    icon: "users",
    path: `${ADMIN_BASE}/partner-leads`,
  },
  {
    key: "partners",
    label: "Partners",
    icon: "store",
    path: `${ADMIN_BASE}/partners`,
  },
  {
    key: "marketing",
    label: "Marketing",
    icon: "qr",
    path: `${ADMIN_BASE}/marketing`,
  },
  { key: "users", label: "Users", icon: "users", path: `${ADMIN_BASE}/users` },
  { key: "trends", label: "Trends", icon: "trends", path: `${ADMIN_BASE}/trends` },
  {
    key: "market-insights",
    label: "Market Insights",
    icon: "layers",
    path: `${ADMIN_BASE}/market-insights`,
  },
  {
    key: "market-intel",
    label: "Market Intelligence",
    icon: "target",
    path: MI_ADMIN_BASE,
    ownerOnly: true,
    children: MI_SUBSECTIONS.map((s) => ({
      key: s.key,
      label: s.label,
      path: s.key === "overview" ? MI_ADMIN_BASE : `${MI_ADMIN_BASE}/${s.key}`,
    })),
  },
  {
    key: "sale",
    label: "Storewide Sale",
    icon: "sparkle",
    path: `${ADMIN_BASE}/sale`,
  },
  {
    key: "yard-sale",
    label: "Yard Sale Mode",
    icon: "tag",
    path: `${ADMIN_BASE}/yard-sale`,
  },
  {
    key: "vacation",
    label: "Vacation Mode",
    icon: "pause",
    path: `${ADMIN_BASE}/vacation`,
  },
  {
    key: "checkout-settings",
    label: "Checkout Settings",
    icon: "settings",
    path: `${ADMIN_BASE}/checkout-settings`,
  },
  {
    key: "tournaments",
    label: "Tournaments",
    icon: "trophy",
    path: `${ADMIN_BASE}/tournaments`,
  },
  {
    key: "cube-checklist",
    label: "Cube Checklist",
    icon: "check",
    path: `${ADMIN_BASE}/cube-checklist`,
  },
  {
    key: "audit-log",
    label: "Audit Log",
    icon: "clock",
    path: `${ADMIN_BASE}/audit-log`,
  },
];

/** The items this role sees (owner-only ones only for "admin"). */
export function navItemsFor(role: string | null): NavItem[] {
  return NAV_ITEMS.filter((item) => !item.ownerOnly || role === "admin");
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
