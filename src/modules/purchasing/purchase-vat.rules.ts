/**
 * VAT on purchases (P13.4, D-072). Pure and exact (bigint). Every rate, price mode, recoverable share and rounding
 * comes from the owner's "VAT on purchases" policy, snapshotted on the purchase order when it is created; nothing
 * is hard-coded.
 *
 * Approved rules (owner, 2026-12-02): VAT is recorded on goods receipts. Recoverable VAT stays out of stock cost;
 * non-recoverable VAT is added to it.
 */
import { roundVat, type VatRounding } from "./vat-rounding";

/** As stored in purchase_order_vat: `treatment` is the price mode of the order's unit costs. */
export interface PurchaseVatTerms {
  treatment: "EXCLUSIVE" | "INCLUSIVE";
  rateBasisPoints: number;
  recoveryBasisPoints: number;
  rounding: VatRounding;
}

/** The validated policy (policies/rules.ts output: `rate` already in basis points). */
export interface PurchaseVatPolicy {
  priceMode: "EXCLUSIVE" | "INCLUSIVE";
  rate: number;
  treatment: "RECOVERABLE" | "NON_RECOVERABLE" | "PARTIAL";
  recoverable: string;
  rounding: VatRounding;
}

/** "60" or "62.5" percent → basis points. */
function percentToBasisPoints(value: string): number {
  const [whole = "0", fraction = ""] = value.trim().split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2));
}

export function termsFromPolicy(policy: PurchaseVatPolicy): PurchaseVatTerms {
  const recoveryBasisPoints = policy.treatment === "RECOVERABLE" ? 10_000 : policy.treatment === "NON_RECOVERABLE" ? 0 : percentToBasisPoints(policy.recoverable);
  return { treatment: policy.priceMode, rateBasisPoints: policy.rate, recoveryBasisPoints, rounding: policy.rounding };
}

export interface LineVat {
  /** What the supplier charges for the line: quantity × unit cost as entered. */
  chargedMinor: bigint;
  netMinor: bigint;
  vatMinor: bigint;
  recoverableMinor: bigint;
  /** Net plus non-recoverable VAT: what the line adds to stock value. */
  stockCostMinor: bigint;
}

export function lineVat(quantity: number, unitCostMinor: number, terms: PurchaseVatTerms): LineVat {
  const charged = BigInt(quantity) * BigInt(unitCostMinor);
  const rate = BigInt(terms.rateBasisPoints);
  const vat = terms.treatment === "EXCLUSIVE" ? roundVat(charged * rate, 10_000n, terms.rounding) : roundVat(charged * rate, 10_000n + rate, terms.rounding);
  const net = terms.treatment === "EXCLUSIVE" ? charged : charged - vat;
  const recoverable = roundVat(vat * BigInt(terms.recoveryBasisPoints), 10_000n, terms.rounding);
  return { chargedMinor: charged, netMinor: net, vatMinor: vat, recoverableMinor: recoverable, stockCostMinor: net + vat - recoverable };
}

/** Stock cost of one unit of the line, rounded half up (the moving average works per unit). */
export function stockUnitCost(quantity: number, line: LineVat): number {
  return Number(roundVat(line.stockCostMinor, BigInt(quantity), "HALF_UP"));
}

export function sumVat(lines: readonly LineVat[]): { netMinor: bigint; vatMinor: bigint; recoverableMinor: bigint } {
  return lines.reduce((s, l) => ({ netMinor: s.netMinor + l.netMinor, vatMinor: s.vatMinor + l.vatMinor, recoverableMinor: s.recoverableMinor + l.recoverableMinor }), { netMinor: 0n, vatMinor: 0n, recoverableMinor: 0n });
}
