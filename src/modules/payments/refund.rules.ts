/**
 * Refund rules (FR-PAY). Pure, so limits and transitions are unit-testable.
 *
 *   PENDING → SUCCEEDED (staff recorded the payout, or the gateway confirmed it)
 *   PENDING → FAILED / CANCELLED (the amount becomes refundable again)
 *
 * PENDING and SUCCEEDED refunds both hold their amount, so two people cannot refund the same money.
 */
import type { PaymentMethod, PaymentStatus, RefundStatus } from "@/generated/prisma/enums";

export const REFUND_STATUS_LABEL: Record<RefundStatus, string> = {
  PENDING: "To be paid out",
  SUCCEEDED: "Paid out",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
};

export const REFUND_STATUS_TONE: Record<RefundStatus, "neutral" | "warning" | "success" | "danger"> = {
  PENDING: "warning",
  SUCCEEDED: "success",
  FAILED: "danger",
  CANCELLED: "neutral",
};

export const REFUND_METHODS = ["CASH", "BANK", "GATEWAY"] as const satisfies readonly PaymentMethod[];
export type RefundMethod = (typeof REFUND_METHODS)[number];

/** Payment states in which the customer has actually paid. REFUNDED was paid too (nothing is left to refund). */
const PAID_STATUSES: ReadonlySet<PaymentStatus> = new Set(["COD_COLLECTED", "REMITTED", "PAID", "REFUNDED"]);

export function isPaid(status: PaymentStatus): boolean {
  return PAID_STATUSES.has(status);
}

export interface PaymentFact {
  id: string;
  method: PaymentMethod;
  status: PaymentStatus;
  amountMinor: number;
}

export interface RefundFact {
  paymentId: string | null;
  status: RefundStatus;
  amountMinor: number;
}

const holds = (r: RefundFact) => r.status === "PENDING" || r.status === "SUCCEEDED";
const sum = (rows: readonly { amountMinor: number }[]) => rows.reduce((n, r) => n + r.amountMinor, 0);

/** What can still be refunded of an order: everything paid minus every held refund. Never negative. */
export function orderRefundableMinor(payments: readonly PaymentFact[], refunds: readonly RefundFact[]): number {
  return Math.max(0, sum(payments.filter((p) => isPaid(p.status))) - sum(refunds.filter(holds)));
}

/** What can still be refunded of one payment, within the order's own limit. */
export function paymentRefundableMinor(payment: PaymentFact, payments: readonly PaymentFact[], refunds: readonly RefundFact[]): number {
  if (!isPaid(payment.status)) return 0;
  const own = payment.amountMinor - sum(refunds.filter((r) => holds(r) && r.paymentId === payment.id));
  return Math.max(0, Math.min(own, orderRefundableMinor(payments, refunds)));
}

/** Whether paid-out refunds cover the whole payment. Only PAID payments change state; COD ledger states stay. */
export function becomesRefunded(payment: PaymentFact, refunds: readonly RefundFact[]): boolean {
  if (payment.status !== "PAID") return false;
  return sum(refunds.filter((r) => r.status === "SUCCEEDED" && r.paymentId === payment.id)) >= payment.amountMinor;
}

/** Why a refund by this method is not possible, or null. */
export function refundMethodError(method: RefundMethod, payment: Pick<PaymentFact, "method">): string | null {
  if (method === "GATEWAY" && payment.method !== "GATEWAY") return "Only an online payment can be refunded through the gateway.";
  return null;
}

/** Bank payouts need the transfer reference. */
export function payoutReferenceError(method: PaymentMethod, reference: string): string | null {
  return method === "BANK" && !reference.trim() ? "Enter the bank transfer reference" : null;
}
