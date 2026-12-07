/**
 * Stock transfer rules (Gate 9). Pure.
 *
 *   DRAFT → IN_TRANSIT (stock left the source) → RECEIVED (stock entered the destination)
 *   DRAFT → CANCELLED. Once dispatched a transfer can only be received.
 *
 * A receipt may be smaller than what was sent. Every missing unit needs an explicit choice and a
 * reason: back on the source warehouse's shelf, or recorded as lost. Nothing is assumed.
 */
import type { TransferStatus } from "@/generated/prisma/enums";

export const TRANSFER_STATUS_LABEL: Record<TransferStatus, string> = {
  DRAFT: "Draft",
  IN_TRANSIT: "In transit",
  RECEIVED: "Received",
  CANCELLED: "Cancelled",
};

export const TRANSFER_STATUS_TONE: Record<TransferStatus, "neutral" | "info" | "success" | "danger"> = {
  DRAFT: "neutral",
  IN_TRANSIT: "info",
  RECEIVED: "success",
  CANCELLED: "danger",
};

export const TRANSFER_STATUSES = Object.keys(TRANSFER_STATUS_LABEL) as TransferStatus[];

export const TRANSFER_TRANSITIONS: Readonly<Record<TransferStatus, readonly TransferStatus[]>> = {
  DRAFT: ["IN_TRANSIT", "CANCELLED"],
  IN_TRANSIT: ["RECEIVED"],
  RECEIVED: [],
  CANCELLED: [],
};

export function canTransferTransition(from: TransferStatus, to: TransferStatus): boolean {
  return TRANSFER_TRANSITIONS[from].includes(to);
}

export const SHORTAGE_ACTIONS = ["RETURN", "LOST"] as const;
export type ShortageAction = (typeof SHORTAGE_ACTIONS)[number];

export const SHORTAGE_LABEL: Record<ShortageAction, string> = {
  RETURN: "Return to the source warehouse",
  LOST: "Record as lost",
};

export interface SentItem {
  id: string;
  quantity: number;
}

export interface ReceivedLine {
  itemId: string;
  receivedQty: number;
  shortage: ShortageAction | "";
}

export interface ReceiptPlanLine {
  itemId: string;
  received: number;
  returnedToSource: number;
  lost: number;
}

/** Splits every sent unit into received, returned to source or lost. Field errors are keyed by item id. */
export function planReceipt(sent: readonly SentItem[], input: readonly ReceivedLine[], reason: string): { lines: ReceiptPlanLine[]; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const byId = new Map(input.map((l) => [l.itemId, l]));
  if (byId.size !== input.length || input.some((l) => !sent.some((s) => s.id === l.itemId))) errors.lines = "The items do not match this transfer. Reload the page.";
  const lines: ReceiptPlanLine[] = [];
  for (const item of sent) {
    const line = byId.get(item.id);
    if (!line) {
      errors[`qty.${item.id}`] = "Enter the received quantity";
      continue;
    }
    if (!Number.isInteger(line.receivedQty) || line.receivedQty < 0) {
      errors[`qty.${item.id}`] = "Enter a whole number";
      continue;
    }
    if (line.receivedQty > item.quantity) {
      errors[`qty.${item.id}`] = `Only ${item.quantity} sent`;
      continue;
    }
    const missing = item.quantity - line.receivedQty;
    if (missing > 0 && !line.shortage) errors[`shortage.${item.id}`] = `Choose what happened to ${missing} missing`;
    lines.push({
      itemId: item.id,
      received: line.receivedQty,
      returnedToSource: line.shortage === "RETURN" ? missing : 0,
      lost: line.shortage === "LOST" ? missing : 0,
    });
  }
  if (lines.some((l) => l.returnedToSource + l.lost > 0) && reason.trim().length < 3) errors.reason = "Explain the shortage";
  return { lines, errors };
}

/*
 * Batch and serial records of a transfer. There is no table for the records on the road, so:
 *
 *   - At dispatch staff choose the records. Each chosen record is set to quantity 0 (a partly chosen batch
 *     is split first): like the stock itself, it then belongs to no warehouse's stock. Quantity 0 without an
 *     order means "in transit" and nothing else; such a record cannot be linked to an order or removed.
 *   - The chosen records and quantities are written to the audit log in the same transaction. Receipt reads
 *     them back from there: the log is append-only (database trigger), so it is safe as the only copy.
 *   - At receipt the records get their quantity back, in the destination (arrived) or the source (returned).
 *     Lost units are taken off; a record with nothing left is deleted. Both are audited.
 *
 * At every moment the recorded units of a warehouse therefore never grow beyond what is on hand because of
 * a transfer. Moving the records at dispatch would make them available where they are not yet, and choosing
 * only at receipt would let a unit that is on the road be linked to an order.
 */
export interface TransferPick {
  itemId: string;
  recordId: string;
  quantity: number;
}

export interface PickableRecord {
  id: string;
  variantId: string;
  /** Units in the source warehouse that are not linked to an order. */
  quantity: number;
  serialNo: string | null;
}

/** At most this many records in one transfer, so dispatch stays a short transaction. */
export const MAX_TRANSFER_PICKS = 1000;

/** Field errors (`records.<itemId>`, or `records`) unless the picks cover every tracked item exactly. */
export function checkPicks(
  items: readonly { id: string; variantId: string; quantity: number; tracked: boolean }[],
  records: readonly PickableRecord[],
  picks: readonly TransferPick[],
): Record<string, string> {
  const errors: Record<string, string> = {};
  const byId = new Map(records.map((r) => [r.id, r]));
  if (new Set(picks.map((p) => p.recordId)).size !== picks.length) errors.records = "Each record can be chosen once. Reload the page.";
  if (picks.some((p) => !items.some((i) => i.id === p.itemId && i.tracked))) errors.records = "The chosen records do not match this transfer. Reload the page.";
  for (const item of items) {
    if (!item.tracked) continue;
    const mine = picks.filter((p) => p.itemId === item.id);
    const key = `records.${item.id}`;
    const total = mine.reduce((n, p) => n + p.quantity, 0);
    if (mine.some((p) => !Number.isInteger(p.quantity) || p.quantity < 1)) errors[key] = "Enter whole units";
    else if (mine.some((p) => byId.get(p.recordId)?.variantId !== item.variantId)) errors[key] = "A chosen record is no longer in this warehouse. Reload the page.";
    else if (mine.some((p) => p.quantity > byId.get(p.recordId)!.quantity)) errors[key] = "More units chosen than a record holds";
    else if (total !== item.quantity) errors[key] = `Choose ${item.quantity} unit${item.quantity === 1 ? "" : "s"}; ${total} chosen`;
  }
  return errors;
}

export interface RecordReceipt {
  recordId: string;
  received: number;
  returnedToSource: number;
  lost: number;
}

/**
 * What happens to each record of one item, following its receipt line. When only part arrived, the units
 * that arrived per record must be given (unless a single record leaves no choice) and add up to the line.
 */
export function planRecordReceipt(picks: readonly TransferPick[], line: ReceiptPlanLine, arrivals: ReadonlyMap<string, number>): { records: RecordReceipt[]; error: string | null } {
  if (picks.length === 0) return { records: [], error: null };
  const sent = picks.reduce((n, p) => n + p.quantity, 0);
  const single = picks.length === 1;
  const records = picks.map((p): RecordReceipt => {
    const received = line.received === sent ? p.quantity : line.received === 0 ? 0 : single ? line.received : (arrivals.get(p.recordId) ?? 0);
    const missing = p.quantity - received;
    return { recordId: p.recordId, received, returnedToSource: line.returnedToSource > 0 ? missing : 0, lost: line.returnedToSource > 0 ? 0 : missing };
  });
  if (records.some((r, i) => !Number.isInteger(r.received) || r.received < 0 || r.received > picks[i]!.quantity)) return { records, error: "More units arrived than a record was sent with" };
  const total = records.reduce((n, r) => n + r.received, 0);
  if (total !== line.received) return { records, error: `Choose the ${line.received} unit${line.received === 1 ? "" : "s"} that arrived; ${total} chosen` };
  return { records, error: null };
}

export const WAREHOUSE_CODE = /^[A-Z0-9][A-Z0-9-]{1,19}$/;

export interface WarehouseUse {
  isDefault: boolean;
  unitsOnHand: number;
  unitsReserved: number;
  openTransfers: number;
  activeLocations: number;
  openPurchaseOrders: number;
  openWorkOrders: number;
}

/** Why a warehouse cannot be deactivated, or null when it can. */
export function deactivationBlockedReason(use: WarehouseUse): string | null {
  if (use.isDefault) return "The default warehouse cannot be deactivated: the online store sells from it.";
  if (use.unitsOnHand > 0 || use.unitsReserved > 0) return "This warehouse still holds stock. Transfer the stock out first.";
  if (use.openTransfers > 0) return "This warehouse has open transfers. Receive or cancel them first.";
  if (use.activeLocations > 0) return "A retail location sells from this warehouse. Change or deactivate the location first.";
  if (use.openPurchaseOrders > 0) return "Purchase orders are still due into this warehouse.";
  if (use.openWorkOrders > 0) return "Open work orders use this warehouse.";
  return null;
}
