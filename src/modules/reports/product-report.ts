import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import type { StaffActor } from "@/modules/identity/actor";
import { scopedWarehouseIds } from "@/modules/identity/scope";
import { assertReport } from "./access";
import { productFilters } from "./product-filters";
import type { ReportColumn, ReportResult, ReportValue } from "./report-definitions";
import type { ReportFilters } from "./report-filters";
import { NON_REVENUE, num, orderFilters, orderScopeSql, warehouseScopeSql, within } from "./sql";

// A deleted product keeps its own line: its order lines still carry the title it was sold under.
const GROUPING = {
  product: { id: 'oi."productId"', name: 'MAX(oi."productTitle")', by: 'oi."productId", CASE WHEN oi."productId" IS NULL THEN oi."productTitle" END', label: "Product", title: "By product", none: "Deleted product" },
  category: { id: "c.id", name: "MAX(c.name)", by: "c.id", label: "Category", title: "By category", none: "Deleted products" },
  brand: { id: "b.id", name: "MAX(b.name)", by: "b.id", label: "Brand", title: "By brand", none: "No brand" },
} as const;

export async function getProductReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  assertReport(actor, "products");
  const g = GROUPING[f.by];
  const [filters, scope] = await Promise.all([productFilters(actor.businessId, f), orderScopeSql(actor)]);
  const raw = await db.$queryRaw<{ id: string | null; name: string | null; orders: bigint; units: bigint; revenue: bigint; vat: bigint; profit: bigint | null; costed: bigint; uncosted: bigint }[]>`
    SELECT ${Prisma.raw(g.id)} AS id, ${Prisma.raw(g.name)} AS name, COUNT(DISTINCT o.id) AS orders, SUM(oi.quantity) AS units,
           SUM(oi."lineTotalMinor") AS revenue, SUM(oi."taxMinor") AS vat,
           (SUM(oi."lineTotalMinor"::bigint - oi."taxMinor" - oi."unitCostMinor"::bigint * oi.quantity) FILTER (WHERE oi."unitCostMinor" IS NOT NULL))::bigint AS profit,
           COUNT(*) FILTER (WHERE oi."unitCostMinor" IS NOT NULL) AS costed,
           COUNT(*) FILTER (WHERE oi."unitCostMinor" IS NULL) AS uncosted
    FROM order_items oi
    JOIN orders o ON o.id = oi."orderId"
    LEFT JOIN products p ON p.id = oi."productId"
    LEFT JOIN categories c ON c.id = p."primaryCategoryId"
    LEFT JOIN brands b ON b.id = p."brandId"
    WHERE o."businessId" = ${actor.businessId} AND o.status::text <> ALL(${NON_REVENUE}) ${within('o."placedAt"', f.period.start, f.period.end)}
      ${orderFilters(f)} ${filters} ${scope}
    GROUP BY ${Prisma.raw(g.by)} ORDER BY revenue DESC, units DESC, id`;
  const data = raw.map((r) => ({
    id: r.id,
    name: r.name ?? g.none,
    orders: num(r.orders),
    units: num(r.units),
    revenue: num(r.revenue),
    vat: num(r.vat),
    profit: num(r.profit),
    costed: num(r.costed),
    uncosted: num(r.uncosted),
  }));
  const t = data.reduce(
    (a, d) => ({ units: a.units + d.units, revenue: a.revenue + d.revenue, vat: a.vat + d.vat, profit: a.profit + d.profit, costed: a.costed + d.costed, uncosted: a.uncosted + d.uncosted }),
    { units: 0, revenue: 0, vat: 0, profit: 0, costed: 0, uncosted: 0 },
  );
  // With no costed line there is no estimate at all, which is not the same as zero profit.
  const profitOf = (d: { profit: number; costed: number }) => (d.costed > 0 ? d.profit : null);
  const cells = (d: typeof t): Record<string, ReportValue> => ({ units: d.units, revenue: d.revenue, vat: d.vat, profit: profitOf(d), uncosted: d.uncosted });
  return {
    metrics: [
      { metric: "unitsSold", value: t.units, format: "count" },
      { metric: "productRevenue", value: t.revenue, format: "money" },
      { metric: "grossProfit", value: profitOf(t), format: "money" },
      { metric: "uncostedLines", value: t.uncosted, format: "count" },
    ],
    charts: [],
    tables: [
      {
        key: "products",
        title: g.title,
        columns: [
          { key: "name", label: g.label, format: "text" },
          { key: "orders", label: "Orders", format: "count" },
          { key: "units", label: "Units", format: "count" },
          { key: "revenue", label: "Revenue", format: "money" },
          { key: "vat", label: "VAT", format: "money" },
          { key: "profit", label: "Est. gross profit", format: "money" },
          { key: "uncosted", label: "Lines without a cost", format: "count" },
        ],
        rows: data.map((d, i) => ({
          key: d.id ?? `none-${i}`,
          href: f.by === "product" && d.id ? `/admin/catalog/products/${d.id}` : undefined,
          cells: { name: d.name, orders: d.orders, ...cells(d) },
        })),
        // One order can contain several products, so order counts are not added up.
        total: { name: "Total", orders: null, ...cells(t) },
        emptyText: "No sales in this period.",
      },
    ],
    notes: [
      "Gross profit is an estimate at moving weighted average cost (pending owner and accountant approval, D-016). It is not net profit.",
      ...(t.uncosted > 0 ? [`${t.uncosted} order line${t.uncosted === 1 ? " has" : "s have"} no saved cost and ${t.uncosted === 1 ? "is" : "are"} left out of estimated gross profit.`] : []),
      ...(f.by === "product" && !f.categoryId && !f.brandId ? [] : ["Categories and brands are the products' current ones."]),
    ],
  };
}

const STATE_LABEL: Record<"out" | "low" | "ok" | "inactive", string> = { out: "Out of stock", low: "Low stock", ok: "In stock", inactive: "Inactive, holds stock" };

const ITEM_COLUMNS: ReportColumn[] = [
  { key: "name", label: "Item", format: "text" },
  { key: "sku", label: "SKU", format: "text" },
  { key: "state", label: "State", format: "text" },
  { key: "onHand", label: "On hand", format: "count" },
  { key: "reserved", label: "Reserved", format: "count" },
  { key: "available", label: "Available", format: "count" },
  { key: "threshold", label: "Reorder level", format: "count" },
  { key: "cost", label: "Average cost", format: "money" },
  { key: "value", label: "Value", format: "money" },
];

export async function getInventoryReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  assertReport(actor, "inventory");
  const [filters, allowed, warehouseScope] = await Promise.all([productFilters(actor.businessId, f), scopedWarehouseIds(actor), warehouseScopeSql(actor, 'sb."warehouseId"')]);
  // A warehouse outside the actor's scope is not a filter they were offered: it is ignored.
  const chosen = f.warehouseId && (!allowed || allowed.includes(f.warehouseId)) ? Prisma.sql`AND sb."warehouseId" = ${f.warehouseId}` : Prisma.empty;
  const warehouse = Prisma.sql`${warehouseScope} ${chosen}`;
  // Archived or inactive variants count while they still hold stock, but never as a stock-out.
  const raw = await db.$queryRaw<
    { id: string; productId: string; title: string; variant: string; simple: boolean; sku: string; categoryId: string; category: string; onHand: bigint; reserved: bigint; cost: number | null; threshold: number; sellable: boolean }[]
  >`
    SELECT v.id, p.id AS "productId", p.title, v.title AS variant, (p."productType"::text = 'SIMPLE') AS simple, v.sku, c.id AS "categoryId", c.name AS category,
           COALESCE(s."onHand", 0)::bigint AS "onHand", COALESCE(s.reserved, 0)::bigint AS reserved, v."costMinor" AS cost,
           COALESCE(v."lowStockThreshold", bs."lowStockThreshold", 0)::int AS threshold,
           (v."isActive" AND p.status::text <> 'ARCHIVED') AS sellable
    FROM product_variants v
    JOIN products p ON p.id = v."productId"
    JOIN categories c ON c.id = p."primaryCategoryId"
    LEFT JOIN business_settings bs ON bs."businessId" = v."businessId"
    LEFT JOIN (
      SELECT sb."variantId", SUM(sb."onHand") AS "onHand", SUM(sb.reserved) AS reserved
      FROM stock_balances sb JOIN warehouses w ON w.id = sb."warehouseId"
      WHERE w."businessId" = ${actor.businessId} ${warehouse} GROUP BY sb."variantId") s ON s."variantId" = v.id
    WHERE v."businessId" = ${actor.businessId} AND v."trackInventory" AND p."productType"::text <> 'BUNDLE'
      AND ((v."isActive" AND p.status::text <> 'ARCHIVED') OR COALESCE(s."onHand", 0) <> 0 OR COALESCE(s.reserved, 0) <> 0)
      ${filters}
    ORDER BY p.title, v.position, v.id`;
  const data = raw.map((r) => {
    const onHand = num(r.onHand);
    const reserved = num(r.reserved);
    const available = onHand - reserved;
    const state: keyof typeof STATE_LABEL = !r.sellable ? "inactive" : available <= 0 ? "out" : available <= r.threshold ? "low" : "ok";
    return {
      id: r.id,
      productId: r.productId,
      name: r.simple ? r.title : `${r.title} · ${r.variant}`,
      sku: r.sku,
      categoryId: r.categoryId,
      category: r.category,
      onHand,
      reserved,
      available,
      threshold: r.threshold,
      cost: r.cost,
      value: r.cost === null ? null : num(BigInt(onHand) * BigInt(r.cost)),
      state,
    };
  });
  const sum = (rows: typeof data) => ({
    onHand: rows.reduce((n, d) => n + d.onHand, 0),
    reserved: rows.reduce((n, d) => n + d.reserved, 0),
    available: rows.reduce((n, d) => n + d.available, 0),
    value: rows.reduce((n, d) => n + (d.value ?? 0), 0),
    uncosted: rows.reduce((n, d) => n + (d.cost === null ? d.onHand : 0), 0),
    out: rows.filter((d) => d.state === "out").length,
    low: rows.filter((d) => d.state === "low").length,
  });
  const t = sum(data);
  const byCategory = new Map<string, typeof data>();
  for (const d of data) {
    const rows = byCategory.get(d.categoryId);
    if (rows) rows.push(d);
    else byCategory.set(d.categoryId, [d]);
  }
  const categories = [...byCategory]
    .map(([id, rows]) => ({ id, name: rows[0]!.category, items: rows.length, totals: sum(rows) }))
    .sort((a, b) => b.totals.value - a.totals.value || a.name.localeCompare(b.name));
  const itemRows = (rows: typeof data) =>
    rows.map((d) => ({
      key: d.id,
      href: `/admin/catalog/products/${d.productId}`,
      cells: { name: d.name, sku: d.sku, state: STATE_LABEL[d.state], onHand: d.onHand, reserved: d.reserved, available: d.available, threshold: d.threshold, cost: d.cost, value: d.value },
    }));
  const attention = data.filter((d) => d.state === "out" || d.state === "low").sort((a, b) => a.available - b.available || a.name.localeCompare(b.name));
  return {
    metrics: [
      { metric: "onHand", value: t.onHand, format: "count" },
      { metric: "reserved", value: t.reserved, format: "count" },
      { metric: "stockValue", value: t.value, format: "money" },
      { metric: "uncostedUnits", value: t.uncosted, format: "count" },
      { metric: "stockOuts", value: t.out, format: "count" },
      { metric: "lowStock", value: t.low, format: "count" },
    ],
    charts: [],
    tables: [
      { key: "attention", title: "Out of stock and low stock", columns: ITEM_COLUMNS, rows: itemRows(attention), emptyText: "No item is out of stock or low." },
      {
        key: "categories",
        title: "By category",
        columns: [
          { key: "name", label: "Category", format: "text" },
          { key: "items", label: "Items", format: "count" },
          { key: "onHand", label: "On hand", format: "count" },
          { key: "reserved", label: "Reserved", format: "count" },
          { key: "available", label: "Available", format: "count" },
          { key: "value", label: "Value", format: "money" },
          { key: "uncosted", label: "Units without a cost", format: "count" },
          { key: "out", label: "Out of stock", format: "count" },
          { key: "low", label: "Low stock", format: "count" },
        ],
        rows: categories.map((c) => ({ key: c.id, cells: { name: c.name, items: c.items, ...c.totals } })),
        total: { name: "Total", items: data.length, ...t },
        emptyText: "No tracked items.",
      },
      { key: "items", title: "All tracked items", columns: ITEM_COLUMNS, rows: itemRows(data), emptyText: "No tracked items." },
    ],
    notes: [
      allowed ? "Stock as of now in the warehouses your account may use, or the one you choose." : "Stock as of now. Every warehouse is included unless you choose one.",
      "Value uses the moving weighted average cost (pending owner and accountant approval, D-016). It is an estimate, not an accounting valuation.",
      ...(t.uncosted > 0 ? [`${t.uncosted} unit${t.uncosted === 1 ? "" : "s"} on hand ${t.uncosted === 1 ? "has" : "have"} no cost and ${t.uncosted === 1 ? "is" : "are"} left out of the value.`] : []),
    ],
  };
}
