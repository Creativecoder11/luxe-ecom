/** Pure rules for online payments. */
import type { OrderSource, OrderStatus, PaymentMethod, PaymentStatus } from "@/generated/prisma/enums";
import type { GatewayVerification } from "@/integrations/payment";

/** Not with the courier yet, so cash on delivery can still be replaced by an online payment. */
const PAYABLE_ORDER: readonly OrderStatus[] = ["PENDING_CONFIRMATION", "CONFIRMED", "PROCESSING", "PACKED"];

export const PAYABLE_ORDER_STATUSES: readonly OrderStatus[] = PAYABLE_ORDER;

export interface PayableOrder {
  source: OrderSource;
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  currency: string;
  totalMinor: number;
  hasLiveShipment: boolean;
  /** Part of the order was paid in advance (advance.rules.ts): online payments are for the whole order only. */
  hasAdvance?: boolean;
}

/** Why an order cannot be paid online now, or null. */
export function onlinePaymentError(order: PayableOrder): string | null {
  if (order.source !== "WEBSITE") return "Only orders placed on the website can be paid online.";
  if (order.paymentStatus === "PAID") return "This order is already paid.";
  if (order.status === "CANCELLED") return "This order was cancelled.";
  if (!PAYABLE_ORDER.includes(order.status) || order.hasLiveShipment) return "This order is already with the courier. Please pay on delivery.";
  if (order.paymentMethod !== "COD" || order.paymentStatus !== "COD_UNPAID") return "This order cannot be paid online.";
  if (order.hasAdvance) return "Part of this order is already paid. Please pay the rest on delivery.";
  if (order.currency !== "BDT" || order.totalMinor <= 0) return "This order cannot be paid online.";
  return null;
}

export type VerifiedOutcome =
  /** Amount, currency and order match, and the order can take the payment. */
  | { kind: "APPLY" }
  /** The customer really paid, but the order cannot use it (cancelled, shipped, already paid): staff refund it. */
  | { kind: "REFUND_NEEDED"; reason: string }
  /** The gateway's facts do not match ours: nothing is marked paid. */
  | { kind: "MISMATCH"; reason: string };

export function verifiedOutcome(
  v: GatewayVerification,
  payment: { id: string; amountMinor: number; currency: string },
  order: PayableOrder,
  referenceUsedElsewhere: boolean,
): VerifiedOutcome {
  if (v.merchantRef !== payment.id) return { kind: "MISMATCH", reason: "The gateway's reference is for another payment." };
  if (v.currency !== payment.currency) return { kind: "MISMATCH", reason: `Paid in ${v.currency ?? "an unknown currency"}, expected ${payment.currency}.` };
  if (v.amountMinor !== payment.amountMinor) return { kind: "MISMATCH", reason: "The amount paid is not the amount asked for." };
  if (!v.transactionRef) return { kind: "MISMATCH", reason: "The gateway gave no transaction reference." };
  if (referenceUsedElsewhere) return { kind: "MISMATCH", reason: "This transaction reference was already used for another payment." };
  if (order.paymentStatus === "PAID") return { kind: "REFUND_NEEDED", reason: "The order was already paid." };
  const problem = onlinePaymentError(order);
  if (problem) return { kind: "REFUND_NEEDED", reason: problem };
  if (order.totalMinor !== payment.amountMinor) return { kind: "REFUND_NEEDED", reason: "The order total changed after the payment started." };
  return { kind: "APPLY" };
}
