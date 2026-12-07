/** Supplier performance from purchase orders and goods receipts. Pure. */

export interface PerformanceOrder {
  status: "DRAFT" | "ORDERED" | "PARTIALLY_RECEIVED" | "RECEIVED" | "CANCELLED";
  orderedAt: Date | null;
  /** Calendar day stored as UTC midnight. */
  expectedAt: Date | null;
  items: readonly { quantityOrdered: number; quantityReceived: number }[];
  receipts: readonly { receivedAt: Date; valueMinor: number }[];
}

export interface SupplierPerformance {
  /** Placed orders (drafts and cancelled ones are left out). */
  orders: number;
  open: number;
  receivedValueMinor: number;
  unitsOrdered: number;
  unitsReceived: number;
  /** Fully received orders with an expected day, and how many of them were complete by that day. */
  dated: number;
  onTime: number;
  /** Average days from placing to the last receipt of fully received orders; null without any. */
  averageDays: number | null;
  /** Open orders past their expected day. */
  late: number;
}

const DHAKA_MS = 6 * 3_600_000;
const businessDay = (at: Date) => new Date(at.getTime() + DHAKA_MS).toISOString().slice(0, 10);

export function supplierPerformance(orders: readonly PerformanceOrder[], now = new Date()): SupplierPerformance {
  const placed = orders.filter((o) => o.status !== "DRAFT" && o.status !== "CANCELLED");
  const out: SupplierPerformance = { orders: placed.length, open: 0, receivedValueMinor: 0, unitsOrdered: 0, unitsReceived: 0, dated: 0, onTime: 0, averageDays: null, late: 0 };
  const days: number[] = [];
  for (const o of placed) {
    for (const i of o.items) {
      out.unitsOrdered += i.quantityOrdered;
      out.unitsReceived += i.quantityReceived;
    }
    for (const r of o.receipts) out.receivedValueMinor += r.valueMinor;
    const expected = o.expectedAt?.toISOString().slice(0, 10) ?? null;
    if (o.status !== "RECEIVED") {
      out.open++;
      if (expected && businessDay(now) > expected) out.late++;
      continue;
    }
    const last = o.receipts.reduce<Date | null>((m, r) => (m && m > r.receivedAt ? m : r.receivedAt), null);
    if (!last) continue;
    if (expected) {
      out.dated++;
      if (businessDay(last) <= expected) out.onTime++;
    }
    if (o.orderedAt) days.push((last.getTime() - o.orderedAt.getTime()) / 86_400_000);
  }
  if (days.length) out.averageDays = Math.round((days.reduce((n, d) => n + d, 0) / days.length) * 10) / 10;
  return out;
}
