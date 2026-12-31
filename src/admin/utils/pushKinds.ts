// What staff can get push notifications for. Shared by the admin app (the
// per-device toggles) and the API (api/_lib/staffPush.ts, api/admin/push.ts),
// and mirrored by the staff_push_subscriptions.kinds check constraint.
// Pure module — no browser or Node APIs.

export const STAFF_PUSH_KINDS = [
  { value: "order", label: "New online orders", hint: "Paid orders waiting to be packed." },
  { value: "buying_lead", label: "New buying leads", hint: "Sell Your Cards submissions and quick photo quotes." },
  { value: "offer_response", label: "Offer responses", hint: "A seller accepts, declines or counters your offer." },
  {
    value: "partner_lead",
    label: "Partner leads",
    hint: "Sellers for partner stores, partner applications and seller check-ins.",
  },
  { value: "pickup", label: "Pickup requests", hint: "Kiosk requests and yard sale lists to pull cards for." },
  { value: "photo_request", label: "Photo requests", hint: "A shopper wants a photo of a card before buying." },
  {
    value: "sorting_request",
    label: "Collection sorting",
    hint: "New sorting requests, quotes approved or declined, and card payments.",
  },
  {
    value: "trade",
    label: "Trades",
    hint: "Trades sent for review, tracking numbers, final offers answered, and payments.",
  },
  {
    value: "price_alert",
    label: "Price alerts",
    hint: "Once a day: cards in your inventory, and Magic cards overall, whose market price jumped.",
  },
  { value: "consignment", label: "Consignments", hint: "A consignor sets or changes minimum prices, so their cards can be listed." },
] as const;

export type StaffPushKind = (typeof STAFF_PUSH_KINDS)[number]["value"];

export const ALL_STAFF_PUSH_KINDS: StaffPushKind[] = STAFF_PUSH_KINDS.map((k) => k.value);

export function isStaffPushKind(value: unknown): value is StaffPushKind {
  return STAFF_PUSH_KINDS.some((k) => k.value === value);
}
