/**
 * Point of sale rules (FR-POS-01). Pure: the sell screen and the services share them.
 *
 * - Cash only: card and mobile wallets are out until documented (D-061).
 * - Online only: a sale exists only when the server has stored it. There is no offline mode.
 * - Expected cash of a shift = opening float + cash sales − cash refunds paid from that shift.
 * - Returns at the till belong to the sale's own open shift; later ones use the Returns page.
 */
import type { OrderStatus, ReturnCondition } from "@/generated/prisma/enums";
import { allocateMinor, assertStorable } from "@/lib/money";
import { canTransition } from "@/modules/orders/transitions";

/** Reserved customer for sales without a mobile number (one per business). Never a valid recipient. */
export const WALK_IN_PHONE = "WALK-IN";
export const WALK_IN_NAME = "Walk-in customer";

export const POS_CODE = /^[A-Z0-9][A-Z0-9-]{1,19}$/;
export const MAX_POS_QUANTITY = 999;
export const MAX_POS_LINES = 100;

export interface PosItem {
  variantId: string;
  sku: string;
  barcode: string | null;
  label: string;
  unitPriceMinor: number;
  taxRateBasisPoints: number;
  /** Units that can be sold at this location now; null when stock is not tracked. */
  available: number | null;
  isBundle: boolean;
}

export interface CartLine {
  item: PosItem;
  quantity: number;
}

/** The item a scanner meant: an exact barcode or SKU match, ignoring case. */
export function exactMatch(items: readonly PosItem[], query: string): PosItem | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  return items.find((i) => i.barcode?.toLowerCase() === q) ?? items.find((i) => i.sku.toLowerCase() === q) ?? null;
}

/** Why an item cannot be added to the sale, or null. */
export function cannotSellReason(item: PosItem, quantity: number): string | null {
  if (item.isBundle) return `${item.label} is a bundle. Bundles cannot be sold at the till; sell its components separately.`;
  if (quantity > MAX_POS_QUANTITY) return `At most ${MAX_POS_QUANTITY} of one item.`;
  if (item.available !== null && quantity > item.available) return item.available <= 0 ? `${item.label} is out of stock here.` : `Only ${item.available} of ${item.label} in stock here.`;
  return null;
}

/** Change to hand back, or null when the cash given does not cover the total. */
export function changeDue(totalMinor: number, tenderedMinor: number): number | null {
  return tenderedMinor >= totalMinor ? tenderedMinor - totalMinor : null;
}

export function expectedCash(openingFloatMinor: number, cashSalesMinor: number, cashRefundsMinor: number): number {
  return assertStorable(openingFloatMinor + cashSalesMinor - cashRefundsMinor, "expected cash");
}

export interface PosReturnLine {
  lineTotalMinor: number;
  ordered: number;
  alreadyReturned: number;
  quantity: number;
}

/**
 * Refund for returned units: the paid share of exactly those units. Units are paid out in order, so
 * several partial returns of one line never add up to more than was paid for it.
 */
export function posRefundMinor(lines: readonly PosReturnLine[]): number {
  let total = 0;
  for (const l of lines) {
    if (l.quantity <= 0 || l.ordered <= 0) continue;
    const perUnit = allocateMinor(l.lineTotalMinor, Array.from({ length: l.ordered }, () => 1));
    total += perUnit.slice(l.alreadyReturned, l.alreadyReturned + l.quantity).reduce((a, b) => a + b, 0);
  }
  return total;
}

/** Conditions a cashier can give returned goods: the units are in hand, so MISSING does not apply. */
export const POS_RETURN_CONDITIONS = ["RESALEABLE", "DAMAGED"] as const satisfies readonly ReturnCondition[];

/** The order-status steps of a return at the till, or null when the order cannot be returned from here. */
export function posReturnPath(from: OrderStatus, outcome: OrderStatus): OrderStatus[] | null {
  const path: OrderStatus[] = ["RETURN_REQUESTED", "RETURN_APPROVED", outcome];
  let current = from;
  for (const to of path) {
    if (!canTransition(current, to)) return null;
    current = to;
  }
  return path;
}
