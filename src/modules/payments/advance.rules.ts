/**
 * Advance (partial) payments on Cash on Delivery orders (PRD §12). Pure.
 *
 * Staff record cash or a bank transfer received before shipping. It is stored as its own PAID payment and the
 * COD payment is lowered by the same amount, so the courier collects the rest. COD orders only; taken by
 * Store admins and Order agents (`payments.advance`, D-074). Off until the owner sets ADVANCE_PAYMENTS_ENABLED=true.
 */
import type { OrderStatus, PaymentMethod, PaymentStatus } from "@/generated/prisma/enums";

export const ADVANCE_METHODS = ["CASH", "BANK"] as const satisfies readonly PaymentMethod[];
export type AdvanceMethod = (typeof ADVANCE_METHODS)[number];
export const ADVANCE_METHOD_LABEL: Record<AdvanceMethod, string> = { CASH: "Cash", BANK: "Bank or mobile transfer" };

export interface AdvanceConfig {
  enabled: boolean;
  /** Largest share of the order total that advances may cover. */
  maxPercent: number;
}

/** Invalid settings never switch the feature on and never widen the limit. */
export function readAdvanceConfig(env: Readonly<Record<string, string | undefined>>): AdvanceConfig {
  const raw = env.ADVANCE_PAYMENT_MAX_PERCENT?.trim();
  const percent = raw && /^\d{1,2}$/.test(raw) ? Number(raw) : raw ? 0 : 90;
  return { enabled: env.ADVANCE_PAYMENTS_ENABLED === "true" && percent >= 1, maxPercent: percent };
}

export interface AdvancePayment {
  id: string;
  method: PaymentMethod;
  status: PaymentStatus;
  amountMinor: number;
}

export function isAdvance(p: Pick<AdvancePayment, "method" | "status">, orderPaymentMethod: PaymentMethod): boolean {
  return orderPaymentMethod === "COD" && (p.method === "CASH" || p.method === "BANK") && (p.status === "PAID" || p.status === "REFUNDED");
}

export function advancesPaidMinor(payments: readonly AdvancePayment[], orderPaymentMethod: PaymentMethod): number {
  return payments.filter((p) => isAdvance(p, orderPaymentMethod) && p.status === "PAID").reduce((n, p) => n + p.amountMinor, 0);
}

const BEFORE_SHIPPING: ReadonlySet<OrderStatus> = new Set(["PENDING_CONFIRMATION", "CONFIRMED", "PROCESSING", "PACKED"]);

export interface AdvanceOrder {
  status: OrderStatus;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  totalMinor: number;
  /** Newest first: the first one is the COD payment. */
  payments: readonly AdvancePayment[];
  hasLiveShipment: boolean;
}

/** Why no advance can be taken now, or null. */
export function advanceBlockedReason(order: AdvanceOrder, config: AdvanceConfig): string | null {
  if (!config.enabled) return "Advance payments are switched off.";
  if (order.paymentMethod !== "COD") return "Only Cash on Delivery orders take an advance.";
  if (!BEFORE_SHIPPING.has(order.status) || order.hasLiveShipment) return "The parcel is already booked or the order is closed.";
  const cod = order.payments[0];
  if (!cod || cod.method !== "COD" || cod.status !== "COD_UNPAID" || order.paymentStatus !== "COD_UNPAID") return "This order's payment can no longer be split.";
  if (order.payments.some((p) => p.method === "GATEWAY" && (p.status === "INITIATED" || p.status === "PENDING" || p.status === "PAID"))) return "An online payment was started for this order.";
  return maxAdvanceMinor(order, config) < 1 ? "The advance limit of this order is reached." : null;
}

/** The most that can still be taken: within the limit, and always leaving something to collect. */
export function maxAdvanceMinor(order: Pick<AdvanceOrder, "totalMinor" | "payments" | "paymentMethod">, config: AdvanceConfig): number {
  const cod = order.payments[0]?.amountMinor ?? 0;
  const limit = Math.floor((order.totalMinor * config.maxPercent) / 100) - advancesPaidMinor(order.payments, order.paymentMethod);
  return Math.max(0, Math.min(cod - 1, limit));
}
