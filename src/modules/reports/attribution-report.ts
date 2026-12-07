import "server-only";
import { db } from "@/lib/db/client";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import type { StaffActor } from "@/modules/identity/actor";
import { assertReport } from "./access";
import { groupAttribution, type AttributionGroup as Grouped } from "./attribution.rules";
import { ratioPercent } from "./definitions";
import { NOT_MIGRATED, type ReportColumn, type ReportResult, type ReportTable } from "./report-definitions";
import type { ReportFilters } from "./report-filters";
import { NON_REVENUE, num, orderScopeSql, within } from "./sql";

const ROW_LIMIT = 200;

/** Website orders by where the visitor came from. Staff, POS and marketplace orders have no visitor and are left out. */
export async function getAttributionReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  assertReport(actor, "attribution");
  const columns = (first: string): ReportColumn[] => [
    { key: "label", label: first, format: "text" },
    { key: "orders", label: "Orders", format: "count" },
    { key: "total", label: "Order value", format: "money" },
    { key: "share", label: "Share of value", format: "percent" },
    { key: "aov", label: "Average order", format: "money" },
  ];
  if (!(await gate7TablesReady())) {
    const metrics: ReportResult["metrics"] = [{ metric: "orders", value: null, format: "count" }, { metric: "orderValue", value: null, format: "money" }, { metric: "aov", value: null, format: "money" }, { metric: "attributedOrders", value: null, format: "count" }];
    return { metrics, charts: [], tables: [], notes: [`Marketing attribution is ${NOT_MIGRATED}.`] };
  }
  const raw = await db.$queryRaw<{ source: string | null; medium: string | null; campaign: string | null; referrer: string | null; orders: bigint; total: bigint | null }[]>`
    SELECT a."utmSource" AS source, a."utmMedium" AS medium, a."utmCampaign" AS campaign, a.referrer, COUNT(*) AS orders, SUM(o."totalMinor") AS total
    FROM orders o LEFT JOIN order_attributions a ON a."orderId" = o.id
    WHERE o."businessId" = ${actor.businessId} AND o.source::text = 'WEBSITE' AND NOT (o.status::text = ANY(${NON_REVENUE}))
      ${within('o."placedAt"', f.period.start, f.period.end)} ${await orderScopeSql(actor)}
    GROUP BY 1, 2, 3, 4`;
  const rows: Grouped[] = raw.map((r) => ({ ...r, orders: num(r.orders), total: num(r.total) }));
  const known = (r: Grouped) => !!(r.source ?? r.medium ?? r.campaign ?? r.referrer);
  const orders = rows.reduce((n, r) => n + r.orders, 0);
  const total = rows.reduce((n, r) => n + r.total, 0);
  const cells = (d: { orders: number; total: number }) => ({ orders: d.orders, total: d.total, share: ratioPercent(d.total, total), aov: d.orders ? Math.round(d.total / d.orders) : null });
  let cut = false;
  const table = (key: string, title: string, first: string, label: (r: Grouped) => string | null): ReportTable => {
    const all = groupAttribution(rows, label);
    if (all.length > ROW_LIMIT) cut = true;
    return { key, title, columns: columns(first), rows: all.slice(0, ROW_LIMIT).map((d) => ({ key: d.label, cells: { label: d.label, ...cells(d) } })), total: { label: "Total", ...cells({ orders, total }) }, emptyText: "No website orders in this period." };
  };
  const tables = [
    table("sources", "By source", "Source", (r) => r.source ?? r.referrer),
    table("campaigns", "By campaign", "Campaign", (r) => r.campaign),
    table("mediums", "By medium", "Medium", (r) => r.medium),
  ];
  return {
    metrics: [
      { metric: "orders", value: orders, format: "count", note: "Website orders only" },
      { metric: "orderValue", value: total, format: "money" },
      { metric: "aov", value: orders ? Math.round(total / orders) : null, format: "money" },
      { metric: "attributedOrders", value: rows.filter(known).reduce((n, r) => n + r.orders, 0), format: "count" },
    ],
    charts: [],
    tables,
    notes: ["Last campaign link or referring website within 30 days. Visitors who block cookies, and orders placed before tracking started, count as direct or unknown. Advertising cost is not recorded, so this is not a return on spend.", ...(cut ? [`Only the ${ROW_LIMIT} largest rows of each table are listed; totals cover all of them.`] : [])],
  };
}
