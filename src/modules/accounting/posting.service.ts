import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, DomainError } from "@/lib/errors";
import { logger } from "@/lib/logging/logger";
import type { StaffActor } from "@/modules/identity/actor";
import { assertAccounting } from "./access";
import { loadAccountMap } from "./account.service";
import { activeLedgerPolicies, withPolicyAccounts } from "./ledger-policies";
import { DEFAULT_CURRENCY } from "@/lib/money";
import { toBdtMinor } from "@/modules/trade/rules";
import { createEntryTx, postEntryTx, reverseEntryTx } from "./journal.service";
import { openingDateKey } from "./opening-date";
import {
  buildCodPayment,
  buildCogs,
  buildPolicyPosting,
  POLICY_SOURCES,
  buildExpense,
  buildGoodsReceipt,
  buildRefund,
  buildRemittance,
  buildReturn,
  buildSale,
  buildSupplierPayment,
  buildWholesalePayment,
  isSourceType,
  NOT_SALES,
  resolvePosting,
  SOURCE_LABEL,
  SOURCE_TYPES,
  type AccountMap,
  type PostingDraft,
  type ResolvedPosting,
  type SourceType,
} from "./posting-rules";
import { addDays, businessDateKey, businessDayStart, dateColumnKey, daysBetween, expenseCategoryKey, parseDateKey, reverseLines } from "./rules";

/**
 * Automatic posting (PRD §12). Reads finished documents of other modules, read-only, and posts each
 * one as a journal entry with (sourceType, sourceId): unique in the database, so nothing posts twice.
 */
type Client = Prisma.TransactionClient;

export const POSTING_PAGE_SIZE = 50;
const MAX_RANGE_DAYS = 366;

interface Range {
  from: string;
  to: string;
}

interface Found {
  id: string;
  dateKey: string;
}

interface SourceDocument extends Found {
  label: string;
  posting: ResolvedPosting;
  /** A voided expense is posted as the reversal of this entry. */
  reversesEntryId?: string;
}

interface SourceDefinition {
  find(client: Client, businessId: string, range: Range): Promise<Found[]>;
  /** Documents that are (still) eligible for posting; used for the preview and again inside the posting transaction. */
  load(client: Client, businessId: string, ids: string[], map: AccountMap): Promise<SourceDocument[]>;
}

/** Bounds for a timestamp column (business days). */
const instants = (r: Range) => ({ gte: businessDayStart(r.from), lt: businessDayStart(addDays(r.to, 1)) });
/** Bounds for a @db.Date column. */
const dates = (r: Range) => ({ gte: parseDateKey(r.from)!, lte: parseDateKey(r.to)! });

const atInstant = (id: string, at: Date | null): Found[] => (at ? [{ id, dateKey: businessDateKey(at) }] : []);
const doc = (id: string, dateKey: string, label: string, draft: PostingDraft, map: AccountMap): SourceDocument => ({ id, dateKey, label, posting: resolvePosting(draft, map) });

const deliveredOrders = (businessId: string) => ({ businessId, status: { notIn: NOT_SALES } }) satisfies Prisma.OrderWhereInput;
async function findDelivered(client: Client, businessId: string, range: Range): Promise<Found[]> {
  const rows = await client.order.findMany({ where: { ...deliveredOrders(businessId), deliveredAt: instants(range) }, select: { id: true, deliveredAt: true } });
  return rows.flatMap((r) => atInstant(r.id, r.deliveredAt));
}

/** COD payments marked remitted on the order page, outside any courier statement. */
const codOutsideStatements = (businessId: string) => ({ method: "COD", order: { businessId }, remittanceItems: { none: { settledAt: { not: null } } } }) satisfies Prisma.PaymentWhereInput;

const SOURCES: Record<SourceType, SourceDefinition> = {
  OrderSale: {
    find: findDelivered,
    async load(client, businessId, ids, map) {
      const rows = await client.order.findMany({ where: { ...deliveredOrders(businessId), id: { in: ids }, deliveredAt: { not: null } }, include: { payments: { select: { method: true, status: true, amountMinor: true } } } });
      return rows.map((o) => doc(o.id, businessDateKey(o.deliveredAt!), `Sale ${o.number}`, buildSale(o), map));
    },
  },
  OrderCogs: {
    find: findDelivered,
    async load(client, businessId, ids, map) {
      const rows = await client.order.findMany({ where: { ...deliveredOrders(businessId), id: { in: ids }, deliveredAt: { not: null } }, select: { id: true, number: true, deliveredAt: true, items: { select: { quantity: true, unitCostMinor: true } } } });
      return rows.map((o) => doc(o.id, businessDateKey(o.deliveredAt!), `Cost of sale ${o.number}`, buildCogs(o.items), map));
    },
  },
  Return: {
    async find(client, businessId, range) {
      const rows = await client.returnRequest.findMany({ where: { businessId, status: "COMPLETED", closedAt: instants(range) }, select: { id: true, closedAt: true } });
      return rows.flatMap((r) => atInstant(r.id, r.closedAt));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.returnRequest.findMany({
        where: { businessId, status: "COMPLETED", id: { in: ids }, closedAt: { not: null } },
        include: { order: { select: { number: true, currency: true, paymentMethod: true } }, items: { include: { orderItem: { select: { quantity: true, lineTotalMinor: true, taxMinor: true, unitCostMinor: true } } } } },
      });
      return rows.map((r) =>
        doc(
          r.id,
          businessDateKey(r.closedAt!),
          `Return ${r.number} of ${r.order.number}`,
          buildReturn({
            currency: r.order.currency,
            paymentMethod: r.order.paymentMethod,
            resolution: r.resolution,
            refundMinor: r.refundMinor ?? 0,
            items: r.items.map((i) => ({
              orderedQuantity: i.orderItem.quantity,
              returnedQuantity: i.quantity,
              lineTotalMinor: i.orderItem.lineTotalMinor,
              taxMinor: i.orderItem.taxMinor,
              unitCostMinor: i.orderItem.unitCostMinor,
              restocked: i.restock,
            })),
          }),
          map,
        ),
      );
    },
  },
  Refund: {
    async find(client, businessId, range) {
      const rows = await client.refund.findMany({ where: { businessId, status: "SUCCEEDED", completedAt: instants(range) }, select: { id: true, completedAt: true } });
      return rows.flatMap((r) => atInstant(r.id, r.completedAt));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.refund.findMany({ where: { businessId, status: "SUCCEEDED", id: { in: ids }, completedAt: { not: null } }, include: { order: { select: { number: true, paymentMethod: true, deliveredAt: true } } } });
      return rows.map((r) =>
        doc(
          r.id,
          businessDateKey(r.completedAt!),
          `Refund ${r.number} of ${r.order.number}`,
          buildRefund({ currency: r.currency, amountMinor: r.amountMinor, method: r.method, hasReturn: r.returnId !== null, orderPaymentMethod: r.order.paymentMethod, orderDelivered: r.order.deliveredAt !== null }),
          map,
        ),
      );
    },
  },
  CodRemittance: {
    async find(client, businessId, range) {
      const rows = await client.codRemittance.findMany({ where: { businessId, status: { in: ["RECONCILED", "DISPUTED"] }, reconciledAt: instants(range) }, select: { id: true, reconciledAt: true } });
      return rows.flatMap((r) => atInstant(r.id, r.reconciledAt));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.codRemittance.findMany({
        where: { businessId, status: { in: ["RECONCILED", "DISPUTED"] }, id: { in: ids }, reconciledAt: { not: null } },
        include: { provider: { select: { name: true } }, items: { where: { settledAt: { not: null } }, select: { expectedMinor: true } } },
      });
      return rows.map((r) =>
        doc(
          r.id,
          businessDateKey(r.reconciledAt!),
          `Remittance ${r.number} from ${r.provider.name}`,
          buildRemittance({ currency: r.currency, receivedMinor: r.receivedMinor, chargesMinor: r.chargesMinor, settledMinor: r.items.reduce((n, i) => n + i.expectedMinor, 0) }),
          map,
        ),
      );
    },
  },
  CodPayment: {
    async find(client, businessId, range) {
      const rows = await client.payment.findMany({ where: { ...codOutsideStatements(businessId), remittedAt: instants(range) }, select: { id: true, remittedAt: true } });
      return rows.flatMap((r) => atInstant(r.id, r.remittedAt));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.payment.findMany({ where: { ...codOutsideStatements(businessId), id: { in: ids }, remittedAt: { not: null } }, include: { order: { select: { number: true, currency: true } } } });
      return rows.map((p) => doc(p.id, businessDateKey(p.remittedAt!), `COD of ${p.order.number}`, buildCodPayment({ currency: p.order.currency, amountMinor: p.amountMinor }), map));
    },
  },
  Expense: {
    async find(client, businessId, range) {
      const rows = await client.expense.findMany({ where: { businessId, voidedAt: null, spentOn: dates(range) }, select: { id: true, spentOn: true } });
      return rows.map((r) => ({ id: r.id, dateKey: dateColumnKey(r.spentOn) }));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.expense.findMany({ where: { businessId, voidedAt: null, id: { in: ids } }, include: { category: { select: { name: true } } } });
      return rows.map((e) =>
        doc(
          e.id,
          dateColumnKey(e.spentOn),
          `Expense ${e.number}: ${e.category.name}${e.payee ? `, ${e.payee}` : ""}`,
          buildExpense({ currency: e.currency, amountMinor: e.amountMinor, method: e.method, categoryId: e.categoryId, categoryIsMapped: map.has(expenseCategoryKey(e.categoryId)) }),
          map,
        ),
      );
    },
  },
  ExpenseVoid: {
    async find(client, businessId, range) {
      const rows = await client.expense.findMany({ where: { businessId, voidedAt: instants(range) }, select: { id: true, voidedAt: true } });
      const posted = await postedEntries(client, businessId, "Expense", rows.map((r) => r.id));
      return rows.filter((r) => posted.get(r.id)?.reversed === false).flatMap((r) => atInstant(r.id, r.voidedAt));
    },
    async load(client, businessId, ids) {
      const rows = await client.expense.findMany({ where: { businessId, id: { in: ids }, voidedAt: { not: null } } });
      const entries = await client.journalEntry.findMany({ where: { businessId, sourceType: "Expense", sourceId: { in: rows.map((r) => r.id) }, status: "POSTED", reversedBy: { is: null } }, include: { journalLines: true } });
      return rows.flatMap((e): SourceDocument[] => {
        const entry = entries.find((x) => x.sourceId === e.id);
        if (!entry) return [];
        // An expense dated in the future and voided before that date is reversed on its own date.
        const voided = businessDateKey(e.voidedAt!);
        const posted = dateColumnKey(entry.entryDate);
        return [{ id: e.id, dateKey: voided < posted ? posted : voided, label: `Voided expense ${e.number} (reverses ${entry.number})`, posting: { ok: true, lines: reverseLines(entry.journalLines), notes: [] }, reversesEntryId: entry.id }];
      });
    },
  },
  GoodsReceipt: {
    async find(client, businessId, range) {
      const rows = await client.goodsReceipt.findMany({ where: { businessId, receivedAt: instants(range) }, select: { id: true, receivedAt: true } });
      return rows.flatMap((r) => atInstant(r.id, r.receivedAt));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.goodsReceipt.findMany({ where: { businessId, id: { in: ids } }, include: { items: { select: { quantity: true, unitCostMinor: true } }, purchaseOrder: { select: { number: true, supplier: { select: { name: true } } } } } });
      return rows.map((r) => doc(r.id, businessDateKey(r.receivedAt), `Receipt ${r.number}${r.purchaseOrder ? ` from ${r.purchaseOrder.supplier.name} (${r.purchaseOrder.number})` : ""}`, buildGoodsReceipt(r.items), map));
    },
  },
  SupplierPayment: {
    async find(client, businessId, range) {
      const rows = await client.supplierPayment.findMany({ where: { businessId, paidOn: dates(range) }, select: { id: true, paidOn: true } });
      return rows.map((r) => ({ id: r.id, dateKey: dateColumnKey(r.paidOn) }));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.supplierPayment.findMany({ where: { businessId, id: { in: ids } }, include: { bill: { select: { number: true, purchaseOrderId: true, supplier: { select: { name: true } } } } } });
      return rows.map((p) => doc(p.id, dateColumnKey(p.paidOn), `Payment of bill ${p.bill.number} to ${p.bill.supplier.name}`, buildSupplierPayment({ currency: p.currency, amountMinor: p.amountMinor, method: p.method, billHasPurchaseOrder: p.bill.purchaseOrderId !== null }), map));
    },
  },
  WholesalePayment: {
    async find(client, businessId, range) {
      const rows = await client.creditLedgerEntry.findMany({ where: { businessId, kind: "PAYMENT", createdAt: instants(range) }, select: { id: true, createdAt: true } });
      return rows.flatMap((r) => atInstant(r.id, r.createdAt));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.creditLedgerEntry.findMany({ where: { businessId, kind: "PAYMENT", id: { in: ids } }, include: { account: { select: { companyName: true } } } });
      return rows.map((p) => doc(p.id, businessDateKey(p.createdAt), `Payment from ${p.account.companyName}${p.reference ? ` (${p.reference})` : ""}`, buildWholesalePayment(p), map));
    },
  },
  // ---------- By owner ledger policy (D-073): found only while the policy is active, from its start day ----------
  StockWriteOff: policySource("StockWriteOff", {
    async find(client, businessId, range) {
      const rows = await client.stockMovement.findMany({ where: { businessId, type: { in: WRITE_OFF_TYPES }, createdAt: instants(range) }, select: { id: true, createdAt: true } });
      return rows.flatMap((r) => atInstant(r.id, r.createdAt));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.stockMovement.findMany({ where: { businessId, type: { in: WRITE_OFF_TYPES }, id: { in: ids } }, include: { variant: { select: { sku: true } } } });
      return rows.map((m) =>
        doc(m.id, businessDateKey(m.createdAt), `Stock written off: ${-m.onHandDelta} × ${m.variant.sku}${m.reason ? `, ${m.reason}` : ""}`, m.unitCostMinor === null ? { ok: false, reason: "The movement has no unit cost. Create the entry by hand." } : buildPolicyPosting(POLICY_SOURCES.StockWriteOff, BigInt(-m.onHandDelta) * BigInt(m.unitCostMinor), DEFAULT_CURRENCY), map),
      );
    },
  }),
  TillDifference: policySource("TillDifference", {
    async find(client, businessId, range) {
      const rows = await client.posShift.findMany({ where: { businessId, status: "CLOSED", differenceMinor: { not: 0 }, closedAt: instants(range) }, select: { id: true, closedAt: true } });
      return rows.flatMap((r) => atInstant(r.id, r.closedAt));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.posShift.findMany({ where: { businessId, status: "CLOSED", id: { in: ids } } });
      // A shortage (counted below expected) debits the policy's debit account; an overage posts the other way.
      return rows.map((s) => doc(s.id, businessDateKey(s.closedAt!), `Till difference, shift ${s.number}`, buildPolicyPosting(POLICY_SOURCES.TillDifference, -BigInt(s.differenceMinor ?? 0), DEFAULT_CURRENCY), map));
    },
  }),
  LandedCost: policySource("LandedCost", {
    async find(client, businessId, range) {
      const rows = await client.importExportShipment.findMany({ where: { businessId, landedAppliedAt: instants(range) }, select: { id: true, landedAppliedAt: true } });
      return rows.flatMap((r) => atInstant(r.id, r.landedAppliedAt));
    },
    async load(client, businessId, ids, map) {
      // Items are fixed once landed cost is applied; amounts in the shipment's currency use its recorded rate.
      const rows = await client.importExportShipment.findMany({ where: { businessId, landedAppliedAt: { not: null }, id: { in: ids } }, include: { landedCostItems: { select: { currency: true, amountMinor: true } } } });
      return rows.map((s) => {
        const parts = s.landedCostItems.map((i) => toBdtMinor(i.amountMinor, i.currency, s.fxRate ? s.fxRate.toString() : null));
        const total = parts.includes(null) ? null : parts.reduce<bigint>((n, p) => n + p!, 0n);
        return doc(s.id, businessDateKey(s.landedAppliedAt!), `Landed cost of ${s.number}`, total === null ? { ok: false, reason: "A cost item has no exchange rate. Create the entry by hand." } : buildPolicyPosting(POLICY_SOURCES.LandedCost, total, DEFAULT_CURRENCY), map);
      });
    },
  }),
  ProductionOverhead: policySource("ProductionOverhead", {
    async find(client, businessId, range) {
      const rows = await client.workOrder.findMany({ where: { businessId, status: "COMPLETED", otherCostMinor: { gt: 0 }, completedAt: instants(range) }, select: { id: true, completedAt: true } });
      return rows.flatMap((r) => atInstant(r.id, r.completedAt));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.workOrder.findMany({ where: { businessId, status: "COMPLETED", id: { in: ids } } });
      return rows.map((w) => doc(w.id, businessDateKey(w.completedAt!), `Production overhead, ${w.number}`, buildPolicyPosting(POLICY_SOURCES.ProductionOverhead, w.otherCostMinor, DEFAULT_CURRENCY), map));
    },
  }),
  Commission: policySource("Commission", {
    async find(client, businessId, range) {
      const rows = await client.commissionEntry.findMany({ where: { businessId, status: { not: "REVERSED" }, createdAt: instants(range) }, select: { id: true, createdAt: true } });
      return rows.flatMap((r) => atInstant(r.id, r.createdAt));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.commissionEntry.findMany({ where: { businessId, status: { not: "REVERSED" }, id: { in: ids } }, include: { order: { select: { number: true } } } });
      return rows.map((c) => doc(c.id, businessDateKey(c.createdAt), `Commission on ${c.order.number}`, buildPolicyPosting(POLICY_SOURCES.Commission, BigInt(c.amountMinor), DEFAULT_CURRENCY), map));
    },
  }),
  WholesaleAdjustment: policySource("WholesaleAdjustment", {
    async find(client, businessId, range) {
      const rows = await client.creditLedgerEntry.findMany({ where: { businessId, kind: "ADJUSTMENT", createdAt: instants(range) }, select: { id: true, createdAt: true } });
      return rows.flatMap((r) => atInstant(r.id, r.createdAt));
    },
    async load(client, businessId, ids, map) {
      const rows = await client.creditLedgerEntry.findMany({ where: { businessId, kind: "ADJUSTMENT", id: { in: ids } }, include: { account: { select: { companyName: true } } } });
      // Positive raises what the customer owes (debit account); negative lowers it.
      return rows.map((e) => doc(e.id, businessDateKey(e.createdAt), `Wholesale adjustment, ${e.account.companyName}${e.note ? `: ${e.note}` : ""}`, buildPolicyPosting(POLICY_SOURCES.WholesaleAdjustment, e.amountMinor, e.currency), map));
    },
  }),
};

/** Stock leaving without a sale: damage and downward adjustments. */
const WRITE_OFF_TYPES: ("DAMAGE" | "ADJUSTMENT_OUT")[] = ["DAMAGE", "ADJUSTMENT_OUT"];

/**
 * A source that exists only while its ledger policy is active: nothing is found before its start day or while it
 * is off. Loading needs the policy's accounts in the map (withPolicyAccounts), otherwise posting is refused.
 */
function policySource(type: keyof typeof POLICY_SOURCES, source: SourceDefinition): SourceDefinition {
  return {
    async find(client, businessId, range) {
      const policy = (await activeLedgerPolicies(businessId)).get(POLICY_SOURCES[type]);
      if (!policy) return [];
      const from = range.from > policy.effectiveFrom ? range.from : policy.effectiveFrom;
      return from > range.to ? [] : source.find(client, businessId, { from, to: range.to });
    },
    load: source.load,
  };
}

/** Entries that already exist for these documents (draft or posted: either blocks another). */
async function postedEntries(client: Client, businessId: string, type: SourceType, ids: readonly string[]): Promise<Map<string, { reversed: boolean }>> {
  const out = new Map<string, { reversed: boolean }>();
  for (let i = 0; i < ids.length; i += 5000) {
    const rows = await client.journalEntry.findMany({ where: { businessId, sourceType: type, sourceId: { in: ids.slice(i, i + 5000) } }, select: { sourceId: true, reversedBy: { select: { id: true } } } });
    for (const r of rows) if (r.sourceId) out.set(r.sourceId, { reversed: r.reversedBy !== null });
  }
  return out;
}

export interface UnpostedDocument extends Found {
  type: SourceType;
}

const inOrder = (a: UnpostedDocument, b: UnpostedDocument) => (a.dateKey === b.dateKey ? SOURCE_TYPES.indexOf(a.type) - SOURCE_TYPES.indexOf(b.type) : a.dateKey < b.dateKey ? -1 : 1);

/** Documents without a journal entry. One query at a time, so it also runs inside a transaction. */
export async function findUnposted(client: Client, businessId: string, range: Range, types: readonly SourceType[] = SOURCE_TYPES): Promise<UnpostedDocument[]> {
  const out: UnpostedDocument[] = [];
  for (const type of types) {
    const found = await SOURCES[type].find(client, businessId, range);
    const posted = await postedEntries(client, businessId, type, found.map((f) => f.id));
    for (const f of found) if (!posted.has(f.id)) out.push({ ...f, type });
  }
  return out.sort(inOrder);
}

/** What a person recognizes each document by. Documents that are no longer eligible are left out. */
export async function describeDocuments(client: Client, businessId: string, documents: readonly UnpostedDocument[]) {
  const map = await loadAccountMap(client, businessId);
  const out: { key: string; type: SourceType; dateKey: string; label: string; blocked: string | null }[] = [];
  for (const type of SOURCE_TYPES) {
    const ids = documents.filter((d) => d.type === type).map((d) => d.id);
    if (!ids.length) continue;
    for (const d of await SOURCES[type].load(client, businessId, ids, map)) out.push({ key: `${type}:${d.id}`, type, dateKey: d.dateKey, label: d.label, blocked: d.posting.ok ? null : d.posting.reason });
  }
  return out.sort((a, b) => (a.dateKey < b.dateKey ? -1 : a.dateKey > b.dateKey ? 1 : 0));
}

const SUMMARY_DAYS = 90;

/** Unposted documents by kind for the accounting home page, not older than the opening date. */
export async function unpostedSummary(actor: StaffActor, today: string) {
  await assertAccounting(actor, "accounting.view");
  const opening = await openingDateKey(db, actor.businessId);
  const earliest = addDays(today, 1 - SUMMARY_DAYS);
  const range = { from: opening && opening > earliest ? opening : earliest, to: today };
  const documents = range.from > range.to ? [] : await findUnposted(db, actor.businessId, range);
  return {
    ...range,
    total: documents.length,
    oldest: documents[0]?.dateKey ?? null,
    byType: SOURCE_TYPES.map((type) => ({ type, label: SOURCE_LABEL[type], count: documents.filter((d) => d.type === type).length })).filter((t) => t.count > 0),
  };
}

// ---------- Preview ----------

export interface PostingFilters {
  from: string;
  to: string;
  type?: string;
  page?: number;
}

export function postingRangeError(from: string, to: string): string | null {
  if (!parseDateKey(from) || !parseDateKey(to)) return "Enter both dates.";
  if (from > to) return "The first date cannot be after the last one.";
  return daysBetween(from, to) >= MAX_RANGE_DAYS ? "Choose a range of at most one year." : null;
}

/** Documents in the range that have no journal entry yet, with the entry each one would create. */
export async function previewPostings(actor: StaffActor, filters: PostingFilters) {
  await assertAccounting(actor, "accounting.view");
  const businessId = actor.businessId;
  const problem = postingRangeError(filters.from, filters.to);
  const range = { from: filters.from, to: filters.to };
  const types: readonly SourceType[] = filters.type && isSourceType(filters.type) ? [filters.type] : SOURCE_TYPES;
  const opening = await openingDateKey(db, businessId);
  const found = problem ? [] : await findUnposted(db, businessId, range, types);
  const unposted = opening ? found.filter((d) => d.dateKey >= opening) : found;
  const pageCount = Math.max(1, Math.ceil(unposted.length / POSTING_PAGE_SIZE));
  const page = Math.min(pageCount, Math.max(1, Math.floor(filters.page ?? 1)));
  const shown = unposted.slice((page - 1) * POSTING_PAGE_SIZE, page * POSTING_PAGE_SIZE);

  const [map, accounts, closed] = await Promise.all([
    Promise.all([loadAccountMap(db, businessId), activeLedgerPolicies(businessId)]).then(([m, policies]) => withPolicyAccounts(m, policies)),
    db.accountingAccount.findMany({ where: { businessId }, select: { id: true, code: true, name: true } }),
    db.fiscalPeriod.findMany({ where: { businessId, status: "CLOSED" }, select: { name: true, startsOn: true, endsOn: true } }),
  ]);
  const documents = new Map<string, SourceDocument>();
  await Promise.all(
    types.map(async (type) => {
      const ids = shown.filter((s) => s.type === type).map((s) => s.id);
      if (ids.length) for (const d of await SOURCES[type].load(db, businessId, ids, map)) documents.set(`${type}:${d.id}`, d);
    }),
  );
  const accountLabel = (id: string) => accounts.filter((a) => a.id === id).map((a) => `${a.code} ${a.name}`)[0] ?? "";
  return {
    error: problem,
    /** Documents dated before the opening balances: already in them, so never posted. */
    beforeOpening: opening && found.length > unposted.length ? { dateKey: opening, count: found.length - unposted.length } : null,
    total: unposted.length,
    page,
    pageCount,
    rows: shown.flatMap((s) => {
      const d = documents.get(`${s.type}:${s.id}`);
      if (!d) return [];
      const period = closed.find((p) => d.dateKey >= dateColumnKey(p.startsOn) && d.dateKey <= dateColumnKey(p.endsOn));
      const blocked = !d.posting.ok ? d.posting.reason : period ? `The period "${period.name}" is closed.` : null;
      return [
        {
          key: `${s.type}:${s.id}`,
          dateKey: d.dateKey,
          typeLabel: SOURCE_LABEL[s.type],
          label: d.label,
          lines: d.posting.ok ? d.posting.lines.map((l) => ({ account: accountLabel(l.accountId), debitMinor: l.debitMinor, creditMinor: l.creditMinor })) : [],
          notes: d.posting.ok ? d.posting.notes : [],
          blocked,
        },
      ];
    }),
  };
}

// ---------- Posting ----------

async function postOne(actor: StaffActor, type: SourceType, id: string): Promise<{ label: string; number: string }> {
  // Read outside the transaction (the policy table may not exist yet); a switched-off policy contributes no account.
  const policies = await activeLedgerPolicies(actor.businessId);
  return db.$transaction(async (tx) => {
    const map = await withPolicyAccounts(await loadAccountMap(tx, actor.businessId), policies, tx);
    const [document] = await SOURCES[type].load(tx, actor.businessId, [id], map);
    if (!document) throw new ConflictError("The document changed and is no longer ready to post.");
    if (!document.posting.ok) throw new DomainError(document.posting.reason, "NOT_POSTABLE");
    const source = { type, id };
    const entry = document.reversesEntryId
      ? await reverseEntryTx(tx, actor, document.reversesEntryId, { dateKey: document.dateKey, memo: document.label, source, reason: "Expense voided" })
      : await createEntryTx(tx, actor, { dateKey: document.dateKey, memo: document.label, lines: document.posting.lines, source });
    if (!document.reversesEntryId) await postEntryTx(tx, actor, entry.id);
    // Read after the entry number was taken: posting opening balances takes the same number lock, so neither can miss the other.
    const opening = await openingDateKey(tx, actor.businessId);
    if (opening && document.dateKey < opening) throw new DomainError(`It is dated before the opening balances (${opening}), which already include it.`, "BEFORE_OPENING");
    return { label: document.label, number: entry.number };
  }, HEAVY_TRANSACTION);
}

const postSchema = z.object({ keys: z.array(z.string().max(80)).min(1, "Choose at least one document").max(POSTING_PAGE_SIZE, `Post at most ${POSTING_PAGE_SIZE} documents at a time`) });

/**
 * Posts each selected document in its own transaction, rebuilt from the records at that moment (the
 * preview is never trusted). A document that cannot be posted is reported and does not stop the rest.
 */
export async function postDocuments(actor: StaffActor, raw: unknown) {
  await assertAccounting(actor, "accounting.post");
  const { keys } = postSchema.parse(raw);
  const posted: { label: string; number: string }[] = [];
  const skipped: { label: string; reason: string }[] = [];
  for (const key of new Set(keys)) {
    const [type = "", id = ""] = key.split(":");
    if (!isSourceType(type) || !id) {
      skipped.push({ label: "Unknown document", reason: "It is not a document that can be posted." });
      continue;
    }
    try {
      posted.push(await postOne(actor, type, id));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") skipped.push({ label: SOURCE_LABEL[type], reason: "Already posted." });
      else if (error instanceof DomainError) skipped.push({ label: SOURCE_LABEL[type], reason: error.message });
      else {
        logger.error({ err: error, sourceType: type, sourceId: id }, "automatic posting failed");
        skipped.push({ label: SOURCE_LABEL[type], reason: "Something went wrong. Nothing was posted for this document." });
      }
    }
  }
  return { posted, skipped };
}
