import type { Order } from "../types";

/**
 * A local pickup order: placed online, picked up and paid for in person
 * (Venmo or cash), so it has no shipping method
 * (supabase/migrations/20261211050000_local_pickup_checkout.sql). Staff mark
 * it paid, then picked up, on the Orders page; it never ships.
 */
export function isLocalPickupOrder(order: Pick<Order, "channel" | "shippingMethod">): boolean {
  return order.channel === "online" && !order.shippingMethod;
}

/** How a pickup order was paid in person. */
export type PickupPaymentMethod = "venmo" | "cash";

export const PICKUP_PAYMENT_LABELS: Record<PickupPaymentMethod, string> = {
  venmo: "Venmo",
  cash: "cash",
};
