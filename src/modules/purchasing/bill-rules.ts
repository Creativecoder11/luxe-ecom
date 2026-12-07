/**
 * Supplier bill (accounts payable) rules. Pure. Amounts are BigInt minor units.
 *
 *   UNPAID → PARTIAL → PAID as payments are recorded; UNPAID → VOID while nothing has been paid.
 * A bill falls due on its due date, or on its bill date when no due date was agreed.
 */
import type { BillStatus } from "@/generated/prisma/enums";
import { BUSINESS_UTC_OFFSET_MS } from "@/modules/reports/definitions";

export const BILL_STATUS_LABEL: Record<BillStatus, string> = { UNPAID: "Unpaid", PARTIAL: "Partly paid", PAID: "Paid", VOID: "Void" };
export const BILL_STATUS_TONE: Record<BillStatus, "warning" | "info" | "success" | "neutral"> = { UNPAID: "warning", PARTIAL: "info", PAID: "success", VOID: "neutral" };
export const OPEN_BILL: readonly BillStatus[] = ["UNPAID", "PARTIAL"];

export const BILL_FILTERS = { open: "Open", overdue: "Overdue", paid: "Paid", void: "Void", all: "All bills" } as const;
export type BillFilter = keyof typeof BILL_FILTERS;
export function parseBillFilter(value: string | undefined): BillFilter {
  return value && value in BILL_FILTERS ? (value as BillFilter) : "open";
}

export const SUPPLIER_PAYMENT_METHODS = ["CASH", "BANK"] as const;

/** BigInt minor units as a number, for display only. */
export function minorToNumber(value: bigint): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError("amount is too large to display");
  return n;
}

/** BigInt minor units as "1250.50" for forms and CSV (two-digit currencies). */
export function minorToMajorText(value: bigint): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}

/** Today in business time (Asia/Dhaka) as yyyy-mm-dd. */
export function businessDate(now = new Date()): string {
  return new Date(now.getTime() + BUSINESS_UTC_OFFSET_MS).toISOString().slice(0, 10);
}

/** A real calendar date as a UTC midnight Date (for @db.Date columns), or null. */
export function parseIsoDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : d;
}

export function remainingMinor(bill: { amountMinor: bigint; paidMinor: bigint }): bigint {
  return bill.amountMinor - bill.paidMinor;
}

export function billStatusFor(amountMinor: bigint, paidMinor: bigint): BillStatus {
  if (paidMinor <= 0n) return "UNPAID";
  return paidMinor >= amountMinor ? "PAID" : "PARTIAL";
}

/** Why a payment cannot be recorded, or null. */
export function paymentError(bill: { status: BillStatus; amountMinor: bigint; paidMinor: bigint }, paymentMinor: bigint): string | null {
  if (!OPEN_BILL.includes(bill.status)) return bill.status === "VOID" ? "A void bill cannot be paid." : "This bill is already paid.";
  if (paymentMinor <= 0n) return "Enter an amount greater than zero.";
  if (paymentMinor > remainingMinor(bill)) return "The payment is more than the balance.";
  return null;
}

export function dueOn(bill: { billDate: Date; dueDate: Date | null }): string {
  return (bill.dueDate ?? bill.billDate).toISOString().slice(0, 10);
}

export const AGING_BUCKETS = ["notDue", "d30", "d60", "d90", "older"] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];
export const AGING_LABEL: Record<AgingBucket, string> = { notDue: "Not due", d30: "1–30 days late", d60: "31–60", d90: "61–90", older: "Over 90" };

export function daysOverdue(dueIso: string, todayIso: string): number {
  return Math.round((Date.parse(`${todayIso}T00:00:00Z`) - Date.parse(`${dueIso}T00:00:00Z`)) / 86_400_000);
}

export function agingBucket(dueIso: string, todayIso: string): AgingBucket {
  const days = daysOverdue(dueIso, todayIso);
  if (days <= 0) return "notDue";
  if (days <= 30) return "d30";
  if (days <= 60) return "d60";
  return days <= 90 ? "d90" : "older";
}

export interface OpenBill {
  supplierId: string;
  supplierName: string;
  amountMinor: bigint;
  paidMinor: bigint;
  billDate: Date;
  dueDate: Date | null;
}

export interface SupplierAging {
  supplierId: string;
  supplierName: string;
  buckets: Record<AgingBucket, bigint>;
  totalMinor: bigint;
}

/** Open balances per supplier by age, largest balance first. */
export function supplierAging(bills: readonly OpenBill[], todayIso: string): SupplierAging[] {
  const out = new Map<string, SupplierAging>();
  for (const b of bills) {
    const row = out.get(b.supplierId) ?? { supplierId: b.supplierId, supplierName: b.supplierName, buckets: { notDue: 0n, d30: 0n, d60: 0n, d90: 0n, older: 0n }, totalMinor: 0n };
    const left = remainingMinor(b);
    row.buckets[agingBucket(dueOn(b), todayIso)] += left;
    row.totalMinor += left;
    out.set(b.supplierId, row);
  }
  return [...out.values()].sort((a, b) => (a.totalMinor === b.totalMinor ? a.supplierName.localeCompare(b.supplierName) : a.totalMinor > b.totalMinor ? -1 : 1));
}

/** Billed (all non-void bills of the order, including this one) minus the value received at order cost. */
export function billedDifference(receivedMinor: bigint, billedMinor: bigint): bigint {
  return billedMinor - receivedMinor;
}
