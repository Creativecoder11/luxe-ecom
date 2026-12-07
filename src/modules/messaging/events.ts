/**
 * Which outbox events tell the customer something (WP6.3). Pure.
 * Each event maps to at most one message; the dispatch dedup key (outbox event + message event +
 * channel) makes re-processing an event a no-op.
 */
import { formatMoney } from "@/lib/money";
import { SHIPMENT_STATUS_CUSTOMER_LABEL } from "@/modules/shipments/labels";
import type { MessageEventKey } from "./templates";

export interface MessageIntent {
  event: MessageEventKey;
  orderId: string;
  extra: Record<string, string>;
}

/** Customer wording for return decisions. */
export const RETURN_STATUS_CUSTOMER_LABEL: Record<string, string> = {
  APPROVED: "approved: please hand the item to the courier or bring it to us",
  REJECTED: "not accepted: we will contact you with the reason",
  RECEIVED: "received: we are checking the item",
  COMPLETED: "completed",
};

type Payload = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : null);

export function messageIntentFor(type: string, payload: unknown): MessageIntent | null {
  const p = (payload && typeof payload === "object" ? payload : {}) as Payload;
  const orderId = str(p.orderId);
  if (!orderId) return null;
  switch (type) {
    case "order.placed":
      return { event: "order.placed", orderId, extra: {} };
    case "order.status_changed": {
      const to = str(p.to);
      if (to === "CONFIRMED") return { event: "order.confirmed", orderId, extra: {} };
      if (to === "SHIPPED") return { event: "order.shipped", orderId, extra: {} };
      if (to === "DELIVERED") return { event: "order.delivered", orderId, extra: {} };
      return null;
    }
    case "shipment.status_changed": {
      const to = str(p.to);
      // Booking and delivery are already told through order.shipped / order.delivered.
      if (to === "EXCEPTION" || to === "FAILED") return { event: "shipment.exception", orderId, extra: { shipmentStatus: SHIPMENT_STATUS_CUSTOMER_LABEL[to] ?? to } };
      return null;
    }
    case "return.status_changed": {
      const to = str(p.to);
      const label = to ? RETURN_STATUS_CUSTOMER_LABEL[to] : undefined;
      if (!label) return null;
      return { event: "return.status_changed", orderId, extra: { returnNumber: str(p.number) ?? "", returnStatus: label } };
    }
    case "payment.received":
    case "payment.refunded": {
      if (typeof p.amountMinor !== "number" || !Number.isSafeInteger(p.amountMinor) || p.amountMinor <= 0) return null;
      return { event: type, orderId, extra: { paymentAmount: formatMoney(p.amountMinor, str(p.currency) ?? undefined) } };
    }
    default:
      return null;
  }
}
