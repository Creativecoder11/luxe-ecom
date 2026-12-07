/**
 * Order risk rules (PRD §7). Pure, and only from facts the shop already records. A flag asks a person
 * to look; it never blocks, holds or cancels an order.
 */

export const RISK_FLAG_KINDS = ["REPEAT_CANCELLED", "REPEAT_FAILED_DELIVERY", "SEVERAL_OPEN_ORDERS", "HIGH_VALUE", "MANUAL"] as const;
export type RiskFlagKind = (typeof RISK_FLAG_KINDS)[number];

export const RISK_FLAG_LABEL: Record<RiskFlagKind, string> = {
  REPEAT_CANCELLED: "Repeat cancellations",
  REPEAT_FAILED_DELIVERY: "Repeat failed deliveries",
  SEVERAL_OPEN_ORDERS: "Several open orders",
  HIGH_VALUE: "Unusually high value",
  MANUAL: "Flagged by staff",
};

export function riskFlagLabel(kind: string): string {
  return (RISK_FLAG_LABEL as Record<string, string>)[kind] ?? kind;
}

/** Other cancelled orders for the phone number before it is worth a look. */
export const REPEAT_CANCELLED_MIN = 2;
export const REPEAT_FAILED_MIN = 2;
/** Open orders for the phone number, this one included. */
export const SEVERAL_OPEN_MIN = 3;
/** Share of the COD limit (percent) from which an order counts as high value. */
export const HIGH_VALUE_COD_LIMIT_PERCENT = 80;
/** Without a COD limit: this many times the customer's own average, with enough earlier orders to compare. */
export const HIGH_VALUE_AVERAGE_FACTOR = 5;
export const HIGH_VALUE_MIN_EARLIER_ORDERS = 3;

export interface RiskFacts {
  totalMinor: number;
  cashOnDelivery: boolean;
  /** The shop's COD limit per order, if one is set. */
  codMaxOrderMinor: number | null;
  /** Other orders for the same phone number (this order excluded). */
  cancelledOrders: number;
  failedDeliveries: number;
  otherOpenOrders: number;
  /** Delivered orders for the same phone number. */
  deliveredOrders: number;
  deliveredTotalMinor: number;
}

export interface RiskFinding {
  kind: RiskFlagKind;
  /** The facts behind the flag, in plain words. */
  note: string;
}

export function assessOrderRisk(f: RiskFacts): RiskFinding[] {
  const findings: RiskFinding[] = [];
  if (f.cancelledOrders >= REPEAT_CANCELLED_MIN) {
    findings.push({ kind: "REPEAT_CANCELLED", note: `${f.cancelledOrders} other orders for this number were cancelled.` });
  }
  if (f.failedDeliveries >= REPEAT_FAILED_MIN) {
    findings.push({ kind: "REPEAT_FAILED_DELIVERY", note: `${f.failedDeliveries} other deliveries to this number failed.` });
  }
  if (f.otherOpenOrders + 1 >= SEVERAL_OPEN_MIN) {
    findings.push({ kind: "SEVERAL_OPEN_ORDERS", note: `${f.otherOpenOrders + 1} open orders for this number, this one included.` });
  }
  if (f.codMaxOrderMinor !== null && f.codMaxOrderMinor > 0) {
    if (f.cashOnDelivery && f.totalMinor * 100 >= f.codMaxOrderMinor * HIGH_VALUE_COD_LIMIT_PERCENT) {
      findings.push({ kind: "HIGH_VALUE", note: `Cash on Delivery total is at least ${HIGH_VALUE_COD_LIMIT_PERCENT}% of the shop's COD limit.` });
    }
  } else if (f.deliveredOrders >= HIGH_VALUE_MIN_EARLIER_ORDERS && f.totalMinor * f.deliveredOrders >= f.deliveredTotalMinor * HIGH_VALUE_AVERAGE_FACTOR && f.deliveredTotalMinor > 0) {
    findings.push({ kind: "HIGH_VALUE", note: `Total is at least ${HIGH_VALUE_AVERAGE_FACTOR} times this number's average delivered order.` });
  }
  return findings;
}
