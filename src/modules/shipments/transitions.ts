/**
 * Shipment state machine (SRS §9, FR-CUR-01). Pure: the shipment service applies the effects.
 *
 *   NOT_BOOKED → BOOKED → PICKED_UP → IN_TRANSIT → OUT_FOR_DELIVERY → DELIVERED
 *   manual couriers may skip forward (a rider often reports "delivered" straight after pickup)
 *   any active status → FAILED → OUT_FOR_DELIVERY (re-attempt) or RTO_INITIATED → RETURNED_TO_ORIGIN
 *   any active status → EXCEPTION → back to the status it came from (or onward from there)
 *
 * Once an order has a live shipment, the order's delivery statuses follow these events (D-052).
 */
import type { OrderStatus, ShipmentStatus, TrackingExceptionKind } from "@/generated/prisma/enums";

const NEXT: Readonly<Record<ShipmentStatus, readonly ShipmentStatus[]>> = {
  NOT_BOOKED: ["BOOKED"],
  BOOKED: ["PICKED_UP", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "FAILED", "EXCEPTION"],
  PICKED_UP: ["IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "FAILED", "EXCEPTION"],
  IN_TRANSIT: ["OUT_FOR_DELIVERY", "DELIVERED", "FAILED", "EXCEPTION"],
  OUT_FOR_DELIVERY: ["DELIVERED", "FAILED", "EXCEPTION"],
  FAILED: ["OUT_FOR_DELIVERY", "RTO_INITIATED", "RETURNED_TO_ORIGIN", "EXCEPTION"],
  RTO_INITIATED: ["RETURNED_TO_ORIGIN", "EXCEPTION"],
  // EXCEPTION resumes from the status it interrupted (see nextShipmentStatuses).
  EXCEPTION: [],
  DELIVERED: [],
  RETURNED_TO_ORIGIN: [],
};

export const SHIPMENT_STATUSES = Object.keys(NEXT) as ShipmentStatus[];

/** Final statuses: nothing more can be recorded. */
export function isTerminalShipment(status: ShipmentStatus): boolean {
  return status === "DELIVERED" || status === "RETURNED_TO_ORIGIN";
}

/** Statuses the next tracking event may move to. `resume` is the status before an EXCEPTION. */
export function nextShipmentStatuses(from: ShipmentStatus, resume: ShipmentStatus | null): ShipmentStatus[] {
  if (from === "EXCEPTION") {
    if (!resume || resume === "EXCEPTION") return [];
    return [resume, ...NEXT[resume].filter((s) => s !== "EXCEPTION")];
  }
  return [...NEXT[from]];
}

export function canShipmentTransition(from: ShipmentStatus, to: ShipmentStatus, resume: ShipmentStatus | null): boolean {
  return nextShipmentStatuses(from, resume).includes(to);
}

/** The order status a shipment status means, or null when the order does not change. */
export function orderStatusForShipment(status: ShipmentStatus): OrderStatus | null {
  switch (status) {
    case "BOOKED":
    case "PICKED_UP":
    case "IN_TRANSIT":
      return "SHIPPED";
    case "OUT_FOR_DELIVERY":
      return "OUT_FOR_DELIVERY";
    case "DELIVERED":
      return "DELIVERED";
    case "FAILED":
      return "DELIVERY_FAILED";
    case "RETURNED_TO_ORIGIN":
      return "RETURNED";
    default:
      return null; // NOT_BOOKED, RTO_INITIATED, EXCEPTION: the order stays where it is
  }
}

/** Order statuses that come from shipment events once a live shipment exists (D-052). */
export const SHIPMENT_DRIVEN_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set(["OUT_FOR_DELIVERY", "DELIVERED", "DELIVERY_FAILED", "RETURNED"]);

/** The shipment event an order-page status change stands for (staff using the order page). */
export function shipmentStatusForOrder(to: OrderStatus): ShipmentStatus | null {
  switch (to) {
    case "OUT_FOR_DELIVERY":
      return "OUT_FOR_DELIVERY";
    case "DELIVERED":
      return "DELIVERED";
    case "DELIVERY_FAILED":
      return "FAILED";
    case "RETURNED":
      return "RETURNED_TO_ORIGIN";
    default:
      return null;
  }
}

/** Exception opened automatically by a status, for staff review (never an automatic cancel or refund). */
export function exceptionForShipmentStatus(status: ShipmentStatus): TrackingExceptionKind | null {
  if (status === "FAILED") return "DELIVERY_FAILED";
  if (status === "RTO_INITIATED" || status === "RETURNED_TO_ORIGIN") return "RETURNED_TO_ORIGIN";
  return null;
}

/** Shipment timestamp column first set when a status is reached. */
export function shipmentTimestampFor(status: ShipmentStatus): "pickedUpAt" | "deliveredAt" | "returnedAt" | null {
  if (status === "PICKED_UP") return "pickedUpAt";
  if (status === "DELIVERED") return "deliveredAt";
  if (status === "RETURNED_TO_ORIGIN") return "returnedAt";
  return null;
}

/** Shipments still with the courier: watched for stuck or missing updates. */
export const WATCHED_SHIPMENT_STATUSES: readonly ShipmentStatus[] = ["BOOKED", "PICKED_UP", "IN_TRANSIT", "OUT_FOR_DELIVERY", "FAILED", "RTO_INITIATED", "EXCEPTION"];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * STUCK when a shipment with the courier had no tracking update for `days` days; MISSING_UPDATE
 * when it never got one after booking. Null when it is fine (or finished).
 */
export function stuckExceptionKind(
  shipment: { status: ShipmentStatus; lastEventAt: Date | null; bookedAt: Date | null },
  now: Date,
  days: number,
): "STUCK" | "MISSING_UPDATE" | null {
  if (!WATCHED_SHIPMENT_STATUSES.includes(shipment.status)) return null;
  const last = shipment.lastEventAt ?? shipment.bookedAt;
  if (!last) return null;
  if (now.getTime() - last.getTime() < days * DAY_MS) return null;
  return shipment.status === "BOOKED" ? "MISSING_UPDATE" : "STUCK";
}

/** Exceptions a new tracking update settles on its own (the shipment is moving again). */
export const AUTO_RESOLVED_BY_UPDATE: readonly TrackingExceptionKind[] = ["STUCK", "MISSING_UPDATE"];
