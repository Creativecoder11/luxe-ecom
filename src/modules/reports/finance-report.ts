import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { getExpenseTotals } from "@/modules/finance/expense.service";
import type { StaffActor } from "@/modules/identity/actor";
import { BUSINESS_WIDE_HIDDEN } from "@/modules/finance/scope";
import { isAssignedOnly, scopedWarehouseIds } from "@/modules/identity/scope";
import { OUTSTANDING_PAYMENT } from "@/modules/payments/transitions";
import { assertReport } from "./access";
import { NOT_MIGRATED, OPERATIONAL_NOTICE, type ReportMetric, type ReportResult, type ReportTable } from "./report-definitions";
import { bucketKeys, bucketLabel, type ReportFilters } from "./report-filters";
import { bucket, num, orderScopeSql, warehouseScopeSql, within } from "./sql";

type MonthAmount = { month: string; amount: bigint | null };
type PurchaseRow = { month: string; supplierId: string | null; supplier: string | null; units: bigint; amount: bigint };

/** Refund payouts by completion; null while the refunds table does not exist. */
async function refundsPaid(businessId: string, start: Date | null, end: Date, scope: Prisma.Sql): Promise<number | null> {
  const exists = await orIfTableMissing(async (client) => {
    await client.refund.findFirst({ select: { id: true } });
    return true;
  }, false);
  if (!exists) return null;
  const [row] = await db.$queryRaw<{ amount: bigint | null }[]>`
    SELECT SUM(r."amountMinor") AS amount FROM refunds r
    WHERE r."businessId" = ${businessId} AND r.status::text = 'SUCCEEDED' ${within('r."completedAt"', start, end)} ${scope}`;
  return num(row?.amount);
}

export async function getFinanceReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  assertReport(actor, "finance");
  const businessId = actor.businessId;
  const { start, end } = f.period;
  // Purchases and expenses belong to no order: hidden for staff limited to assigned records.
  const [assignedOnly, warehouseIds, scope, refundScope, warehouses] = await Promise.all([
    isAssignedOnly(actor),
    scopedWarehouseIds(actor),
    orderScopeSql(actor),
    orderScopeSql(actor, 'r."orderId"'),
    warehouseScopeSql(actor, 'g."warehouseId"'),
  ]);
  const [collected, remitted, outstanding, purchases, charges, returns, refunds, expenses] = await Promise.all([
    db.$queryRaw<MonthAmount[]>`
      SELECT ${bucket('p."collectedAt"', "month")} AS month, SUM(p."amountMinor") AS amount
      FROM payments p JOIN orders o ON o.id = p."orderId"
      WHERE o."businessId" = ${businessId} AND p.method::text = 'COD' AND p.status::text IN ('COD_COLLECTED', 'REMITTED') ${within('p."collectedAt"', start, end)} ${scope} GROUP BY 1`,
    db.$queryRaw<MonthAmount[]>`
      SELECT ${bucket('p."remittedAt"', "month")} AS month, SUM(p."amountMinor") AS amount
      FROM payments p JOIN orders o ON o.id = p."orderId"
      WHERE o."businessId" = ${businessId} AND p.method::text = 'COD' AND p.status::text = 'REMITTED' ${within('p."remittedAt"', start, end)} ${scope} GROUP BY 1`,
    db.$queryRaw<{ status: string; amount: bigint | null; k: bigint }[]>`
      SELECT p.status::text AS status, SUM(p."amountMinor") AS amount, COUNT(*) AS k
      FROM payments p JOIN orders o ON o.id = p."orderId"
      WHERE o."businessId" = ${businessId} AND p.method::text = 'COD' AND p.status::text = ANY(${[...OUTSTANDING_PAYMENT] as string[]}) ${scope} GROUP BY 1`,
    assignedOnly
      ? Promise.resolve<PurchaseRow[]>([])
      : db.$queryRaw<PurchaseRow[]>`
      SELECT ${bucket('g."receivedAt"', "month")} AS month, s.id AS "supplierId", s.name AS supplier, SUM(i.quantity) AS units, SUM(i.quantity::bigint * i."unitCostMinor")::bigint AS amount
      FROM goods_receipt_items i JOIN goods_receipts g ON g.id = i."receiptId"
      LEFT JOIN purchase_orders po ON po.id = g."purchaseOrderId" LEFT JOIN suppliers s ON s.id = po."supplierId"
      WHERE g."businessId" = ${businessId} ${within('g."receivedAt"', start, end)} ${warehouses} GROUP BY 1, 2, 3`,
    db.$queryRaw<MonthAmount[]>`
      SELECT ${bucket('c."createdAt"', "month")} AS month, SUM(c."amountMinor") AS amount
      FROM courier_charges c JOIN shipments s ON s.id = c."shipmentId" JOIN orders o ON o.id = s."orderId"
      WHERE s."businessId" = ${businessId} AND c."voidedAt" IS NULL ${within('c."createdAt"', start, end)} ${scope} GROUP BY 1`,
    db.$queryRaw<MonthAmount[]>`
      SELECT ${bucket('r."closedAt"', "month")} AS month, SUM(r."refundMinor") AS amount
      FROM return_requests r WHERE r."businessId" = ${businessId} AND r.status::text = 'COMPLETED' ${within('r."closedAt"', start, end)} ${refundScope} GROUP BY 1`,
    refundsPaid(businessId, start, end, refundScope),
    assignedOnly ? null : getExpenseTotals(actor, f.period),
  ]);

  const byMonth = (rows: MonthAmount[]) => new Map(rows.map((r) => [r.month, num(r.amount)]));
  const total = (map: Map<string, number>) => [...map.values()].reduce((a, b) => a + b, 0);
  const collectedBy = byMonth(collected);
  const remittedBy = byMonth(remitted);
  const chargesBy = byMonth(charges);
  const returnsBy = byMonth(returns);
  const purchasesBy = new Map<string, number>();
  const suppliers = new Map<string, { name: string; units: number; amount: number }>();
  for (const p of purchases) {
    const amount = num(p.amount);
    purchasesBy.set(p.month, (purchasesBy.get(p.month) ?? 0) + amount);
    const key = p.supplierId ?? "none";
    const entry = suppliers.get(key) ?? { name: p.supplier ?? "Without a purchase order", units: 0, amount: 0 };
    entry.units += num(p.units);
    entry.amount += amount;
    suppliers.set(key, entry);
  }
  const expensesBy = expenses?.byMonth ?? null;
  const found = [collectedBy, remittedBy, chargesBy, returnsBy, purchasesBy, expensesBy ?? new Map<string, number>()].flatMap((m) => [...m.keys()]).sort();
  const firstMonth = f.period.fromDay?.slice(0, 7) ?? found[0];
  const months = found.length > 0 && firstMonth ? bucketKeys(`${firstMonth}-01`, f.period.toDay, "month") : [];
  const outstandingTotal = outstanding.reduce((n, o) => n + num(o.amount), 0);
  const outstandingOf = (status: string) => outstanding.find((o) => o.status === status);
  const expenseNote = expenses === null ? `Expenses are ${NOT_MIGRATED}` : undefined;
  const refundNote = refunds === null ? `Refund payouts are ${NOT_MIGRATED}` : undefined;

  /** Business-wide metrics, tables and columns, by key. */
  const shown = (key: string) => !assignedOnly || !["purchases", "suppliers", "expenses"].includes(key);
  const metrics: ReportMetric[] = [
      { metric: "codCollected", value: total(collectedBy), format: "money" },
      { metric: "codRemitted", value: total(remittedBy), format: "money" },
      { metric: "codOutstanding", value: outstandingTotal, format: "money", note: "as of now" },
      { metric: "purchases", value: total(purchasesBy), format: "money", note: warehouseIds ? "Your warehouses only" : undefined },
      { metric: "courierCharges", value: total(chargesBy), format: "money" },
      { metric: "expenses", value: expenses?.totalMinor ?? null, format: "money", note: expenseNote },
      { metric: "returns", value: total(returnsBy), format: "money" },
      { metric: "refundsPaid", value: refunds, format: "money", note: refundNote },
  ];
  const tables: ReportTable[] = [
      {
        key: "months",
        title: "By month",
        description: "Cash movements and costs side by side. The columns must not be added up into a profit.",
        columns: [
          { key: "month", label: "Month", format: "text" },
          { key: "collected", label: "COD collected", format: "money" },
          { key: "remitted", label: "COD remitted", format: "money" },
          { key: "purchases", label: "Purchases received", format: "money" },
          { key: "charges", label: "Courier charges", format: "money" },
          { key: "expenses", label: "Expenses", format: "money" },
          { key: "returns", label: "Returns recorded", format: "money" },
        ],
        rows: months
          .map((m) => ({
            key: m,
            cells: {
              month: bucketLabel(m),
              collected: collectedBy.get(m) ?? 0,
              remitted: remittedBy.get(m) ?? 0,
              purchases: purchasesBy.get(m) ?? 0,
              charges: chargesBy.get(m) ?? 0,
              expenses: expensesBy ? (expensesBy.get(m) ?? 0) : null,
              returns: returnsBy.get(m) ?? 0,
            },
          }))
          .reverse(),
        total: { month: "Total", collected: total(collectedBy), remitted: total(remittedBy), purchases: total(purchasesBy), charges: total(chargesBy), expenses: expenses?.totalMinor ?? null, returns: total(returnsBy) },
        emptyText: "Nothing recorded in this period.",
      },
      {
        key: "outstanding",
        title: "COD outstanding now",
        columns: [
          { key: "state", label: "State", format: "text" },
          { key: "payments", label: "Payments", format: "count" },
          { key: "amount", label: "Amount", format: "money" },
        ],
        rows: outstanding.length
          ? [
              { key: "COD_COLLECTION_PENDING", cells: { state: "With the courier, not collected", payments: num(outstandingOf("COD_COLLECTION_PENDING")?.k), amount: num(outstandingOf("COD_COLLECTION_PENDING")?.amount) } },
              { key: "COD_COLLECTED", cells: { state: "Collected, not remitted", payments: num(outstandingOf("COD_COLLECTED")?.k), amount: num(outstandingOf("COD_COLLECTED")?.amount) } },
            ]
          : [],
        total: { state: "Total", payments: outstanding.reduce((n, o) => n + num(o.k), 0), amount: outstandingTotal },
        emptyText: "No COD is outstanding.",
      },
      {
        key: "suppliers",
        title: "Purchases received by supplier",
        columns: [
          { key: "name", label: "Supplier", format: "text" },
          { key: "units", label: "Units", format: "count" },
          { key: "amount", label: "Cost", format: "money" },
        ],
        rows: [...suppliers].map(([key, s]) => ({ key, cells: { name: s.name, units: s.units, amount: s.amount } })).sort((a, b) => b.cells.amount - a.cells.amount),
        total: { name: "Total", units: [...suppliers.values()].reduce((n, s) => n + s.units, 0), amount: total(purchasesBy) },
        emptyText: "No goods were received in this period.",
      },
      {
        key: "expenses",
        title: "Expenses by category",
        columns: [
          { key: "name", label: "Category", format: "text" },
          { key: "entries", label: "Entries", format: "count" },
          { key: "amount", label: "Amount", format: "money" },
        ],
        rows: (expenses?.byCategory ?? []).map((c) => ({ key: c.id, cells: { name: c.name, entries: c.count, amount: c.amountMinor } })),
        total: { name: "Total", entries: (expenses?.byCategory ?? []).reduce((n, c) => n + c.count, 0), amount: expenses?.totalMinor ?? null },
        emptyText: expenses === null ? `Expenses are ${NOT_MIGRATED}.` : "No expenses in this period.",
      },
  ];
  return {
    metrics: metrics.filter((m) => shown(m.metric)),
    charts: [],
    tables: tables.filter((t) => shown(t.key)).map((t) => ({ ...t, columns: t.columns.filter((c) => shown(c.key)) })),
    notes: [
      OPERATIONAL_NOTICE,
      ...(assignedOnly ? [BUSINESS_WIDE_HIDDEN] : []),
      ...(warehouseIds && !assignedOnly ? ["Purchases received cover the warehouses your account may use."] : []),
      "Goods received, courier charges and expenses are dated when recorded or spent, not matched to the sales they relate to.",
    ],
  };
}
