/**
 * Automatic posting rules. Pure builders: one source document in, balanced keyed lines out, or the
 * reason it cannot be posted. Nothing is rounded away or adjusted to make numbers agree.
 */
import type { OrderStatus, PaymentMethod, PaymentStatus, ReturnResolution } from "@/generated/prisma/enums";
import { DEFAULT_CURRENCY } from "@/lib/money";
import { suggestedRefundMinor } from "@/modules/returns/rules";
import { expenseCategoryKey, journalLinesError, mappingDefinition, mulDivRound, sumBig, type LedgerLine, type MappingKey } from "./rules";

/** Documents posted only while their owner ledger policy is active (D-073), with that policy's key. */
export const POLICY_SOURCES = {
  StockWriteOff: "ledger.stock_write_off",
  TillDifference: "ledger.till_difference",
  LandedCost: "ledger.landed_cost",
  ProductionOverhead: "ledger.production_overhead",
  Commission: "ledger.commission",
  WholesaleAdjustment: "ledger.wholesale_adjustment",
} as const;

export const SOURCE_TYPES = ["OrderSale", "OrderCogs", "Return", "Refund", "CodRemittance", "CodPayment", "Expense", "ExpenseVoid", "GoodsReceipt", "SupplierPayment", "WholesalePayment", ...(Object.keys(POLICY_SOURCES) as (keyof typeof POLICY_SOURCES)[])] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

export const SOURCE_LABEL: Record<SourceType, string> = {
  OrderSale: "Sale delivered",
  OrderCogs: "Cost of delivered sale",
  Return: "Return completed",
  Refund: "Refund paid",
  CodRemittance: "COD remittance",
  CodPayment: "COD remitted without a statement",
  Expense: "Expense",
  ExpenseVoid: "Voided expense",
  GoodsReceipt: "Goods receipt",
  SupplierPayment: "Supplier payment",
  WholesalePayment: "Wholesale payment",
  StockWriteOff: "Stock written off",
  TillDifference: "Till difference",
  LandedCost: "Landed cost applied",
  ProductionOverhead: "Production overhead",
  Commission: "Sales commission",
  WholesaleAdjustment: "Wholesale adjustment",
};

export const isSourceType = (value: string): value is SourceType => (SOURCE_TYPES as readonly string[]).includes(value);

/** Entries the ledger makes for itself; they are never picked up by automatic posting. */
export const YEAR_END_SOURCE = "YEAR_END";
export const OPENING_SOURCE = "OPENING";
export const LEDGER_SOURCE_LABEL: Record<string, string> = { [YEAR_END_SOURCE]: "Year-end closing", [OPENING_SOURCE]: "Opening balances" };

export const isLedgerSource = (value: string | null): boolean => value === YEAR_END_SOURCE || value === OPENING_SOURCE;

/** Name of an entry's source, or null for a manual entry or a reversal. */
export function sourceLabelOf(type: string | null): string | null {
  if (!type) return null;
  return isSourceType(type) ? SOURCE_LABEL[type] : (LEDGER_SOURCE_LABEL[type] ?? null);
}

/** Order statuses that are never a sale, even when a delivery time is recorded. */
export const NOT_SALES: OrderStatus[] = ["DRAFT", "CANCELLED"];

export interface PostingLine {
  /** A MappingKey, or an expense category key. */
  key: string;
  debitMinor: bigint;
  creditMinor: bigint;
}

export type PostingDraft = { ok: true; lines: PostingLine[]; notes: string[] } | { ok: false; reason: string };

const refuse = (reason: string): PostingDraft => ({ ok: false, reason });
const dr = (key: string, amount: bigint): PostingLine => ({ key, debitMinor: amount, creditMinor: 0n });
const cr = (key: string, amount: bigint): PostingLine => ({ key, debitMinor: 0n, creditMinor: amount });

function finish(lines: readonly PostingLine[], notes: string[] = []): PostingDraft {
  const used = lines.filter((l) => l.debitMinor !== 0n || l.creditMinor !== 0n);
  if (used.length === 0) return refuse("There is no amount to post.");
  const problem = journalLinesError(used);
  return problem ? refuse(problem) : { ok: true, lines: used, notes };
}

const currencyError = (currency: string) => (currency === DEFAULT_CURRENCY ? null : `The ledger is in ${DEFAULT_CURRENCY}; this document is in ${currency}. Create the entry by hand.`);

/** The account that holds money paid with this method, or null when it is not a money account. */
export function moneyKey(method: PaymentMethod | null): MappingKey | null {
  if (method === "CASH") return "cash";
  if (method === "BANK") return "bank";
  return method === "GATEWAY" ? "gateway_receivable" : null;
}

// ---------- Sales ----------

export interface SaleFacts {
  currency: string;
  paymentMethod: PaymentMethod;
  subtotalMinor: number;
  discountMinor: number;
  shippingMinor: number;
  codFeeMinor: number;
  taxMinor: number;
  pricesIncludeTax: boolean;
  totalMinor: number;
  payments: readonly { method: PaymentMethod; status: PaymentStatus; amountMinor: number }[];
}

/** Money that reached the business at some point (a later refund is posted on its own). */
const RECEIVED: readonly PaymentStatus[] = ["PAID", "REFUNDED"];

/**
 * Dr COD receivable / accounts receivable / the accounts that received the payments
 * Cr sales (net of discount and VAT), VAT payable, delivery income.
 * VAT is inside the prices (inclusive) or added on top (exclusive), see checkout/pricing.ts.
 */
export function buildSale(o: SaleFacts): PostingDraft {
  const currency = currencyError(o.currency);
  if (currency) return refuse(currency);
  const net = o.subtotalMinor - o.discountMinor - (o.pricesIncludeTax ? o.taxMinor : 0);
  const delivery = o.shippingMinor + o.codFeeMinor;
  if (net < 0 || delivery < 0 || o.taxMinor < 0 || net + o.taxMinor + delivery !== o.totalMinor) return refuse("The order's amounts do not add up to its total. Create the entry by hand.");
  const credits = [cr("sales", BigInt(net)), cr("vat_payable", BigInt(o.taxMinor)), cr("delivery_income", BigInt(delivery))];
  const total = BigInt(o.totalMinor);

  if (o.paymentMethod === "CREDIT") return finish([dr("accounts_receivable", total), ...credits]);
  if (o.paymentMethod === "COD") {
    const failed = o.payments.some((p) => p.status === "FAILED_COLLECTION");
    // Advances (payments/advance.rules.ts) were received before delivery; the courier collects the rest.
    const advances = o.payments.filter((p) => (p.method === "CASH" || p.method === "BANK") && RECEIVED.includes(p.status)).map((p) => dr(moneyKey(p.method)!, BigInt(p.amountMinor)));
    const rest = total - sumBig(advances.map((l) => l.debitMinor));
    if (rest < 0n) return refuse("The advances recorded are more than the order total. Create the entry by hand.");
    return finish([...advances, dr("cod_receivable", rest), ...credits], failed ? ["Collection is marked as failed: the amount stays in COD receivable until it is written off by hand."] : []);
  }
  const received = new Map<MappingKey, bigint>();
  for (const p of o.payments) {
    const key = moneyKey(p.method);
    if (key && RECEIVED.includes(p.status)) received.set(key, (received.get(key) ?? 0n) + BigInt(p.amountMinor));
  }
  if (sumBig(received.values()) !== total) return refuse("The payments recorded as received do not equal the order total.");
  return finish([...[...received].map(([key, amount]) => dr(key, amount)), ...credits]);
}

export function buildCogs(items: readonly { quantity: number; unitCostMinor: number | null }[]): PostingDraft {
  const uncosted = items.filter((i) => i.unitCostMinor === null).length;
  const cost = sumBig(items.map((i) => BigInt(i.unitCostMinor ?? 0) * BigInt(i.quantity)));
  if (cost === 0n) return refuse(uncosted ? "No cost was recorded for this order's items." : "There is no amount to post.");
  return finish([dr("cogs", cost), cr("inventory", cost)], uncosted ? [`${uncosted} of ${items.length} lines have no recorded cost and are not included.`] : []);
}

// ---------- Returns and refunds ----------

export interface ReturnFacts {
  currency: string;
  paymentMethod: PaymentMethod;
  resolution: ReturnResolution | null;
  refundMinor: number;
  items: readonly { orderedQuantity: number; returnedQuantity: number; lineTotalMinor: number; taxMinor: number; unitCostMinor: number | null; restocked: boolean }[];
}

/** VAT inside a refund: the returned units' VAT, in proportion when less than their price is refunded. */
export function refundVatMinor(refundMinor: number, items: ReturnFacts["items"]): bigint {
  const paid = suggestedRefundMinor(items);
  const vat = suggestedRefundMinor(items.map((i) => ({ ...i, lineTotalMinor: i.taxMinor })));
  if (paid <= 0 || vat <= 0) return 0n;
  return mulDivRound(BigInt(Math.min(refundMinor, paid)), BigInt(vat), BigInt(paid));
}

/** Dr sales returns, VAT payable Cr refunds payable (wholesale credit: receivable); restocked units go back at cost. */
export function buildReturn(r: ReturnFacts): PostingDraft {
  const currency = currencyError(r.currency);
  if (currency) return refuse(currency);
  const refund = BigInt(r.refundMinor);
  const vat = refundVatMinor(r.refundMinor, r.items);
  const restocked = r.items.filter((i) => i.restocked);
  const cost = sumBig(restocked.map((i) => BigInt(i.unitCostMinor ?? 0) * BigInt(i.returnedQuantity)));
  const uncosted = restocked.filter((i) => i.unitCostMinor === null).length;
  const notes: string[] = [];
  if (uncosted) notes.push(`${uncosted} restocked lines have no recorded cost and are not included.`);
  if (r.resolution === "EXCHANGE") notes.push("Exchange: the replacement is not posted from here.");
  return finish([dr("sales_returns", refund - vat), dr("vat_payable", vat), cr(r.paymentMethod === "CREDIT" ? "accounts_receivable" : "refunds_payable", refund), dr("inventory", cost), cr("cogs", cost)], notes);
}

export interface RefundFacts {
  currency: string;
  amountMinor: number;
  method: PaymentMethod;
  hasReturn: boolean;
  orderPaymentMethod: PaymentMethod;
  orderDelivered: boolean;
}

/** Dr refunds payable (or the receivable of a credit customer) Cr the account that paid. */
export function buildRefund(r: RefundFacts): PostingDraft {
  const currency = currencyError(r.currency);
  if (currency) return refuse(currency);
  const paidFrom = moneyKey(r.method);
  if (!paidFrom) return refuse("The refund has no cash, bank or gateway method.");
  const amount = BigInt(r.amountMinor);
  if (r.hasReturn) return finish([dr(r.orderPaymentMethod === "CREDIT" ? "accounts_receivable" : "refunds_payable", amount), cr(paidFrom, amount)]);
  if (!r.orderDelivered) return refuse("The order was never delivered, so its sale and payment were not posted. Create the entry by hand if one is needed.");
  return finish([dr("sales_returns", amount), cr(paidFrom, amount)], ["Refund without a return: no VAT adjustment is made. Add one by hand if it applies."]);
}

// ---------- COD ----------

export interface RemittanceFacts {
  currency: string;
  receivedMinor: number;
  chargesMinor: number;
  /** Expected COD of the settled (matched) lines: only these payments were marked remitted. */
  settledMinor: number;
}

/** Dr deposit account, courier charges Cr COD receivable (settled parcels); any rest goes to COD differences. */
export function buildRemittance(r: RemittanceFacts): PostingDraft {
  const currency = currencyError(r.currency);
  if (currency) return refuse(currency);
  if (r.receivedMinor < 0 || r.chargesMinor < 0) return refuse("The statement has a negative amount. Create the entry by hand.");
  const difference = BigInt(r.receivedMinor) + BigInt(r.chargesMinor) - BigInt(r.settledMinor);
  return finish(
    [
      dr("cod_deposit", BigInt(r.receivedMinor)),
      dr("courier_charges", BigInt(r.chargesMinor)),
      cr("cod_receivable", BigInt(r.settledMinor)),
      ...(difference > 0n ? [cr("cod_difference", difference)] : difference < 0n ? [dr("cod_difference", -difference)] : []),
    ],
    difference === 0n ? [] : ["The statement has discrepancies: the part that is not settled goes to COD differences until you resolve it."],
  );
}

export function buildCodPayment(p: { currency: string; amountMinor: number }): PostingDraft {
  const currency = currencyError(p.currency);
  if (currency) return refuse(currency);
  return finish([dr("cod_deposit", BigInt(p.amountMinor)), cr("cod_receivable", BigInt(p.amountMinor))]);
}

// ---------- Purchasing, expenses and wholesale ----------

export function buildGoodsReceipt(items: readonly { quantity: number; unitCostMinor: number }[]): PostingDraft {
  const cost = sumBig(items.map((i) => BigInt(i.quantity) * BigInt(i.unitCostMinor)));
  return finish([dr("inventory", cost), cr("accounts_payable", cost)]);
}

export function buildSupplierPayment(p: { currency: string; amountMinor: bigint; method: PaymentMethod; billHasPurchaseOrder: boolean }): PostingDraft {
  const currency = currencyError(p.currency);
  if (currency) return refuse(currency);
  const paidFrom = moneyKey(p.method);
  if (!paidFrom) return refuse("The payment has no cash or bank method.");
  return finish(
    [dr("accounts_payable", p.amountMinor), cr(paidFrom, p.amountMinor)],
    p.billHasPurchaseOrder ? [] : ["The bill has no purchase order. Its cost is not posted by a goods receipt: create that entry by hand."],
  );
}

export function buildExpense(e: { currency: string; amountMinor: number; method: PaymentMethod; categoryId: string; categoryIsMapped: boolean }): PostingDraft {
  const currency = currencyError(e.currency);
  if (currency) return refuse(currency);
  const paidFrom = moneyKey(e.method);
  if (!paidFrom) return refuse("The expense has no cash or bank method.");
  const amount = BigInt(e.amountMinor);
  return finish([dr(e.categoryIsMapped ? expenseCategoryKey(e.categoryId) : "operating_expenses", amount), cr(paidFrom, amount)]);
}

/**
 * Postings by owner policy (D-073): one debit and one credit account chosen by the accountant. A positive amount
 * debits the policy's debit account; a negative one (a till overage, a wholesale adjustment in the customer's
 * favour) posts the same accounts the other way round.
 */
export function buildPolicyPosting(policy: string, signedAmountMinor: bigint, currency: string): PostingDraft {
  const wrongCurrency = currencyError(currency);
  if (wrongCurrency) return refuse(wrongCurrency);
  if (signedAmountMinor === 0n) return refuse("The amount is zero: there is nothing to post.");
  const amount = signedAmountMinor > 0n ? signedAmountMinor : -signedAmountMinor;
  const [debit, credit] = signedAmountMinor > 0n ? [`${policy}:debit`, `${policy}:credit`] : [`${policy}:credit`, `${policy}:debit`];
  return finish([dr(debit, amount), cr(credit, amount)]);
}

/** Wholesale ledger payments are stored negative. */
export function buildWholesalePayment(p: { currency: string; amountMinor: bigint; method: PaymentMethod | null }): PostingDraft {
  const currency = currencyError(p.currency);
  if (currency) return refuse(currency);
  const received = moneyKey(p.method);
  if (!received) return refuse("The payment has no cash, bank or gateway method.");
  return finish([dr(received, -p.amountMinor), cr("accounts_receivable", -p.amountMinor)]);
}

// ---------- Mapping ----------

export type AccountMap = ReadonlyMap<string, { accountId: string; isActive: boolean }>;
export type ResolvedPosting = { ok: true; lines: LedgerLine[]; notes: string[] } | { ok: false; reason: string };

/** Replaces keys with accounts. Refuses when a mapping is missing or its account is inactive. */
export function resolvePosting(draft: PostingDraft, mapping: AccountMap): ResolvedPosting {
  if (!draft.ok) return draft;
  const missing = new Set<string>();
  const inactive = new Set<string>();
  const lines = draft.lines.map((l): LedgerLine => {
    const account = mapping.get(l.key);
    const label = mappingDefinition(l.key)?.label ?? l.key;
    if (!account) missing.add(label);
    else if (!account.isActive) inactive.add(label);
    return { accountId: account?.accountId ?? "", debitMinor: l.debitMinor, creditMinor: l.creditMinor };
  });
  if (missing.size) return { ok: false, reason: `Choose an account for: ${[...missing].join(", ")}.` };
  if (inactive.size) return { ok: false, reason: `The account mapped for ${[...inactive].join(", ")} is inactive.` };
  return { ok: true, lines, notes: draft.notes };
}
