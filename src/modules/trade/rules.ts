import type { LcStatus, TradeDirection, TradeDocumentStatus, TradeStatus } from "@/generated/prisma/enums";
import { allocateBig, divideRounded } from "@/lib/big-minor";
import { addDays } from "@/lib/calendar-day";
import { minorDigits } from "@/lib/money";

/** Import/export and LC tracking rules (FR-ERP-01): pure. Records only: not bank or customs certification. */

type Tone = "neutral" | "info" | "warning" | "success" | "danger";

/** Currencies the platform can format (src/lib/money.ts). */
export const TRADE_CURRENCIES = ["USD", "EUR", "GBP", "INR", "JPY", "BDT"] as const;

export const TRADE_DIRECTION: Record<TradeDirection, string> = { IMPORT: "Import", EXPORT: "Export" };

export const TRADE_STATUS: Record<TradeStatus, { label: string; tone: Tone }> = {
  DRAFT: { label: "Draft", tone: "neutral" },
  IN_PROGRESS: { label: "In progress", tone: "warning" },
  COMPLETED: { label: "Completed", tone: "success" },
  CANCELLED: { label: "Cancelled", tone: "danger" },
};

const TRADE_NEXT: Readonly<Record<TradeStatus, readonly TradeStatus[]>> = { DRAFT: ["IN_PROGRESS", "CANCELLED"], IN_PROGRESS: ["COMPLETED", "CANCELLED"], COMPLETED: [], CANCELLED: [] };

export function nextTradeStatuses(from: TradeStatus): readonly TradeStatus[] {
  return TRADE_NEXT[from];
}

export const LC_STATUS: Record<LcStatus, { label: string; tone: Tone }> = {
  REQUESTED: { label: "Requested", tone: "neutral" },
  OPENED: { label: "Opened", tone: "info" },
  CLOSED: { label: "Closed", tone: "success" },
  CANCELLED: { label: "Cancelled", tone: "danger" },
};

const LC_NEXT: Readonly<Record<LcStatus, readonly LcStatus[]>> = { REQUESTED: ["OPENED", "CANCELLED"], OPENED: ["CLOSED", "CANCELLED"], CLOSED: [], CANCELLED: [] };

export function nextLcStatuses(from: LcStatus): readonly LcStatus[] {
  return LC_NEXT[from];
}

export const DOCUMENT_STATUS: Record<TradeDocumentStatus, { label: string; tone: Tone }> = {
  PENDING: { label: "Pending", tone: "warning" },
  RECEIVED: { label: "Received", tone: "info" },
  VERIFIED: { label: "Checked by us", tone: "success" },
  REJECTED: { label: "Rejected", tone: "danger" },
};

const DOCUMENT_NEXT: Readonly<Record<TradeDocumentStatus, readonly TradeDocumentStatus[]>> = { PENDING: ["RECEIVED"], RECEIVED: ["VERIFIED", "REJECTED"], REJECTED: ["RECEIVED"], VERIFIED: [] };

export function nextDocumentStatuses(from: TradeDocumentStatus): readonly TradeDocumentStatus[] {
  return DOCUMENT_NEXT[from];
}

export const DOCUMENT_KINDS = ["Proforma invoice", "Commercial invoice", "Packing list", "Bill of lading", "Airway bill", "Certificate of origin", "Insurance", "Bill of entry", "Bill of export", "Other"] as const;

export const LANDED_COST_KINDS = ["Freight", "Insurance", "Customs duty", "VAT and other taxes", "Clearing and forwarding", "Port and handling", "Inland transport", "Bank charges", "Other"] as const;

/** LCs expiring within this many days are listed as a warning. */
export const LC_WARNING_DAYS = 30;

export function lcExpiry(lc: { status: LcStatus; expiresOn: string | null }, today: string): "expired" | "soon" | null {
  if ((lc.status !== "OPENED" && lc.status !== "REQUESTED") || !lc.expiresOn) return null;
  if (lc.expiresOn < today) return "expired";
  return lc.expiresOn <= addDays(today, LC_WARNING_DAYS) ? "soon" : null;
}

const FX_PATTERN = /^\d{1,11}(?:\.\d{1,6})?$/;

/** BDT per 1 unit of the currency: up to six decimals, above zero. Null when not valid. */
export function parseFxRate(input: string): string | null {
  const cleaned = input.replace(/[\s,]/g, "");
  if (!FX_PATTERN.test(cleaned) || fxMicros(cleaned) === BigInt(0)) return null;
  return cleaned;
}

function fxMicros(rate: string): bigint {
  const [whole = "0", fraction = ""] = rate.split(".");
  return BigInt(whole) * BigInt(1_000_000) + BigInt(fraction.padEnd(6, "0").slice(0, 6));
}

/** An amount in BDT minor units, or null when a foreign amount has no rate. */
export function toBdtMinor(amountMinor: bigint, currency: string, fxRate: string | null): bigint | null {
  if (currency === "BDT") return amountMinor;
  if (!fxRate) return null;
  return divideRounded(amountMinor * fxMicros(fxRate) * BigInt(10 ** minorDigits("BDT")), BigInt(1_000_000) * BigInt(10 ** minorDigits(currency)));
}

export interface ReceivedLine {
  quantityReceived: number;
  unitCostMinor: number;
}

/** Splits the landed cost over received lines by value; null when the received goods have no value. */
export function allocateLandedCost(totalMinor: bigint, lines: readonly ReceivedLine[]): bigint[] | null {
  const values = lines.map((l) => BigInt(l.quantityReceived) * BigInt(l.unitCostMinor));
  if (values.every((v) => v === BigInt(0))) return null;
  return allocateBig(totalMinor, values);
}

/**
 * New average cost after adding a line's landed cost. Only received units still on hand carry it: the
 * share of units already sold is not added to the cost of other stock.
 */
export function landedCostUpdate(input: { costMinor: number; onHand: number; receivedQty: number; allocatedMinor: bigint }): { unitsCarrying: number; appliedMinor: bigint; costAfterMinor: bigint } {
  const unitsCarrying = Math.max(0, Math.min(input.onHand, input.receivedQty));
  if (unitsCarrying === 0) return { unitsCarrying: 0, appliedMinor: BigInt(0), costAfterMinor: BigInt(input.costMinor) };
  const appliedMinor = divideRounded(input.allocatedMinor * BigInt(unitsCarrying), BigInt(input.receivedQty));
  return { unitsCarrying, appliedMinor, costAfterMinor: divideRounded(BigInt(input.onHand) * BigInt(input.costMinor) + appliedMinor, BigInt(input.onHand)) };
}
