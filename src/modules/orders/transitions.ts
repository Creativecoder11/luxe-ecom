/**
 * Order state machine (SRS §9, FR-ORD-03). Pure: the workflow service applies the effects.
 *
 *   PENDING_CONFIRMATION → CONFIRMED → PROCESSING → PACKED → SHIPPED → OUT_FOR_DELIVERY → DELIVERED
 *   any pre-shipment state → CANCELLED                 (releases reserved stock, voids COD)
 *   SHIPPED / OUT_FOR_DELIVERY → DELIVERY_FAILED → OUT_FOR_DELIVERY (re-attempt) or RETURNED (RTO)
 *   DELIVERED → RETURN_REQUESTED → RETURN_APPROVED → RETURNED / PARTIALLY_RETURNED
 *
 * Return states are driven only by the returns service, never by a plain status change, so a
 * return always has items, an inspection and a restock decision behind it.
 */
import type { OrderStatus, PaymentStatus } from "@/generated/prisma/enums";

export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  DRAFT: ["PENDING_CONFIRMATION", "CANCELLED"],
  PENDING_CONFIRMATION: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["PROCESSING", "CANCELLED"],
  PROCESSING: ["PACKED", "CANCELLED"],
  PACKED: ["SHIPPED", "CANCELLED"],
  SHIPPED: ["OUT_FOR_DELIVERY", "DELIVERED", "DELIVERY_FAILED"],
  OUT_FOR_DELIVERY: ["DELIVERED", "DELIVERY_FAILED"],
  DELIVERY_FAILED: ["OUT_FOR_DELIVERY", "RETURNED"],
  DELIVERED: ["RETURN_REQUESTED"],
  // Rejecting a return puts the order back where it was (delivered, or partially returned before).
  RETURN_REQUESTED: ["RETURN_APPROVED", "DELIVERED", "PARTIALLY_RETURNED"],
  RETURN_APPROVED: ["RETURNED", "PARTIALLY_RETURNED"],
  RETURNED: [],
  PARTIALLY_RETURNED: ["RETURN_REQUESTED"],
  CANCELLED: [],
};

/** Statuses only the returns service may set (they need return items and an inspection). */
export const RETURN_DRIVEN: ReadonlySet<OrderStatus> = new Set(["RETURN_REQUESTED", "RETURN_APPROVED", "PARTIALLY_RETURNED"]);

/** RETURNED is return-driven except as the end of a failed delivery (return to origin). */
function isReturnDriven(from: OrderStatus, to: OrderStatus): boolean {
  if (RETURN_DRIVEN.has(to)) return true;
  if (to === "RETURNED") return from !== "DELIVERY_FAILED";
  if (from === "RETURN_REQUESTED" && to === "DELIVERED") return true; // a rejected return
  return false;
}

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

/** Next statuses a staff member can choose directly on the order page. */
export function staffTransitionsFrom(from: OrderStatus): OrderStatus[] {
  return ORDER_TRANSITIONS[from].filter((to) => !isReturnDriven(from, to));
}

export function isStaffTransition(from: OrderStatus, to: OrderStatus): boolean {
  return canTransition(from, to) && !isReturnDriven(from, to);
}

/** Statuses before the parcel leaves: stock is still reserved and the order can be cancelled. */
export const PRE_SHIPMENT: ReadonlySet<OrderStatus> = new Set(["DRAFT", "PENDING_CONFIRMATION", "CONFIRMED", "PROCESSING", "PACKED"]);

/** A customer may cancel on their own only before staff confirm the order. */
export function customerCanCancel(status: OrderStatus): boolean {
  return status === "PENDING_CONFIRMATION";
}

export type StockEffect =
  /** Reserved units go back to available (RELEASE). */
  | "release"
  /** Reserved units leave the warehouse (SALE: on-hand and reserved both decrease). */
  | "consume"
  /** A failed delivery came back to the warehouse: sold units return to on-hand (RETURN_RESTOCK). */
  | "restock_all"
  | null;

export function stockEffect(from: OrderStatus, to: OrderStatus): StockEffect {
  if (to === "CANCELLED") return "release";
  if (to === "SHIPPED" && from === "PACKED") return "consume";
  if (to === "RETURNED" && from === "DELIVERY_FAILED") return "restock_all";
  return null;
}

/**
 * Automatic COD payment changes caused by an order change. Collection itself is always recorded
 * separately (payments service): delivery never implies the cash was collected (MVP criterion 6).
 */
export function paymentEffect(to: OrderStatus, current: PaymentStatus): PaymentStatus | null {
  const open = current === "COD_UNPAID" || current === "COD_COLLECTION_PENDING";
  // An online payment that never completed is void with the order. A PAID one is never voided: it needs a refund.
  const unpaidOnline = current === "INITIATED" || current === "PENDING" || current === "FAILED";
  if (to === "CANCELLED" && (open || unpaidOnline)) return "VOID";
  if (to === "SHIPPED" && current === "COD_UNPAID") return "COD_COLLECTION_PENDING";
  if (to === "RETURNED" && open) return "FAILED_COLLECTION";
  return null;
}

/** Order timestamp columns set when a status is first reached. */
export function timestampFor(to: OrderStatus): "confirmedAt" | "shippedAt" | "deliveredAt" | "cancelledAt" | null {
  if (to === "CONFIRMED") return "confirmedAt";
  if (to === "SHIPPED") return "shippedAt";
  if (to === "DELIVERED") return "deliveredAt";
  if (to === "CANCELLED") return "cancelledAt";
  return null;
}

/** Shipping requires a courier and tracking code (manual courier booking, Gate 4/6). */
export function requiresTracking(to: OrderStatus): boolean {
  return to === "SHIPPED";
}
