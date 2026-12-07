import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { businessToday } from "@/lib/calendar-day";
import { db } from "@/lib/db/client";
import { accountScope, commissionScope, repScope } from "@/modules/distribution/rep-scope";
import { BUSINESS_WIDE_HIDDEN } from "@/modules/finance/scope";
import type { StaffActor } from "@/modules/identity/actor";
import { isAssignedOnly, scopedAssignees, scopedLocationIds, scopedWarehouseIds } from "@/modules/identity/scope";
import { LC_STATUS, lcExpiry, toBdtMinor, TRADE_DIRECTION, TRADE_STATUS } from "@/modules/trade/rules";
import { assertReport } from "./access";
import { ratioPercent } from "./definitions";
import { reportDefinition, type ReportKey, type ReportResult, type ReportRow } from "./report-definitions";
import type { ReportFilters } from "./report-filters";
import { NON_REVENUE, num, orderScopeSql, warehouseScopeSql, within } from "./sql";

/** Reports of flagged modules (PRD §15). report.service.ts checks the module switch before calling them. */

const average = (total: number, count: number) => (count ? Math.round(total / count) : null);

/** Figures that belong to no order or assignee, for staff who only see assigned records. */
function hiddenReport(key: ReportKey): ReportResult {
  return { metrics: reportDefinition(key).metrics.map((metric) => ({ metric, value: null, format: "count" as const })), charts: [], tables: [], notes: [BUSINESS_WIDE_HIDDEN] };
}

const periodWhere = (f: ReportFilters) => ({ ...(f.period.start ? { gte: f.period.start } : {}), lt: f.period.end });

// ---------- POS ----------

interface TillRow {
  locationId: string;
  location: string;
  cashierId: string;
  receipts: bigint;
  total: bigint | null;
}

/** Limited to the actor's locations; staff who only see assigned records get their own shifts' figures. */
export async function getPosReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  assertReport(actor, "pos");
  const [locations, cashiers] = await Promise.all([scopedLocationIds(actor), scopedAssignees(actor)]);
  const scope = Prisma.sql`${locations ? Prisma.sql`AND rg."locationId" = ANY(${locations}::text[])` : Prisma.empty} ${f.branchId ? Prisma.sql`AND rg."locationId" = ${f.branchId}` : Prisma.empty} ${cashiers ? Prisma.sql`AND sh."cashierId" = ANY(${cashiers}::text[])` : Prisma.empty}`;
  const till = Prisma.sql`JOIN pos_registers rg ON rg.id = sh."registerId" JOIN retail_locations loc ON loc.id = rg."locationId"`;
  const [sales, refunds, shifts] = await Promise.all([
    db.$queryRaw<TillRow[]>`
      SELECT loc.id AS "locationId", loc.name AS location, sh."cashierId", COUNT(*) AS receipts, SUM(o."totalMinor") AS total
      FROM pos_sales ps JOIN orders o ON o.id = ps."orderId" JOIN pos_shifts sh ON sh.id = ps."shiftId" ${till}
      WHERE o."businessId" = ${actor.businessId} AND o.status::text <> ALL(${NON_REVENUE}) ${within('ps."createdAt"', f.period.start, f.period.end)} ${scope}
      GROUP BY 1, 2, 3`,
    db.$queryRaw<{ locationId: string; location: string; cashierId: string; refunds: bigint; total: bigint | null }[]>`
      SELECT loc.id AS "locationId", loc.name AS location, sh."cashierId", COUNT(*) AS refunds, SUM(r."amountMinor") AS total
      FROM refunds r JOIN pos_shifts sh ON sh.id = r."posShiftId" ${till}
      WHERE r."businessId" = ${actor.businessId} AND r.status::text = 'SUCCEEDED' ${within('r."completedAt"', f.period.start, f.period.end)} ${scope}
      GROUP BY 1, 2, 3`,
    db.$queryRaw<{ id: string; number: string; location: string; cashierId: string; closedAt: Date; expected: number | null; counted: number | null; difference: number | null }[]>`
      SELECT sh.id, sh.number, loc.name AS location, sh."cashierId", sh."closedAt", sh."expectedCashMinor" AS expected, sh."countedCashMinor" AS counted, sh."differenceMinor" AS difference
      FROM pos_shifts sh ${till}
      WHERE sh."businessId" = ${actor.businessId} AND sh.status::text = 'CLOSED' ${within('sh."closedAt"', f.period.start, f.period.end)} ${scope}
      ORDER BY sh."closedAt" DESC LIMIT 1000`,
  ]);
  const ids = [...new Set([...sales, ...refunds, ...shifts].map((r) => r.cashierId))];
  const names = new Map((ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : []).map((u) => [u.id, u.name]));
  const cashier = (id: string) => names.get(id) ?? "Former staff";
  const group = (keyOf: (r: { locationId: string; cashierId: string }) => string, labelOf: (r: { location: string; cashierId: string }) => string): ReportRow[] => {
    const rows = new Map<string, { label: string; receipts: number; total: number; refunds: number }>();
    const get = (r: TillRow | (typeof refunds)[number]) => {
      const key = keyOf(r);
      const row = rows.get(key) ?? { label: labelOf(r), receipts: 0, total: 0, refunds: 0 };
      rows.set(key, row);
      return row;
    };
    for (const s of sales) {
      const row = get(s);
      row.receipts += num(s.receipts);
      row.total += num(s.total);
    }
    for (const r of refunds) get(r).refunds += num(r.total);
    return [...rows.entries()].sort(([, a], [, b]) => b.total - a.total || a.label.localeCompare(b.label)).map(([key, r]) => ({ key, cells: { label: r.label, receipts: r.receipts, total: r.total, refunds: r.refunds, net: r.total - r.refunds, aov: average(r.total, r.receipts) } }));
  };
  const total = sales.reduce((n, s) => n + num(s.total), 0);
  const receipts = sales.reduce((n, s) => n + num(s.receipts), 0);
  const refunded = refunds.reduce((n, r) => n + num(r.total), 0);
  const columns = (label: string) => [
    { key: "label", label, format: "text" as const },
    { key: "receipts", label: "Receipts", format: "count" as const },
    { key: "total", label: "Till sales", format: "money" as const },
    { key: "refunds", label: "Refunds", format: "money" as const },
    { key: "net", label: "Sales less refunds", format: "money" as const },
    { key: "aov", label: "Average sale", format: "money" as const },
  ];
  const totals = { label: "Total", receipts, total, refunds: refunded, net: total - refunded, aov: average(total, receipts) };
  return {
    metrics: [
      { metric: "tillSales", value: total, format: "money" },
      { metric: "tillReceipts", value: receipts, format: "count" },
      { metric: "aov", value: average(total, receipts), format: "money", note: "Till sales only" },
      { metric: "tillRefunds", value: refunded, format: "money" },
      { metric: "cashDifference", value: shifts.reduce((n, s) => n + (s.difference ?? 0), 0), format: "money" },
    ],
    charts: [],
    tables: [
      { key: "locations", title: "By location", columns: columns("Location"), rows: group((r) => r.locationId, (r) => r.location), total: totals, emptyText: "No till sales or refunds in this period." },
      { key: "cashiers", title: "By cashier", columns: columns("Cashier"), rows: group((r) => r.cashierId, (r) => cashier(r.cashierId)), total: totals, emptyText: "No till sales or refunds in this period." },
      {
        key: "shifts",
        title: "Closed shifts",
        columns: [
          { key: "number", label: "Shift", format: "text" },
          { key: "location", label: "Location", format: "text" },
          { key: "cashier", label: "Cashier", format: "text" },
          { key: "expected", label: "Expected cash", format: "money" },
          { key: "counted", label: "Counted cash", format: "money" },
          { key: "difference", label: "Difference", format: "money" },
        ],
        rows: shifts.map((s) => ({ key: s.id, href: `/admin/pos/shifts/${s.id}`, cells: { number: s.number, location: s.location, cashier: cashier(s.cashierId), expected: s.expected, counted: s.counted, difference: s.difference } })),
        emptyText: "No shift was closed in this period.",
      },
    ],
    notes: [...(cashiers ? [cashiers.length === 1 ? "Your assigned records only: your own shifts." : "Your team's shifts only."] : []), ...(shifts.length === 1000 ? ["Only the latest 1,000 closed shifts are listed and counted in the cash difference."] : [])],
  };
}

// ---------- Wholesale and distribution ----------

/** Managers see every account; a sales rep only their own dealers and commissions (rep-scope.ts). */
export async function getDistributionReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  assertReport(actor, "distribution");
  const [scope, assignedOnly, orderScope] = await Promise.all([repScope(actor), isAssignedOnly(actor), orderScopeSql(actor)]);
  const [accounts, orders, accrued, paid] = await Promise.all([
    db.wholesaleAccount.findMany({ where: { AND: [{ businessId: actor.businessId }, accountScope(scope)] }, select: { id: true, customerId: true, companyName: true, balanceMinor: true, dealer: { select: { code: true, salesRep: { select: { user: { select: { name: true } } } } } } } }),
    db.$queryRaw<{ customerId: string; orders: bigint; total: bigint | null }[]>`
      SELECT o."customerId", COUNT(*) AS orders, SUM(o."totalMinor") AS total FROM orders o
      WHERE o."businessId" = ${actor.businessId} AND o.source::text = 'WHOLESALE' AND o.status::text <> ALL(${NON_REVENUE}) ${within('o."placedAt"', f.period.start, f.period.end)} ${orderScope}
      GROUP BY 1`,
    db.commissionEntry.groupBy({ by: ["salesRepId"], where: { AND: [{ businessId: actor.businessId, status: { not: "REVERSED" }, createdAt: periodWhere(f) }, commissionScope(scope)] }, _sum: { amountMinor: true, baseMinor: true }, _count: { _all: true } }),
    db.commissionEntry.groupBy({ by: ["salesRepId"], where: { AND: [{ businessId: actor.businessId, status: "PAID", paidAt: periodWhere(f) }, commissionScope(scope)] }, _sum: { amountMinor: true } }),
  ]);
  const byCustomer = new Map(orders.map((o) => [o.customerId, o]));
  const rows = accounts.map((a) => ({ a, orders: num(byCustomer.get(a.customerId)?.orders), total: num(byCustomer.get(a.customerId)?.total), balance: num(a.balanceMinor) })).filter((r) => r.orders > 0 || r.balance !== 0);
  rows.sort((x, y) => y.total - x.total || x.a.companyName.localeCompare(y.a.companyName));
  const sum = (pick: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + pick(r), 0);
  const repIds = [...new Set([...accrued, ...paid].map((c) => c.salesRepId))];
  const reps = new Map((repIds.length ? await db.salesRep.findMany({ where: { id: { in: repIds } }, select: { id: true, code: true, user: { select: { name: true } } } }) : []).map((r) => [r.id, `${r.user.name} (${r.code})`]));
  // A balance is not a record assigned to anyone.
  const balances = assignedOnly ? null : sum((r) => r.balance);
  const accruedMinor = accrued.reduce((n, c) => n + (c._sum.amountMinor ?? 0), 0);
  const paidMinor = paid.reduce((n, c) => n + (c._sum.amountMinor ?? 0), 0);
  return {
    metrics: [
      { metric: "wholesaleOrders", value: sum((r) => r.orders), format: "count" },
      { metric: "wholesaleValue", value: sum((r) => r.total), format: "money" },
      { metric: "accountBalances", value: balances, format: "money" },
      { metric: "commissionsAccrued", value: accruedMinor, format: "money" },
      { metric: "commissionsPaid", value: paidMinor, format: "money" },
    ],
    charts: [],
    tables: [
      {
        key: "accounts",
        title: "By account",
        columns: [
          { key: "account", label: "Account", format: "text" },
          { key: "dealer", label: "Dealer", format: "text" },
          { key: "rep", label: "Sales rep now", format: "text" },
          { key: "orders", label: "Orders", format: "count" },
          { key: "total", label: "Value", format: "money" },
          { key: "balance", label: "Balance now", format: "money" },
        ],
        rows: rows.map(({ a, orders: count, total, balance }) => ({ key: a.id, href: `/admin/wholesale/accounts/${a.id}`, cells: { account: a.companyName, dealer: a.dealer?.code ?? null, rep: a.dealer?.salesRep?.user.name ?? null, orders: count, total, balance: assignedOnly ? null : balance } })),
        total: { account: "Total", orders: sum((r) => r.orders), total: sum((r) => r.total), balance: balances },
        emptyText: "No wholesale orders in this period and no balances.",
      },
      {
        key: "reps",
        title: "Commissions by sales rep",
        columns: [
          { key: "rep", label: "Sales rep", format: "text" },
          { key: "entries", label: "Orders", format: "count" },
          { key: "base", label: "Commission base", format: "money" },
          { key: "accrued", label: "Accrued", format: "money" },
          { key: "paid", label: "Paid", format: "money" },
        ],
        rows: repIds
          .map((id) => ({ id, entry: accrued.find((c) => c.salesRepId === id), paid: paid.find((c) => c.salesRepId === id)?._sum.amountMinor ?? 0 }))
          .map(({ id, entry, paid: paidOf }) => ({ key: id, cells: { rep: reps.get(id) ?? "Former rep", entries: entry?._count._all ?? 0, base: entry?._sum.baseMinor ?? 0, accrued: entry?._sum.amountMinor ?? 0, paid: paidOf } }))
          .sort((x, y) => y.cells.accrued - x.cells.accrued),
        total: { rep: "Total", entries: accrued.reduce((n, c) => n + c._count._all, 0), base: accrued.reduce((n, c) => n + (c._sum.baseMinor ?? 0), 0), accrued: accruedMinor, paid: paidMinor },
        emptyText: "No commissions in this period.",
      },
    ],
    notes: [...(scope.all ? [] : ["Your own dealers and commissions only."]), ...(assignedOnly ? ["Orders are limited to those assigned to you; account balances are hidden because they cannot be."] : [])],
  };
}

// ---------- Production ----------

export async function getProductionReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  assertReport(actor, "production");
  if (await isAssignedOnly(actor)) return hiddenReport("production");
  const rows = await db.$queryRaw<{ variantId: string; sku: string; title: string; orders: bigint; planned: bigint; produced: bigint; rejected: bigint; material: bigint | null; other: bigint | null }[]>`
    SELECT v.id AS "variantId", v.sku, p.title, COUNT(*) AS orders, SUM(w."plannedQty") AS planned, SUM(w."producedQty") AS produced, SUM(w."rejectedQty") AS rejected,
           SUM(w."materialCostMinor")::bigint AS material, SUM(w."otherCostMinor")::bigint AS other
    FROM work_orders w JOIN boms b ON b.id = w."bomId" JOIN product_variants v ON v.id = b."variantId" JOIN products p ON p.id = v."productId"
    WHERE w."businessId" = ${actor.businessId} AND w.status::text = 'COMPLETED' ${within('w."completedAt"', f.period.start, f.period.end)}
      ${f.warehouseId ? Prisma.sql`AND w."warehouseId" = ${f.warehouseId}` : Prisma.empty} ${await warehouseScopeSql(actor, 'w."warehouseId"')}
    GROUP BY 1, 2, 3 ORDER BY produced DESC, v.sku`;
  const data = rows.map((r) => ({ key: r.variantId, product: `${r.title} (${r.sku})`, orders: num(r.orders), planned: num(r.planned), produced: num(r.produced), rejected: num(r.rejected), material: num(r.material), other: num(r.other) }));
  const t = data.reduce((a, d) => ({ orders: a.orders + d.orders, planned: a.planned + d.planned, produced: a.produced + d.produced, rejected: a.rejected + d.rejected, material: a.material + d.material, other: a.other + d.other }), { orders: 0, planned: 0, produced: 0, rejected: 0, material: 0, other: 0 });
  const cells = (d: typeof t) => ({ orders: d.orders, planned: d.planned, produced: d.produced, rejected: d.rejected, rejectRate: ratioPercent(d.rejected, d.produced + d.rejected), material: d.material, other: d.other, cost: d.material + d.other, unit: average(d.material + d.other, d.produced) });
  return {
    metrics: [
      { metric: "workOrders", value: t.orders, format: "count" },
      { metric: "unitsProduced", value: t.produced, format: "count" },
      { metric: "unitsRejected", value: t.rejected, format: "count" },
      { metric: "rejectRate", value: ratioPercent(t.rejected, t.produced + t.rejected), format: "percent" },
      { metric: "productionCost", value: t.material + t.other, format: "money" },
    ],
    charts: [],
    tables: [
      {
        key: "products",
        title: "By product",
        columns: [
          { key: "product", label: "Product", format: "text" },
          { key: "orders", label: "Work orders", format: "count" },
          { key: "planned", label: "Planned", format: "count" },
          { key: "produced", label: "Produced", format: "count" },
          { key: "rejected", label: "Rejected", format: "count" },
          { key: "rejectRate", label: "Reject rate", format: "percent" },
          { key: "material", label: "Material cost", format: "money" },
          { key: "other", label: "Other cost", format: "money" },
          { key: "cost", label: "Total cost", format: "money" },
          { key: "unit", label: "Cost per good unit", format: "money" },
        ],
        rows: data.map((d) => ({ key: d.key, cells: { product: d.product, ...cells(d) } })),
        total: { product: "Total", ...cells(t) },
        emptyText: "No work order was completed in this period.",
      },
    ],
    notes: ["Cost per good unit here divides the period's total cost; each work order's own unit cost went into stock when it was completed."],
  };
}

// ---------- Import and export ----------

export async function getTradeReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  assertReport(actor, "trade");
  if ((await isAssignedOnly(actor)) || (await scopedWarehouseIds(actor))) return hiddenReport("trade");
  const [shipments, lcs] = await Promise.all([
    db.importExportShipment.findMany({
      where: { businessId: actor.businessId, createdAt: periodWhere(f) },
      orderBy: { createdAt: "desc" },
      select: { id: true, number: true, direction: true, status: true, fxRate: true, counterparty: true, supplier: { select: { name: true } }, landedCostItems: { select: { kind: true, currency: true, amountMinor: true } } },
    }),
    db.lcDocumentReference.findMany({ where: { businessId: actor.businessId, status: { in: ["REQUESTED", "OPENED"] }, expiresOn: { not: null } }, orderBy: { expiresOn: "asc" }, select: { id: true, lcNumber: true, bankName: true, status: true, expiresOn: true, shipment: { select: { number: true } } } }),
  ]);
  let withoutRate = 0;
  const kinds = new Map<string, { items: number; total: number }>();
  const costOf = new Map<string, number>();
  for (const s of shipments) {
    for (const c of s.landedCostItems) {
      const bdt = toBdtMinor(c.amountMinor, c.currency, s.fxRate?.toString() ?? null);
      if (bdt === null) {
        withoutRate++;
        continue;
      }
      const kind = kinds.get(c.kind) ?? { items: 0, total: 0 };
      kind.items++;
      kind.total += num(bdt);
      kinds.set(c.kind, kind);
      costOf.set(s.id, (costOf.get(s.id) ?? 0) + num(bdt));
    }
  }
  const total = [...kinds.values()].reduce((n, k) => n + k.total, 0);
  const today = businessToday();
  const expiring = lcs.map((l) => ({ ...l, day: l.expiresOn!.toISOString().slice(0, 10) })).map((l) => ({ ...l, expiry: lcExpiry({ status: l.status, expiresOn: l.day }, today) })).filter((l) => l.expiry !== null);
  return {
    metrics: [
      { metric: "tradeShipments", value: shipments.length, format: "count" },
      { metric: "landedCost", value: total, format: "money" },
      { metric: "landedWithoutRate", value: withoutRate, format: "count" },
      { metric: "lcExpiring", value: expiring.length, format: "count" },
    ],
    charts: [],
    tables: [
      {
        key: "shipments",
        title: "Shipments",
        columns: [
          { key: "number", label: "Shipment", format: "text" },
          { key: "direction", label: "Direction", format: "text" },
          { key: "status", label: "Status", format: "text" },
          { key: "party", label: "Supplier or counterparty", format: "text" },
          { key: "cost", label: "Landed cost in BDT", format: "money" },
        ],
        rows: shipments.map((s) => ({ key: s.id, href: `/admin/import-export/${s.id}`, cells: { number: s.number, direction: TRADE_DIRECTION[s.direction], status: TRADE_STATUS[s.status].label, party: s.supplier?.name ?? s.counterparty, cost: costOf.get(s.id) ?? 0 } })),
        total: { number: "Total", cost: total },
        emptyText: "No shipments in this period.",
      },
      {
        key: "costs",
        title: "Landed cost by kind",
        columns: [
          { key: "kind", label: "Kind", format: "text" },
          { key: "items", label: "Entries", format: "count" },
          { key: "total", label: "Amount in BDT", format: "money" },
        ],
        rows: [...kinds.entries()].sort(([, a], [, b]) => b.total - a.total).map(([kind, k]) => ({ key: kind, cells: { kind, items: k.items, total: k.total } })),
        total: { kind: "Total", items: [...kinds.values()].reduce((n, k) => n + k.items, 0), total },
        emptyText: "No costs with an exchange rate in this period.",
      },
      {
        key: "lcs",
        title: "LCs expired or expiring within 30 days",
        columns: [
          { key: "lc", label: "LC number", format: "text" },
          { key: "bank", label: "Bank", format: "text" },
          { key: "shipment", label: "Shipment", format: "text" },
          { key: "status", label: "Status", format: "text" },
          { key: "expires", label: "Expires", format: "text" },
        ],
        rows: expiring.map((l) => ({ key: l.id, href: "/admin/import-export/lc", cells: { lc: l.lcNumber, bank: l.bankName, shipment: l.shipment?.number ?? null, status: `${LC_STATUS[l.status].label}${l.expiry === "expired" ? ", expired" : ""}`, expires: l.day } })),
        emptyText: "No LC expires soon.",
      },
    ],
    notes: ["Your own tracking records: not bank or customs certification."],
  };
}
