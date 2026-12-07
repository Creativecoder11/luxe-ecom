import "server-only";
import { db } from "@/lib/db/client";
import type { StaffActor } from "@/modules/identity/actor";
import { assertReport } from "./access";
import { SOURCE_LABEL } from "./dashboard";
import { ratioPercent } from "./definitions";
import type { ReportResult, ReportRow } from "./report-definitions";
import { productFilters } from "./product-filters";
import { bucketKeys, bucketLabel, chartSpans, type ReportFilters } from "./report-filters";
import { bucket, NON_REVENUE, num, orderFilters, orderScopeSql, within } from "./sql";

/** Every bucket from the first one with data (or the period start) to the period end. */
function reportBuckets(f: ReportFilters, found: Iterable<string>): string[] {
  const first = f.period.fromDay ?? [...found].sort()[0];
  return first ? bucketKeys(first.length === 7 ? `${first}-01` : first, f.period.toDay, f.group) : [];
}

interface ItemBucket {
  key: string;
  orders: bigint;
  units: bigint | null;
  gross: bigint | null;
  discounts: bigint | null;
  vat: bigint | null;
  revenue: bigint | null;
}

/**
 * Sales of one category or brand: only amounts that belong to an order line. Delivery fees, COD fees and
 * refund amounts belong to whole orders, so they are never split; fees are shown apart, returns in units.
 */
async function getItemSalesReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  const { start, end } = f.period;
  const businessId = actor.businessId;
  const [filters, scope] = await Promise.all([productFilters(businessId, f), orderScopeSql(actor)]);
  const [items, returned, [whole]] = await Promise.all([
    // A line total is after its discount and includes VAT, so total + discount is the line before discounts.
    db.$queryRaw<ItemBucket[]>`
      SELECT ${bucket('o."placedAt"', f.group)} AS key, COUNT(DISTINCT o.id) AS orders, SUM(oi.quantity) AS units,
             SUM(oi."lineTotalMinor") + SUM(oi."discountMinor") AS gross, SUM(oi."discountMinor") AS discounts,
             SUM(oi."taxMinor") AS vat, SUM(oi."lineTotalMinor") AS revenue
      FROM order_items oi JOIN orders o ON o.id = oi."orderId" JOIN products p ON p.id = oi."productId"
      WHERE o."businessId" = ${businessId} AND o.status::text <> ALL(${NON_REVENUE}) ${within('o."placedAt"', start, end)} ${orderFilters(f)} ${filters} ${scope}
      GROUP BY 1 ORDER BY 1`,
    db.$queryRaw<{ key: string; units: bigint | null }[]>`
      SELECT ${bucket('r."closedAt"', f.group)} AS key, SUM(ri.quantity) AS units
      FROM return_items ri JOIN return_requests r ON r.id = ri."returnId" JOIN orders o ON o.id = r."orderId"
      JOIN order_items oi ON oi.id = ri."orderItemId" JOIN products p ON p.id = oi."productId"
      WHERE r."businessId" = ${businessId} AND r.status::text = 'COMPLETED' AND ri.condition::text IS DISTINCT FROM 'MISSING'
        ${within('r."closedAt"', start, end)} ${orderFilters(f)} ${filters} ${scope}
      GROUP BY 1 ORDER BY 1`,
    db.$queryRaw<{ orders: bigint; fees: bigint | null; total: bigint | null }[]>`
      SELECT COUNT(*) AS orders, SUM(o."shippingMinor") + SUM(o."codFeeMinor") AS fees, SUM(o."totalMinor") AS total
      FROM orders o
      WHERE o."businessId" = ${businessId} AND o.status::text <> ALL(${NON_REVENUE}) ${within('o."placedAt"', start, end)} ${orderFilters(f)} ${scope}
        AND EXISTS (SELECT 1 FROM order_items oi JOIN products p ON p.id = oi."productId" WHERE oi."orderId" = o.id ${filters})`,
  ]);
  const itemsBy = new Map(items.map((i) => [i.key, i]));
  const returnedBy = new Map(returned.map((r) => [r.key, num(r.units)]));
  const keys = reportBuckets(f, [...itemsBy.keys(), ...returnedBy.keys()]);
  const data = keys.map((key) => {
    const i = itemsBy.get(key);
    return { key, orders: num(i?.orders), units: num(i?.units), gross: num(i?.gross), discounts: num(i?.discounts), vat: num(i?.vat), revenue: num(i?.revenue), returned: returnedBy.get(key) ?? 0 };
  });
  const total = data.reduce(
    (a, d) => ({ orders: a.orders + d.orders, units: a.units + d.units, gross: a.gross + d.gross, discounts: a.discounts + d.discounts, vat: a.vat + d.vat, revenue: a.revenue + d.revenue, returned: a.returned + d.returned }),
    { orders: 0, units: 0, gross: 0, discounts: 0, vat: 0, revenue: 0, returned: 0 },
  );
  const cells = (d: typeof total) => ({ orders: d.orders, units: d.units, gross: d.gross, discounts: d.discounts, revenue: d.revenue, vat: d.vat, returned: d.returned });
  const empty = total.orders === 0 && total.returned === 0;
  const spans = chartSpans(keys);
  return {
    metrics: [
      { metric: "itemGross", value: total.gross, format: "money" },
      { metric: "itemDiscounts", value: total.discounts, format: "money" },
      { metric: "productRevenue", value: total.revenue, format: "money" },
      { metric: "itemVat", value: total.vat, format: "money" },
      { metric: "unitsSold", value: total.units, format: "count" },
      { metric: "unitsReturned", value: total.returned, format: "count" },
      { metric: "itemOrders", value: total.orders, format: "count" },
      { metric: "orderFees", value: num(whole?.fees), format: "money", note: "Whole orders, not part of the item figures" },
    ],
    charts:
      !empty && data.length > 1
        ? [
            {
              title: spans.size === 1 ? `Product revenue by ${f.group}` : `Product revenue, ${spans.size}-${f.group} totals`,
              kind: "line",
              format: "money",
              labels: spans.labels,
              series: [{ key: "revenue", label: "Product revenue", values: spans.indexes.map((idx) => idx.reduce((n, i) => n + data[i]!.revenue, 0)) }],
            },
          ]
        : [],
    tables: [
      {
        key: "sales",
        title: f.group === "day" ? "Items by day" : "Items by month",
        description: "Only the order lines that match the category and brand.",
        columns: [
          { key: "bucket", label: f.group === "day" ? "Day" : "Month", format: "text" },
          { key: "orders", label: "Orders with these items", format: "count" },
          { key: "units", label: "Units", format: "count" },
          { key: "gross", label: "Item gross sales", format: "money" },
          { key: "discounts", label: "Discounts", format: "money" },
          { key: "revenue", label: "Product revenue", format: "money" },
          { key: "vat", label: "VAT", format: "money" },
          { key: "returned", label: "Units returned", format: "count" },
        ],
        rows: empty ? [] : data.map((d) => ({ key: d.key, cells: { bucket: bucketLabel(d.key), ...cells(d) } })).reverse(),
        total: { bucket: "Total", ...cells(total) },
        emptyText: "No items of this category or brand were sold or returned in this period.",
      },
      {
        key: "order-level",
        title: "Order-level amounts of those orders",
        description: "For the whole orders, including their other items. They are not part of the item figures above and must not be added to them.",
        columns: [
          { key: "name", label: "Amount", format: "text" },
          { key: "orders", label: "Orders", format: "count" },
          { key: "value", label: "Value", format: "money" },
        ],
        rows:
          num(whole?.orders) > 0
            ? [
                { key: "fees", cells: { name: "Delivery and COD fees", orders: num(whole?.orders), value: num(whole?.fees) } },
                { key: "total", cells: { name: "Order value, all items and fees", orders: num(whole?.orders), value: num(whole?.total) } },
              ]
            : [],
        emptyText: "No orders with these items in this period.",
      },
    ],
    notes: [
      "Filtered by category or brand: figures come from matching order lines. Delivery fees, COD fees and refund amounts belong to whole orders and are not split between lines.",
      "Categories and brands are the products' current ones. Lines of deleted products match no category or brand.",
    ],
  };
}

interface SalesBucket {
  key: string;
  orders: bigint;
  gross: bigint | null;
  discounts: bigint | null;
  vat: bigint | null;
  fees: bigint | null;
  total: bigint | null;
}

export async function getSalesReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  assertReport(actor, "sales");
  if (f.categoryId || f.brandId) return getItemSalesReport(actor, f);
  const { start, end } = f.period;
  const scope = await orderScopeSql(actor);
  const [sales, returns] = await Promise.all([
    // Gross is VAT-inclusive: when catalog prices exclude VAT it is added back.
    db.$queryRaw<SalesBucket[]>`
      SELECT ${bucket('o."placedAt"', f.group)} AS key, COUNT(*) AS orders,
             SUM(o."subtotalMinor") + SUM(CASE WHEN o."pricesIncludeTax" THEN 0 ELSE o."taxMinor" END) AS gross,
             SUM(o."discountMinor") AS discounts, SUM(o."taxMinor") AS vat,
             SUM(o."shippingMinor") + SUM(o."codFeeMinor") AS fees, SUM(o."totalMinor") AS total
      FROM orders o
      WHERE o."businessId" = ${actor.businessId} AND o.status::text <> ALL(${NON_REVENUE}) ${within('o."placedAt"', start, end)} ${orderFilters(f)} ${scope}
      GROUP BY 1 ORDER BY 1`,
    db.$queryRaw<{ key: string; returned: bigint | null }[]>`
      SELECT ${bucket('r."closedAt"', f.group)} AS key, SUM(r."refundMinor") AS returned
      FROM return_requests r JOIN orders o ON o.id = r."orderId"
      WHERE r."businessId" = ${actor.businessId} AND r.status::text = 'COMPLETED' ${within('r."closedAt"', start, end)} ${orderFilters(f)} ${scope}
      GROUP BY 1 ORDER BY 1`,
  ]);

  const salesBy = new Map(sales.map((s) => [s.key, s]));
  const returnsBy = new Map(returns.map((r) => [r.key, num(r.returned)]));
  const keys = reportBuckets(f, [...salesBy.keys(), ...returnsBy.keys()]);
  const data = keys.map((key) => {
    const s = salesBy.get(key);
    const gross = num(s?.gross);
    const discounts = num(s?.discounts);
    const returned = returnsBy.get(key) ?? 0;
    return { key, gross, discounts, returned, net: gross - discounts - returned, vat: num(s?.vat), fees: num(s?.fees), total: num(s?.total), orders: num(s?.orders) };
  });
  const sum = (pick: (d: (typeof data)[number]) => number) => data.reduce((n, d) => n + pick(d), 0);
  const total = {
    gross: sum((d) => d.gross),
    discounts: sum((d) => d.discounts),
    returned: sum((d) => d.returned),
    net: sum((d) => d.net),
    vat: sum((d) => d.vat),
    fees: sum((d) => d.fees),
    total: sum((d) => d.total),
    orders: sum((d) => d.orders),
  };
  const aov = (t: { total: number; orders: number }) => (t.orders ? Math.round(t.total / t.orders) : null);
  const cells = (d: typeof total) => ({ gross: d.gross, discounts: d.discounts, returned: d.returned, net: d.net, vat: d.vat, fees: d.fees, total: d.total, orders: d.orders, aov: aov(d) });
  const empty = total.orders === 0 && total.returned === 0;
  // Newest first in the table; the chart runs left to right in time.
  const rows: ReportRow[] = empty ? [] : data.map((d) => ({ key: d.key, cells: { bucket: bucketLabel(d.key), ...cells(d) } })).reverse();
  const spans = chartSpans(keys);
  const returnShare = ratioPercent(total.returned, total.gross);
  return {
    metrics: [
      { metric: "grossSales", value: total.gross, format: "money" },
      { metric: "discounts", value: total.discounts, format: "money" },
      { metric: "returns", value: total.returned, format: "money", note: returnShare === null ? undefined : `${returnShare}% of gross sales` },
      { metric: "netSales", value: total.net, format: "money" },
      { metric: "vat", value: total.vat, format: "money" },
      { metric: "deliveryFees", value: total.fees, format: "money" },
      { metric: "orderValue", value: total.total, format: "money" },
      { metric: "orders", value: total.orders, format: "count" },
      { metric: "aov", value: aov(total), format: "money" },
    ],
    charts:
      !empty && data.length > 1
        ? [
            {
              title: spans.size === 1 ? `Order value by ${f.group}` : `Order value, ${spans.size}-${f.group} totals`,
              kind: "line",
              format: "money",
              labels: spans.labels,
              series: [{ key: "total", label: "Order value", values: spans.indexes.map((idx) => idx.reduce((n, i) => n + data[i]!.total, 0)) }],
            },
          ]
        : [],
    tables: [
      {
        key: "sales",
        title: f.group === "day" ? "By day" : "By month",
        columns: [
          { key: "bucket", label: f.group === "day" ? "Day" : "Month", format: "text" },
          { key: "orders", label: "Orders", format: "count" },
          { key: "gross", label: "Gross sales", format: "money" },
          { key: "discounts", label: "Discounts", format: "money" },
          { key: "returned", label: "Returns", format: "money" },
          { key: "net", label: "Net sales", format: "money" },
          { key: "vat", label: "VAT", format: "money" },
          { key: "fees", label: "Delivery and COD fees", format: "money" },
          { key: "total", label: "Order value", format: "money" },
          { key: "aov", label: "Average order", format: "money" },
        ],
        rows,
        total: { bucket: "Total", ...cells(total) },
        emptyText: "No sales orders or returns in this period.",
      },
    ],
    notes: [],
  };
}

export async function getChannelReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  assertReport(actor, "channels");
  const raw = await db.$queryRaw<{ source: string; orders: bigint; total: bigint | null; discounts: bigint | null; delivered: bigint; cancelled: bigint }[]>`
    SELECT o.source::text AS source,
           COUNT(*) FILTER (WHERE o.status::text <> 'CANCELLED') AS orders,
           SUM(o."totalMinor") FILTER (WHERE o.status::text <> 'CANCELLED') AS total,
           SUM(o."discountMinor") FILTER (WHERE o.status::text <> 'CANCELLED') AS discounts,
           COUNT(*) FILTER (WHERE o."deliveredAt" IS NOT NULL AND o.status::text <> 'CANCELLED') AS delivered,
           COUNT(*) FILTER (WHERE o.status::text = 'CANCELLED') AS cancelled
    FROM orders o
    WHERE o."businessId" = ${actor.businessId} AND o.status::text <> 'DRAFT' ${within('o."placedAt"', f.period.start, f.period.end)} ${orderFilters({ agentId: f.agentId })} ${await orderScopeSql(actor)}
    GROUP BY 1`;
  const data = raw
    .map((r) => ({ source: r.source, label: SOURCE_LABEL[r.source] ?? r.source, orders: num(r.orders), total: num(r.total), discounts: num(r.discounts), delivered: num(r.delivered), cancelled: num(r.cancelled) }))
    .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label));
  const t = data.reduce(
    (a, d) => ({ orders: a.orders + d.orders, total: a.total + d.total, discounts: a.discounts + d.discounts, delivered: a.delivered + d.delivered, cancelled: a.cancelled + d.cancelled }),
    { orders: 0, total: 0, discounts: 0, delivered: 0, cancelled: 0 },
  );
  const cells = (d: typeof t) => ({
    orders: d.orders,
    total: d.total,
    share: ratioPercent(d.total, t.total),
    aov: d.orders ? Math.round(d.total / d.orders) : null,
    discounts: d.discounts,
    delivered: d.delivered,
    cancelled: d.cancelled,
    cancelRate: ratioPercent(d.cancelled, d.orders + d.cancelled),
  });
  return {
    metrics: [
      { metric: "orders", value: t.orders, format: "count" },
      { metric: "orderValue", value: t.total, format: "money" },
      { metric: "aov", value: t.orders ? Math.round(t.total / t.orders) : null, format: "money" },
      { metric: "cancelledOrders", value: t.cancelled, format: "count" },
      { metric: "cancelRate", value: ratioPercent(t.cancelled, t.orders + t.cancelled), format: "percent" },
    ],
    charts: t.orders > 0 ? [{ title: "Order value by channel", kind: "bar", format: "money", labels: data.map((d) => d.label), series: [{ key: "total", label: "Order value", values: data.map((d) => d.total) }] }] : [],
    tables: [
      {
        key: "channels",
        title: "By channel",
        columns: [
          { key: "channel", label: "Channel", format: "text" },
          { key: "orders", label: "Orders", format: "count" },
          { key: "total", label: "Order value", format: "money" },
          { key: "share", label: "Share of value", format: "percent" },
          { key: "aov", label: "Average order", format: "money" },
          { key: "discounts", label: "Discounts", format: "money" },
          { key: "delivered", label: "Delivered", format: "count" },
          { key: "cancelled", label: "Cancelled", format: "count" },
          { key: "cancelRate", label: "Cancellation rate", format: "percent" },
        ],
        rows: data.map((d) => ({ key: d.source, cells: { channel: d.label, ...cells(d) } })),
        total: { channel: "Total", ...cells(t) },
        emptyText: "No orders in this period.",
      },
    ],
    notes: [],
  };
}
