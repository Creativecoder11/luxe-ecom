import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { escapeCsvCell, toCsv, type CsvColumn } from "@/lib/csv";
import { db } from "@/lib/db/client";
import { formatDate } from "@/lib/format";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { isAssignedOnly, orderScopeWhere, scopedLocationIds, scopedWarehouseIds } from "@/modules/identity/scope";
import type { ReportPeriod } from "@/modules/reports/report-filters";
import { num, orderScopeSql, warehouseScopeSql, within } from "@/modules/reports/sql";
import { REMITTANCE_STATUS_LABEL } from "@/modules/shipments/remittance-rules";
import { EXPENSE_EXPORT_LIMIT, listExpensesForExport, type ExpenseFilters } from "./expense.service";
import { expenseMethodLabel } from "./rules";
import { assertBusinessWide, assertNotLocationLimited } from "./scope";

/** Read-only registers over records owned by couriers, payments and purchasing. No customer details. */

export const REGISTER_PAGE_SIZE = 50;

const dateOnly = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
type Page = { skip: number; take: number };
const pageOf = (page: number | undefined, total: number) => {
  const pageCount = Math.max(1, Math.ceil(total / REGISTER_PAGE_SIZE));
  const current = Math.min(Math.max(1, Math.floor(page ?? 1)), pageCount);
  return { page: current, pageCount, window: { skip: (current - 1) * REGISTER_PAGE_SIZE, take: REGISTER_PAGE_SIZE } };
};

// ---------- COD settlements ----------

function remittanceWhere(actor: StaffActor, period: ReportPeriod): Prisma.CodRemittanceWhereInput {
  return { businessId: actor.businessId, statementDate: { ...(period.fromDay ? { gte: dateOnly(period.fromDay) } : {}), lte: dateOnly(period.toDay) } };
}

async function settledWhere(actor: StaffActor, period: ReportPeriod): Promise<Prisma.PaymentWhereInput> {
  const range = { ...(period.start ? { gte: period.start } : {}), lt: period.end };
  return {
    order: { AND: [{ businessId: actor.businessId }, await orderScopeWhere(actor)] },
    method: "COD",
    status: { in: ["COD_COLLECTED", "REMITTED"] },
    OR: [{ collectedAt: range }, { remittedAt: range }],
  };
}

const findRemittances = (actor: StaffActor, period: ReportPeriod, page: Page) =>
  db.codRemittance.findMany({ where: remittanceWhere(actor, period), orderBy: [{ statementDate: "desc" }, { createdAt: "desc" }], ...page, include: { provider: { select: { name: true } } } });

const findSettled = async (actor: StaffActor, period: ReportPeriod, page: Page) =>
  db.payment.findMany({
    where: await settledWhere(actor, period),
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    ...page,
    select: { id: true, status: true, amountMinor: true, collectedAt: true, remittedAt: true, reference: true, order: { select: { id: true, number: true, currency: true, courierName: true } } },
  });

/**
 * Courier statements by statement date, and COD payments collected or remitted in the period. Staff limited
 * to assigned records get their orders' payments only: a statement covers everyone's parcels.
 */
export async function getSettlements(actor: StaffActor, period: ReportPeriod, pages: { remittances?: number; payments?: number }) {
  assertCan(actor, "finance.view");
  const [assignedOnly, locations, scope, settled] = await Promise.all([isAssignedOnly(actor), scopedLocationIds(actor), orderScopeSql(actor), settledWhere(actor, period)]);
  // Courier statements belong to no location either (S5.4, D-077).
  const statementsHidden = assignedOnly || locations !== null;
  const [remittanceCount, paymentCount] = await Promise.all([statementsHidden ? 0 : db.codRemittance.count({ where: remittanceWhere(actor, period) }), db.payment.count({ where: settled })]);
  const r = pageOf(pages.remittances, remittanceCount);
  const p = pageOf(pages.payments, paymentCount);
  const [remittances, payments, [final], [cod]] = await Promise.all([
    statementsHidden ? Promise.resolve<Awaited<ReturnType<typeof findRemittances>>>([]) : findRemittances(actor, period, r.window),
    findSettled(actor, period, p.window),
    statementsHidden
      ? Promise.resolve<{ received: bigint | null; charges: bigint | null; difference: bigint | null }[]>([])
      : db.$queryRaw<{ received: bigint | null; charges: bigint | null; difference: bigint | null }[]>`
      SELECT SUM("receivedMinor") AS received, SUM("chargesMinor") AS charges, SUM("differenceMinor") AS difference FROM cod_remittances
      WHERE "businessId" = ${actor.businessId} AND status::text IN ('RECONCILED', 'DISPUTED') AND "statementDate" <= ${period.toDay}::date
        ${period.fromDay ? Prisma.sql`AND "statementDate" >= ${period.fromDay}::date` : Prisma.empty}`,
    db.$queryRaw<{ collected: bigint | null; remitted: bigint | null }[]>`
      SELECT SUM(p."amountMinor") FILTER (WHERE p.status::text IN ('COD_COLLECTED', 'REMITTED') ${within('p."collectedAt"', period.start, period.end)}) AS collected,
             SUM(p."amountMinor") FILTER (WHERE p.status::text = 'REMITTED' ${within('p."remittedAt"', period.start, period.end)}) AS remitted
      FROM payments p JOIN orders o ON o.id = p."orderId"
      WHERE o."businessId" = ${actor.businessId} AND p.method::text = 'COD' ${scope}`,
  ]);
  return {
    /** True: courier statements are hidden and the payments are of assigned orders. */
    assignedOnly,
    /** True: courier statements are hidden (assigned-only or location-limited staff). */
    statementsHidden,
    remittances: { rows: remittances, total: remittanceCount, page: r.page, pageCount: r.pageCount },
    payments: { rows: payments, total: paymentCount, page: p.page, pageCount: p.pageCount },
    totals: { receivedMinor: num(final?.received), chargesMinor: num(final?.charges), differenceMinor: num(final?.difference), collectedMinor: num(cod?.collected), remittedMinor: num(cod?.remitted) },
  };
}

// ---------- Purchase cost ----------

async function receiptWhere(actor: StaffActor, period: ReportPeriod): Promise<Prisma.GoodsReceiptWhereInput> {
  const warehouseIds = await scopedWarehouseIds(actor);
  return { businessId: actor.businessId, ...(warehouseIds ? { warehouseId: { in: warehouseIds } } : {}), receivedAt: { ...(period.start ? { gte: period.start } : {}), lt: period.end } };
}

async function findReceipts(actor: StaffActor, period: ReportPeriod, page: Page) {
  const rows = await db.goodsReceipt.findMany({
    where: await receiptWhere(actor, period),
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    ...page,
    select: { id: true, number: true, receivedAt: true, purchaseOrder: { select: { id: true, number: true, supplier: { select: { name: true } } } }, warehouse: { select: { name: true } }, items: { select: { quantity: true, unitCostMinor: true } } },
  });
  return rows.map(({ items, ...r }) => ({
    ...r,
    units: items.reduce((n, i) => n + i.quantity, 0),
    costMinor: num(items.reduce((n, i) => n + BigInt(i.quantity) * BigInt(i.unitCostMinor), BigInt(0))),
  }));
}

/** Goods received at cost, dated by receipt (in the actor's warehouses). What was paid to suppliers is not part of it. */
export async function getPurchaseCosts(actor: StaffActor, period: ReportPeriod, page?: number) {
  assertCan(actor, "finance.view");
  await assertBusinessWide(actor);
  await assertNotLocationLimited(actor);
  const total = await db.goodsReceipt.count({ where: await receiptWhere(actor, period) });
  const p = pageOf(page, total);
  const warehouses = await warehouseScopeSql(actor, 'g."warehouseId"');
  const [rows, [sum]] = await Promise.all([
    findReceipts(actor, period, p.window),
    db.$queryRaw<{ cost: bigint | null; units: bigint | null }[]>`
      SELECT SUM(i.quantity::bigint * i."unitCostMinor")::bigint AS cost, SUM(i.quantity) AS units
      FROM goods_receipt_items i JOIN goods_receipts g ON g.id = i."receiptId"
      WHERE g."businessId" = ${actor.businessId} ${within('g."receivedAt"', period.start, period.end)} ${warehouses}`,
  ]);
  return { rows, total, page: p.page, pageCount: p.pageCount, costMinor: num(sum?.cost), units: num(sum?.units) };
}

// ---------- CSV ----------

export const FINANCE_EXPORTS = ["expenses", "remittances", "cod-payments", "purchases"] as const;
export type FinanceExport = (typeof FINANCE_EXPORTS)[number];

export function isFinanceExport(value: string | undefined): value is FinanceExport {
  return (FINANCE_EXPORTS as readonly string[]).includes(value ?? "");
}

const major = (minor: number) => minor / 100;
const day = (d: Date) => d.toISOString().slice(0, 10);
const localDay = (d: Date | null) => (d ? formatDate(d) : "");

/** null = the register's table does not exist yet. */
export async function exportFinanceCsv(actor: StaffActor, kind: FinanceExport, filters: Omit<ExpenseFilters, "period"> & { period: ReportPeriod }): Promise<{ csv: string; rowCount: number } | null> {
  assertCan(actor, "finance.view");
  assertCan(actor, "reports.export");
  // Same scope as the register pages. One row more than the limit, to say so when the file is cut off.
  if (kind !== "cod-payments") await assertBusinessWide(actor);
  // Expenses are limited by branch; statements and purchases belong to no location (D-077).
  if (kind === "remittances" || kind === "purchases") await assertNotLocationLimited(actor);
  const all: Page = { skip: 0, take: EXPENSE_EXPORT_LIMIT + 1 };
  const render = <Row>(rows: readonly Row[], columns: readonly CsvColumn<Row>[]) => {
    const kept = rows.slice(0, EXPENSE_EXPORT_LIMIT);
    const notice = rows.length > kept.length ? `${escapeCsvCell(`Only the first ${EXPENSE_EXPORT_LIMIT} rows are in this file. Choose a shorter period for the rest.`)}\r\n` : "";
    return { csv: `${toCsv(kept, columns)}${notice}`, rowCount: kept.length };
  };
  let result: { csv: string; rowCount: number };
  if (kind === "expenses") {
    const rows = await listExpensesForExport(actor, filters);
    if (rows === null) return null;
    result = render(rows, [
      { header: "number", value: (e) => e.number },
      { header: "spent_on", value: (e) => day(e.spentOn) },
      { header: "category", value: (e) => e.category.name },
      { header: "amount_bdt", value: (e) => major(e.amountMinor) },
      { header: "method", value: (e) => expenseMethodLabel(e.method) },
      { header: "payee", value: (e) => e.payee },
      { header: "reference", value: (e) => e.reference },
      { header: "note", value: (e) => e.note },
      { header: "recorded_by", value: (e) => e.recordedBy },
      { header: "voided", value: (e) => e.voidedAt !== null },
      { header: "void_reason", value: (e) => e.voidReason },
      { header: "branch", value: (e) => e.branch },
    ]);
  } else if (kind === "remittances") {
    result = render(await findRemittances(actor, filters.period, all), [
      { header: "number", value: (r) => r.number },
      { header: "courier", value: (r) => r.provider.name },
      { header: "statement", value: (r) => r.statementRef },
      { header: "statement_date", value: (r) => day(r.statementDate) },
      { header: "status", value: (r) => REMITTANCE_STATUS_LABEL[r.status] ?? r.status },
      { header: "expected_bdt", value: (r) => major(r.expectedMinor) },
      { header: "received_bdt", value: (r) => major(r.receivedMinor) },
      { header: "charges_bdt", value: (r) => major(r.chargesMinor) },
      { header: "difference_bdt", value: (r) => major(r.differenceMinor) },
    ]);
  } else if (kind === "cod-payments") {
    result = render(await findSettled(actor, filters.period, all), [
      { header: "order_number", value: (p) => p.order.number },
      { header: "courier", value: (p) => p.order.courierName },
      { header: "amount_bdt", value: (p) => major(p.amountMinor) },
      { header: "status", value: (p) => (p.status === "REMITTED" ? "Remitted" : "Collected, not remitted") },
      { header: "collected_on", value: (p) => localDay(p.collectedAt) },
      { header: "remitted_on", value: (p) => localDay(p.remittedAt) },
      { header: "reference", value: (p) => p.reference },
    ]);
  } else {
    result = render(await findReceipts(actor, filters.period, all), [
      { header: "receipt", value: (r) => r.number },
      { header: "received_on", value: (r) => localDay(r.receivedAt) },
      { header: "purchase_order", value: (r) => r.purchaseOrder?.number },
      { header: "supplier", value: (r) => r.purchaseOrder?.supplier.name },
      { header: "warehouse", value: (r) => r.warehouse.name },
      { header: "units", value: (r) => r.units },
      { header: "cost_bdt", value: (r) => major(r.costMinor) },
    ]);
  }
  await db.$transaction((tx) => recordAudit(tx, actor, { action: "finance.exported", entityType: "FinanceRegister", entityId: kind, after: { rows: result.rowCount, from: filters.period.fromDay, to: filters.period.toDay, ...(kind === "expenses" ? { locationId: filters.locationId ?? null } : {}) } }));
  return result;
}
