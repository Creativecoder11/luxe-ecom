/** Distribution rules (Gate 10). Pure: no database, no server-only. */
import type { CommissionStatus, OrderStatus } from "@/generated/prisma/enums";
import { percentOfMinor } from "@/lib/money";

export type Tone = "neutral" | "primary" | "success" | "warning" | "danger" | "info";

/** ISO weekday numbers (Monday = 1), in the order of the Bangladesh week (Saturday first). */
export const WEEKDAYS: readonly { value: number; label: string }[] = [
  { value: 6, label: "Sat" },
  { value: 7, label: "Sun" },
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
];

export function weekdayList(days: readonly number[]): string {
  return WEEKDAYS.filter((d) => days.includes(d.value)).map((d) => d.label).join(", ");
}

/** ISO weekday (Monday = 1 … Sunday = 7) of a business date "YYYY-MM-DD". */
export function isoWeekday(dateKey: string): number {
  return new Date(`${dateKey}T00:00:00Z`).getUTCDay() || 7;
}

export const COMMISSION_STATUS_LABEL: Record<CommissionStatus, string> = { ACCRUED: "Accrued", APPROVED: "Approved", PAID: "Paid", REVERSED: "Reversed" };
export const COMMISSION_STATUS_TONE: Record<CommissionStatus, Tone> = { ACCRUED: "warning", APPROVED: "info", PAID: "success", REVERSED: "danger" };

const COMMISSION_TRANSITIONS: Readonly<Record<CommissionStatus, readonly CommissionStatus[]>> = {
  ACCRUED: ["APPROVED", "REVERSED"],
  APPROVED: ["PAID", "REVERSED"],
  // A paid commission whose order came back: the amount is to be recovered from the rep.
  PAID: ["REVERSED"],
  REVERSED: [],
};

export function canMoveCommission(from: CommissionStatus, to: CommissionStatus): boolean {
  return COMMISSION_TRANSITIONS[from].includes(to);
}

/** Orders whose commission is always reversed. */
export const COMMISSION_LOST: readonly OrderStatus[] = ["CANCELLED", "RETURNED"];
/** Orders whose commission staff may reverse by hand, with a reason. */
export const COMMISSION_REVERSIBLE: readonly OrderStatus[] = ["CANCELLED", "RETURNED", "PARTIALLY_RETURNED"];
/** Orders whose commission may be approved and paid. */
export const COMMISSION_APPROVABLE: readonly OrderStatus[] = ["DELIVERED", "PARTIALLY_RETURNED"];

/** Commission base: goods after discount, without VAT, delivery or COD fees. Never negative. */
export function commissionBase(o: { subtotalMinor: number; discountMinor: number; taxMinor: number; pricesIncludeTax: boolean }): number {
  return Math.max(0, o.subtotalMinor - o.discountMinor - (o.pricesIncludeTax ? o.taxMinor : 0));
}

export interface CommissionLine {
  lineTotalMinor: number;
  quantity: number;
  /** Units of completed returns that gave the customer money or credit back. */
  returned: number;
}

/**
 * Base after partial returns: the same share of the order's base as the value of the goods the
 * customer kept. Worked out from the order each time, so running it again changes nothing.
 */
export function commissionBaseAfterReturns(baseMinor: number, lines: readonly CommissionLine[]): number {
  if (!lines.some((l) => l.returned > 0)) return baseMinor;
  // Scaled, so unit shares of a line that does not divide evenly are not lost.
  const scale = BigInt(1_000_000);
  let total = BigInt(0);
  let kept = BigInt(0);
  for (const l of lines) {
    if (l.quantity <= 0) continue;
    const value = BigInt(l.lineTotalMinor) * scale;
    const left = Math.max(0, l.quantity - l.returned);
    total += value;
    kept += (value * BigInt(left)) / BigInt(l.quantity);
  }
  if (total <= BigInt(0)) return lines.every((l) => l.returned >= l.quantity) ? 0 : baseMinor;
  // Half up; base and value are never negative.
  return Number((BigInt(baseMinor) * kept * BigInt(2) + total) / (total * BigInt(2)));
}

export function commissionAmount(baseMinor: number, basisPoints: number): number {
  return percentOfMinor(baseMinor, basisPoints);
}

/** "2.5" → 250 basis points, or null when it is not 0–100 with at most two decimals. */
export function percentToBasisPoints(text: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bp <= 10_000 ? bp : null;
}

export function basisPointsToPercent(bp: number): string {
  return String(bp / 100);
}
