/**
 * Return (RMA) rules. Pure, so quantities, refunds and outcomes are unit-tested.
 *
 *   REQUESTED → APPROVED → RECEIVED → COMPLETED, or REQUESTED → REJECTED.
 *   APPROVED may complete directly when the parcel was received at the counter.
 */
import type { OrderStatus, ReturnCondition, ReturnStatus } from "@/generated/prisma/enums";
import { allocateMinor } from "@/lib/money";

export const RETURN_TRANSITIONS: Readonly<Record<ReturnStatus, readonly ReturnStatus[]>> = {
  REQUESTED: ["APPROVED", "REJECTED"],
  APPROVED: ["RECEIVED", "COMPLETED"],
  RECEIVED: ["COMPLETED"],
  REJECTED: [],
  COMPLETED: [],
};

export function canReturnTransition(from: ReturnStatus, to: ReturnStatus): boolean {
  return RETURN_TRANSITIONS[from].includes(to);
}

/** Order statuses from which a new return may be opened. */
export const RETURNABLE_ORDER: ReadonlySet<OrderStatus> = new Set(["DELIVERED", "PARTIALLY_RETURNED"]);

/** Open returns hold their quantities so the same units cannot be returned twice. */
export const OPEN_RETURN: readonly ReturnStatus[] = ["REQUESTED", "APPROVED", "RECEIVED"];

export interface ReturnableLine {
  orderItemId: string;
  ordered: number;
  /** Units in other open or completed returns (rejected returns release their units). */
  alreadyReturned: number;
}

export interface RequestedLine {
  orderItemId: string;
  quantity: number;
}

export function returnableQuantity(line: ReturnableLine): number {
  return Math.max(0, line.ordered - line.alreadyReturned);
}

/** Field errors keyed by order item id; empty when the request is valid. */
export function validateReturnLines(lines: readonly ReturnableLine[], requested: readonly RequestedLine[]): Record<string, string> {
  const errors: Record<string, string> = {};
  const byId = new Map(lines.map((l) => [l.orderItemId, l]));
  const chosen = requested.filter((r) => r.quantity !== 0);
  if (chosen.length === 0) errors._ = "Choose at least one item to return.";
  const seen = new Set<string>();
  for (const r of chosen) {
    const line = byId.get(r.orderItemId);
    if (!line) {
      errors[r.orderItemId] = "This item is not part of the order.";
      continue;
    }
    if (seen.has(r.orderItemId)) errors[r.orderItemId] = "Each item can appear only once.";
    seen.add(r.orderItemId);
    if (!Number.isInteger(r.quantity) || r.quantity < 1) errors[r.orderItemId] = "Enter a whole number of units.";
    else if (r.quantity > returnableQuantity(line)) errors[r.orderItemId] = `At most ${returnableQuantity(line)} can be returned.`;
  }
  return errors;
}

export interface RefundLine {
  /** What the customer paid for the whole order line (after discount, incl. VAT when inclusive). */
  lineTotalMinor: number;
  orderedQuantity: number;
  returnedQuantity: number;
}

/**
 * Suggested refund: the paid share of the returned units, per line, so rounding never refunds
 * more than was paid for the line. Delivery and COD fees are not refunded automatically.
 */
export function suggestedRefundMinor(lines: readonly RefundLine[]): number {
  let total = 0;
  for (const l of lines) {
    if (l.returnedQuantity <= 0 || l.orderedQuantity <= 0) continue;
    const perUnit = allocateMinor(l.lineTotalMinor, Array.from({ length: l.orderedQuantity }, () => 1));
    total += perUnit.slice(0, Math.min(l.returnedQuantity, l.orderedQuantity)).reduce((a, b) => a + b, 0);
  }
  return total;
}

/** Only units inspected as resaleable go back into sellable stock (MVP criterion 7). */
export function shouldRestock(condition: ReturnCondition | null | undefined): boolean {
  return condition === "RESALEABLE";
}

/** Order status after a completed return: everything sent back → RETURNED, otherwise PARTIALLY_RETURNED. */
export function orderStatusAfterReturn(lines: readonly { ordered: number; returnedTotal: number }[]): OrderStatus {
  const all = lines.length > 0 && lines.every((l) => l.returnedTotal >= l.ordered);
  return all ? "RETURNED" : "PARTIALLY_RETURNED";
}

/** Whether the customer is still inside the return window (whole days after delivery). */
export function withinReturnWindow(deliveredAt: Date | null, windowDays: number, now = new Date()): boolean {
  if (!deliveredAt || windowDays <= 0) return false;
  return now.getTime() - deliveredAt.getTime() <= windowDays * 86_400_000;
}
