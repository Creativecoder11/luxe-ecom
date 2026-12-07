/**
 * Wholesale rules (FR-WHO-01). Pure: no database, no server-only, so they can be unit tested.
 * Balances are BigInt minor units: positive = the account owes the business.
 */
import type { AccountStatus, CreditEntryKind, QuoteStatus } from "@/generated/prisma/enums";
import { formatMoney } from "@/lib/money";

export type Tone = "neutral" | "primary" | "success" | "warning" | "danger" | "info";

// ── Accounts ───────────────────────────────────────────────────────────────

export const ACCOUNT_STATUS_LABEL: Record<AccountStatus, string> = { PENDING: "Pending", ACTIVE: "Active", SUSPENDED: "Suspended" };
export const ACCOUNT_STATUS_TONE: Record<AccountStatus, Tone> = { PENDING: "warning", ACTIVE: "success", SUSPENDED: "danger" };

const ACCOUNT_TRANSITIONS: Readonly<Record<AccountStatus, readonly AccountStatus[]>> = {
  PENDING: ["ACTIVE"],
  ACTIVE: ["SUSPENDED"],
  SUSPENDED: ["ACTIVE"],
};

export function canMoveAccount(from: AccountStatus, to: AccountStatus): boolean {
  return ACCOUNT_TRANSITIONS[from].includes(to);
}

// ── Quotes ─────────────────────────────────────────────────────────────────

export const QUOTE_STATUS_LABEL: Record<QuoteStatus, string> = {
  REQUESTED: "Requested",
  DRAFT: "Draft",
  SENT: "Sent",
  ACCEPTED: "Accepted",
  REJECTED: "Rejected",
  EXPIRED: "Expired",
  CONVERTED: "Converted to order",
};
export const QUOTE_STATUS_TONE: Record<QuoteStatus, Tone> = {
  REQUESTED: "warning",
  DRAFT: "neutral",
  SENT: "info",
  ACCEPTED: "primary",
  REJECTED: "danger",
  EXPIRED: "neutral",
  CONVERTED: "success",
};

/** Prices are frozen when a quote is sent; SENT → DRAFT is the only way to change it again. */
export const QUOTE_TRANSITIONS: Readonly<Record<QuoteStatus, readonly QuoteStatus[]>> = {
  REQUESTED: ["DRAFT", "REJECTED"],
  DRAFT: ["SENT", "REJECTED"],
  SENT: ["ACCEPTED", "REJECTED", "EXPIRED", "DRAFT"],
  ACCEPTED: ["CONVERTED", "REJECTED", "EXPIRED"],
  REJECTED: [],
  EXPIRED: [],
  CONVERTED: [],
};

export function canMoveQuote(from: QuoteStatus, to: QuoteStatus): boolean {
  return QUOTE_TRANSITIONS[from].includes(to);
}

/** A quote is good through its whole "valid until" day (business dates). */
export function quotePastValidity(validUntil: Date | null, today: string): boolean {
  return validUntil !== null && dateKeyOf(validUntil) < today;
}

// ── Business dates (Asia/Dhaka, UTC+6 all year) ────────────────────────────

const OFFSET_MS = 6 * 60 * 60 * 1000;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** "YYYY-MM-DD" in business time. */
export function businessDateKey(now: Date = new Date()): string {
  return new Date(now.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

/** Value for a @db.Date column, or null when the text is not a real date. */
export function parseDateKey(key: string): Date | null {
  if (!DATE_KEY.test(key)) return null;
  const d = new Date(`${key}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== key ? null : d;
}

/** "YYYY-MM-DD" of a @db.Date value. */
export function dateKeyOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(key: string, days: number): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** First instant of a business day, for filtering timestamps. */
export function businessDayStart(key: string): Date {
  return new Date(Date.parse(`${key}T00:00:00Z`) - OFFSET_MS);
}

// ── Money ──────────────────────────────────────────────────────────────────

/** BigInt minor units → number for display only. Refuses amounts a number cannot hold exactly. */
export function displayMinor(value: bigint): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError("amount is too large to display");
  return n;
}

export function formatBig(value: bigint, currency?: string): string {
  return formatMoney(displayMinor(value), currency);
}

/** Why a new charge would break the limit, or null when it fits. */
export function creditLimitError(balanceMinor: bigint, limitMinor: bigint, chargeMinor: bigint): string | null {
  if (balanceMinor + chargeMinor <= limitMinor) return null;
  const available = limitMinor - balanceMinor;
  return `This order is ${formatBig(chargeMinor)} but only ${formatBig(available > BigInt(0) ? available : BigInt(0))} of credit is left.`;
}

export function minOrderError(merchandiseMinor: number, minOrderMinor: bigint): string | null {
  return BigInt(merchandiseMinor) >= minOrderMinor ? null : `The minimum order for this account is ${formatBig(minOrderMinor)} before delivery.`;
}

// ── Prices ─────────────────────────────────────────────────────────────────

export type PriceSource = "LIST" | "RULE" | "RETAIL";

export interface PriceInputs {
  /** Price on the account's list, if the variant is on it. */
  listMinor: number | null;
  /** Quantity breaks on that list. */
  rules: readonly { minQty: number; amountMinor: number }[];
  /** Retail price with the product discount, used only when the list has no price for the variant. */
  retailMinor: number | null;
}

export interface SelectedPrice {
  unitPriceMinor: number;
  source: PriceSource;
  /** The quantity break that applied. */
  minQty: number | null;
}

/** The lowest of the list price and every quantity break reached; retail only when neither exists. */
export function selectPrice(quantity: number, p: PriceInputs): SelectedPrice | null {
  let best: SelectedPrice | null = p.listMinor === null ? null : { unitPriceMinor: p.listMinor, source: "LIST", minQty: null };
  for (const r of p.rules) {
    if (r.minQty <= quantity && (best === null || r.amountMinor < best.unitPriceMinor)) best = { unitPriceMinor: r.amountMinor, source: "RULE", minQty: r.minQty };
  }
  if (best) return best;
  return p.retailMinor === null ? null : { unitPriceMinor: p.retailMinor, source: "RETAIL", minQty: null };
}

export function priceSourceLabel(p: Pick<SelectedPrice, "source" | "minQty">): string {
  if (p.source === "LIST") return "Price list";
  if (p.source === "RULE") return `Price list, from ${p.minQty}`;
  return "Retail price";
}

// ── Credit ledger ──────────────────────────────────────────────────────────

export const ENTRY_KIND_LABEL: Record<CreditEntryKind, string> = { CHARGE: "Charge", PAYMENT: "Payment", ADJUSTMENT: "Adjustment", RETURN: "Return or cancellation" };
export const ENTRY_KIND_TONE: Record<CreditEntryKind, Tone> = { CHARGE: "warning", PAYMENT: "success", ADJUSTMENT: "info", RETURN: "neutral" };

export interface AgingEntry {
  amountMinor: bigint;
  orderId: string | null;
  /** "YYYY-MM-DD" the amount is due (charges); ignored for credits. */
  dueKey: string;
  /** Half of a payment allocation: the unallocated side takes credit out of the pool, it is not a new debt. */
  allocation?: boolean;
}

/** Ledger entries written when an earlier payment is allocated to an order share this key prefix. */
export const ALLOCATION_KEY = "alloc:";

export function isAllocationKey(idempotencyKey: string): boolean {
  return idempotencyKey.startsWith(ALLOCATION_KEY);
}

/** Maps a ledger row for ageEntries. */
export function agingEntry(e: { amountMinor: bigint; orderId: string | null; dueOn: Date | null; createdAt: Date; idempotencyKey: string }): AgingEntry {
  return { amountMinor: e.amountMinor, orderId: e.orderId, dueKey: e.dueOn ? dateKeyOf(e.dueOn) : businessDateKey(e.createdAt), allocation: isAllocationKey(e.idempotencyKey) };
}

/** Unallocated part of a payment: what was paid less what was moved to orders. Never negative. */
export function unallocatedMinor(paymentMinor: bigint, allocatedMinor: bigint): bigint {
  const paid = paymentMinor < BigInt(0) ? -paymentMinor : paymentMinor;
  return allocatedMinor >= paid ? BigInt(0) : paid - allocatedMinor;
}

export const AGING_BUCKETS = ["current", "d30", "d60", "d90", "over90"] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];
export const AGING_LABEL: Record<AgingBucket, string> = { current: "Not due", d30: "1–30 days", d60: "31–60 days", d90: "61–90 days", over90: "Over 90 days" };

export interface Aging {
  buckets: Record<AgingBucket, bigint>;
  /** Credit left after every charge is covered. */
  unappliedMinor: bigint;
  overdueMinor: bigint;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * Open amounts by days overdue. A credit covers its own order first; the rest pays the oldest due
 * amounts. Buckets − unapplied credit always equals the account balance.
 */
export function ageEntries(entries: readonly AgingEntry[], today: string): Aging {
  const zero = BigInt(0);
  const debits = entries.filter((e) => e.amountMinor > zero && !e.allocation).map((e) => ({ orderId: e.orderId, dueKey: e.dueKey, open: e.amountMinor }));
  debits.sort((a, b) => (a.dueKey < b.dueKey ? -1 : a.dueKey > b.dueKey ? 1 : 0));
  const cover = (list: typeof debits, amount: bigint) => {
    let left = amount;
    for (const d of list) {
      if (left === zero) break;
      const used = d.open < left ? d.open : left;
      d.open -= used;
      left -= used;
    }
    return left;
  };
  let pool = zero;
  for (const e of entries) {
    if (e.amountMinor >= zero) {
      if (e.allocation) pool -= e.amountMinor;
      continue;
    }
    pool += e.orderId ? cover(debits.filter((d) => d.orderId === e.orderId), -e.amountMinor) : -e.amountMinor;
  }
  // Cannot happen while allocations stay within their payment; kept as an open amount so nothing is hidden.
  if (pool < zero) {
    debits.push({ orderId: null, dueKey: today, open: -pool });
    pool = zero;
  }
  const unappliedMinor = cover(debits, pool);
  const buckets: Record<AgingBucket, bigint> = { current: zero, d30: zero, d60: zero, d90: zero, over90: zero };
  for (const d of debits) {
    const late = daysBetween(d.dueKey, today);
    const bucket: AgingBucket = late <= 0 ? "current" : late <= 30 ? "d30" : late <= 60 ? "d60" : late <= 90 ? "d90" : "over90";
    buckets[bucket] += d.open;
  }
  return { buckets, unappliedMinor, overdueMinor: buckets.d30 + buckets.d60 + buckets.d90 + buckets.over90 };
}
