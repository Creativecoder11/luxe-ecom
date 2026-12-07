/**
 * COD remittance rules (WP6.2, D-053). Pure: the remittance service applies them.
 *
 * A courier statement lists parcels with the COD it collected and the charges it deducted, and the
 * courier pays the business the rest. Each line is compared with what the business expects (the
 * shipment's COD amount); only MATCHED lines settle (payment → REMITTED). Everything else stays a
 * discrepancy for follow-up: nothing is adjusted to make the numbers agree.
 */
import type { PaymentStatus, RemittanceItemResult, ShipmentStatus } from "@/generated/prisma/enums";

/** Payment states a courier remittance can settle (collect is recorded first when still pending). */
export const REMITTABLE_PAYMENT: readonly PaymentStatus[] = ["COD_COLLECTION_PENDING", "COD_COLLECTED"];

export interface LineFacts {
  /** Null when the tracking code is not one of our shipments with this courier. */
  shipmentStatus: ShipmentStatus | null;
  expectedMinor: number;
  collectedMinor: number;
}

export function classifyRemittanceLine(facts: LineFacts): RemittanceItemResult {
  if (facts.shipmentStatus === null) return "UNKNOWN_PARCEL";
  if (facts.shipmentStatus !== "DELIVERED") return "NOT_DELIVERED";
  if (facts.collectedMinor === facts.expectedMinor) return "MATCHED";
  return facts.collectedMinor < facts.expectedMinor ? "SHORT" : "OVER";
}

/** Why a payment cannot be settled by a remittance, or null when it can. */
export function remittablePaymentError(status: PaymentStatus | null): string | null {
  if (status === null) return "This order has no payment record.";
  if (status === "REMITTED") return "This parcel's cash was already remitted.";
  if (REMITTABLE_PAYMENT.includes(status)) return null;
  if (status === "COD_UNPAID") return "The payment was never marked as with the courier. Check the order and record its collection there first.";
  if (status === "FAILED_COLLECTION") return "The payment is marked as not collected. Check the order before remitting.";
  return "The payment is void; there is nothing to remit.";
}

export interface RemittanceTotals {
  expectedMinor: number;
  collectedMinor: number;
  chargesMinor: number;
  /** What the courier should pay us according to its own statement lines. */
  netDueMinor: number;
}

export function remittanceTotals(lines: readonly { expectedMinor: number; collectedMinor: number; chargeMinor: number }[]): RemittanceTotals {
  const expectedMinor = lines.reduce((n, l) => n + l.expectedMinor, 0);
  const collectedMinor = lines.reduce((n, l) => n + l.collectedMinor, 0);
  const chargesMinor = lines.reduce((n, l) => n + l.chargeMinor, 0);
  return { expectedMinor, collectedMinor, chargesMinor, netDueMinor: collectedMinor - chargesMinor };
}

/**
 * Difference stored on the remittance (database CHECK): received + charges − expected.
 * Zero means the cash received plus the charges accounts exactly for the COD we expected.
 */
export function remittanceDifference(receivedMinor: number, totals: Pick<RemittanceTotals, "expectedMinor" | "chargesMinor">): number {
  return receivedMinor + totals.chargesMinor - totals.expectedMinor;
}

/** RECONCILED only when every line matched and the money adds up; otherwise DISPUTED (still final). */
export function reconcileOutcome(results: readonly RemittanceItemResult[], differenceMinor: number): "RECONCILED" | "DISPUTED" {
  return results.length > 0 && results.every((r) => r === "MATCHED") && differenceMinor === 0 ? "RECONCILED" : "DISPUTED";
}

export const REMITTANCE_RESULT_LABEL: Record<string, string> = {
  MATCHED: "Matched",
  SHORT: "Short",
  OVER: "Over",
  NOT_DELIVERED: "Not delivered",
  UNKNOWN_PARCEL: "Unknown parcel",
};

export const REMITTANCE_RESULT_TONE: Record<string, "neutral" | "warning" | "info" | "success" | "danger"> = {
  MATCHED: "success",
  SHORT: "danger",
  OVER: "warning",
  NOT_DELIVERED: "danger",
  UNKNOWN_PARCEL: "warning",
};

export const REMITTANCE_STATUS_LABEL: Record<string, string> = { DRAFT: "Draft", RECONCILED: "Reconciled", DISPUTED: "Reconciled with discrepancies", VOID: "Void" };
export const REMITTANCE_STATUS_TONE: Record<string, "neutral" | "warning" | "info" | "success" | "danger"> = { DRAFT: "info", RECONCILED: "success", DISPUTED: "warning", VOID: "neutral" };

export const CHARGE_KIND_LABEL: Record<string, string> = { DELIVERY: "Delivery charge", COD_FEE: "COD fee", RETURN: "Return charge", OTHER: "Other" };
