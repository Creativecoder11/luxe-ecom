/**
 * Cash on Delivery payment lifecycle (FR-PAY-01), independent of the order status:
 *
 *   COD_UNPAID → COD_COLLECTION_PENDING (parcel shipped) → COD_COLLECTED (cash received by the
 *   rider/courier) → REMITTED (cash handed to the business); FAILED_COLLECTION when the customer
 *   did not pay; VOID when the order was cancelled.
 */
import type { OrderStatus, PaymentStatus } from "@/generated/prisma/enums";

export type PaymentOperation = "collect" | "remit" | "fail" | "reopen";

const TARGET: Record<PaymentOperation, PaymentStatus> = {
  collect: "COD_COLLECTED",
  remit: "REMITTED",
  fail: "FAILED_COLLECTION",
  reopen: "COD_COLLECTION_PENDING",
};

const ALLOWED_FROM: Record<PaymentOperation, readonly PaymentStatus[]> = {
  collect: ["COD_UNPAID", "COD_COLLECTION_PENDING", "FAILED_COLLECTION"],
  remit: ["COD_COLLECTED"],
  fail: ["COD_UNPAID", "COD_COLLECTION_PENDING"],
  reopen: ["FAILED_COLLECTION"],
};

/** Cash can only be collected once the parcel is with the courier or delivered. */
const COLLECTABLE_ORDER: ReadonlySet<OrderStatus> = new Set(["SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED", "DELIVERY_FAILED", "RETURN_REQUESTED", "RETURN_APPROVED", "PARTIALLY_RETURNED"]);

export function paymentTarget(op: PaymentOperation): PaymentStatus {
  return TARGET[op];
}

/** Why an operation is not allowed, or null when it is. */
export function paymentOperationError(op: PaymentOperation, payment: PaymentStatus, order: OrderStatus): string | null {
  if (!ALLOWED_FROM[op].includes(payment)) return `This payment is already "${payment}"; that change is not allowed.`;
  if ((op === "collect" || op === "fail" || op === "reopen") && !COLLECTABLE_ORDER.has(order)) {
    return "Cash can only be recorded after the order has shipped.";
  }
  return null;
}

export function availablePaymentOperations(payment: PaymentStatus, order: OrderStatus): PaymentOperation[] {
  return (Object.keys(TARGET) as PaymentOperation[]).filter((op) => paymentOperationError(op, payment, order) === null);
}

/**
 * COD outstanding: cash that is out in the field (parcel with the courier, or collected by the
 * rider but not yet handed over). Unpaid orders that have not shipped are not money owed yet.
 */
export const OUTSTANDING_PAYMENT: readonly PaymentStatus[] = ["COD_COLLECTION_PENDING", "COD_COLLECTED"];
