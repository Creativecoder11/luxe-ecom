/**
 * Published metric definitions and report catalogue (FR-REP-01, WP7.1). Pure: every report page and
 * CSV shows these texts next to its figures, and docs/METRICS.md lists the same definitions.
 *
 * "Sales orders" below always means orders that are not drafts and not cancelled (NON_REVENUE_STATUSES),
 * dated by when they were placed, in Bangladesh time. Money is integer minor units.
 */
import type { Permission } from "@/modules/identity/permissions";

export const METRICS = {
  grossSales: { label: "Gross sales", definition: "Items in sales orders at their selling price before order discounts, including VAT. Delivery and COD fees are not included." },
  discounts: { label: "Discounts", definition: "Coupon and order discounts on sales orders." },
  returns: { label: "Returns recorded", definition: "Refund or store credit amounts on completed returns, dated by when the return was completed. It can relate to orders placed earlier, and can include VAT and delivery fees." },
  netSales: { label: "Net sales", definition: "Gross sales minus discounts minus returns recorded. Includes VAT, excludes delivery and COD fees." },
  vat: { label: "VAT", definition: "VAT recorded on sales orders when they were placed. Not reduced for returns and not a tax filing figure." },
  deliveryFees: { label: "Delivery and COD fees", definition: "Delivery and COD fees charged to customers on sales orders." },
  orderValue: { label: "Order value", definition: "Order totals of sales orders: gross sales minus discounts plus delivery and COD fees, before returns. The dashboard calls this gross sales." },
  orders: { label: "Orders", definition: "Number of sales orders." },
  aov: { label: "Average order value", definition: "Order value ÷ orders." },
  unitsSold: { label: "Units sold", definition: "Units on sales order lines, before returns." },
  productRevenue: { label: "Product revenue", definition: "What customers pay for the order lines after discounts, including VAT, before returns." },
  grossProfit: { label: "Estimated gross profit", definition: "Product revenue minus VAT minus unit cost × units, using the moving weighted average cost saved on each order line. Lines without a cost are left out and counted. Before returns, delivery, courier and operating costs. Not net profit." },
  itemGross: { label: "Item gross sales", definition: "Matching order lines at their selling price before discounts, including VAT. Delivery and COD fees are not included." },
  itemDiscounts: { label: "Item discounts", definition: "The part of order discounts allocated to the matching order lines." },
  itemVat: { label: "Item VAT", definition: "VAT recorded on the matching order lines. Not reduced for returns and not a tax filing figure." },
  itemOrders: { label: "Orders with these items", definition: "Sales orders with at least one matching line." },
  unitsReturned: { label: "Units returned", definition: "Units of matching lines on completed returns, dated by completion, without units found missing at inspection. Refund amounts are recorded per return, not per line." },
  orderFees: { label: "Delivery and COD fees of those orders", definition: "Fees of the whole orders that contain matching lines. They cannot be split between lines and are not part of the item figures." },
  uncostedLines: { label: "Lines without a cost", definition: "Sales order lines with no saved unit cost. They are excluded from estimated gross profit." },
  cancelledOrders: { label: "Cancelled orders", definition: "Orders placed in the period that were cancelled." },
  cancelRate: { label: "Cancellation rate", definition: "Cancelled orders ÷ (sales orders + cancelled orders)." },
  attributedOrders: { label: "Orders with a known source", definition: "Website sales orders whose visitor arrived from a campaign link or another website in the 30 days before ordering. The last one counts for the whole order." },
  onHand: { label: "Units on hand", definition: "Physical units in stock now, including reserved units." },
  reserved: { label: "Units reserved", definition: "Units held for open orders now." },
  stockValue: { label: "Stock value", definition: "Units on hand × current moving weighted average cost. Items without a cost are left out and counted." },
  uncostedUnits: { label: "Units without a cost", definition: "Units on hand of items with no cost, excluded from stock value." },
  stockOuts: { label: "Out of stock", definition: "Active tracked variants with no available unit (on hand minus reserved)." },
  lowStock: { label: "Low stock", definition: "Active tracked variants with available units at or below their reorder level, but not out of stock." },
  shipments: { label: "Shipments", definition: "Parcels booked in the period that were not cancelled, dated by booking." },
  delivered: { label: "Delivered", definition: "Those shipments whose status is delivered." },
  deliveryFailed: { label: "Failed", definition: "Those shipments whose last delivery attempt failed and that are not yet being returned." },
  rto: { label: "Returned to origin", definition: "Those shipments on their way back to us or already returned (RTO)." },
  courierSuccess: { label: "Courier success", definition: "Delivered ÷ (delivered + failed + returned to origin). Parcels still moving are left out." },
  rtoRate: { label: "RTO rate", definition: "Returned to origin ÷ (delivered + failed + returned to origin)." },
  returnRate: { label: "Return rate", definition: "Orders placed in the period with a completed return ÷ orders placed in the period that were delivered." },
  daysToDeliver: { label: "Average days to deliver", definition: "Average time from booking to delivery of those shipments that were delivered." },
  slaMetRate: { label: "Delivered within target", definition: "Delivered shipments of couriers with a delivery target that took no longer than the target ÷ those delivered with their times recorded. The clock runs from pick-up, or from booking when no pick-up was recorded, to delivery: target days × 24 hours, weekends and holidays included. Couriers without a target are left out." },
  lateParcels: { label: "Late open parcels", definition: "Parcels past their courier's delivery target now and not delivered, cancelled or on their way back, for any booking date. Failed attempts and open exceptions count until the parcel is delivered or returned." },
  openExceptions: { label: "Open exceptions", definition: "Tracking exceptions open now, for any period." },
  codOutstanding: { label: "COD outstanding", definition: "Cash on Delivery out in the field now: with the courier, or collected but not handed over. Unshipped orders are not included." },
  codCollected: { label: "COD collected", definition: "COD payments recorded as collected in the period, including those remitted since." },
  codRemitted: { label: "COD remitted", definition: "COD payments recorded as handed over to the business in the period." },
  courierCharges: { label: "Courier charges", definition: "Courier charges recorded in the period, excluding voided ones." },
  leads: { label: "Leads", definition: "Leads created in the period, counted by their stage now." },
  leadWinRate: { label: "Lead win rate", definition: "Won ÷ (won + lost) for leads created in the period." },
  firstResponse: { label: "Average first response", definition: "Average time from ticket creation to the first staff reply, for tickets created in the period that were answered." },
  slaMet: { label: "First response on time", definition: "Tickets created in the period answered by their due time ÷ (answered + open tickets past their due time)." },
  followUps: { label: "Follow-up completion", definition: "Completed follow-ups ÷ follow-ups due in the period. Cancelled follow-ups are left out." },
  repeatBuyers: { label: "Repeat buyer rate", definition: "Customers with a sales order in the period and at least two sales orders up to its end ÷ customers with a sales order in the period." },
  resolution: { label: "Average ticket resolution", definition: "Average time from creation to resolution of tickets resolved in the period and not reopened." },
  purchases: { label: "Purchases received", definition: "Goods received in the period: quantity × purchase unit cost. Supplier payments are not included." },
  expenses: { label: "Expenses", definition: "Expenses recorded with a date in the period, excluding voided ones." },
  tillSales: { label: "Till sales", definition: "Order totals of POS sales completed in the period, VAT included, before refunds. Cancelled orders are left out." },
  tillReceipts: { label: "Receipts", definition: "Number of those sales." },
  tillRefunds: { label: "Till refunds", definition: "Refunds paid in cash from a till in the period. They can belong to earlier sales." },
  cashDifference: { label: "Cash difference", definition: "Counted minus expected cash of shifts closed in the period. Negative means cash was missing." },
  wholesaleOrders: { label: "Wholesale orders", definition: "Sales orders of source Wholesale placed in the period." },
  wholesaleValue: { label: "Wholesale value", definition: "Order totals of those orders, before returns." },
  accountBalances: { label: "Owed by accounts", definition: "Sum of wholesale account balances now, for any period. Accounts in credit reduce it." },
  commissionsAccrued: { label: "Commissions accrued", definition: "Sales rep commissions recorded in the period, excluding reversed ones." },
  commissionsPaid: { label: "Commissions paid", definition: "Commissions marked as paid in the period." },
  workOrders: { label: "Work orders completed", definition: "Work orders completed in the period." },
  unitsProduced: { label: "Units produced", definition: "Good units put into stock by those work orders." },
  unitsRejected: { label: "Units rejected", definition: "Units recorded as rejected on those work orders." },
  rejectRate: { label: "Reject rate", definition: "Rejected ÷ (produced + rejected)." },
  productionCost: { label: "Production cost", definition: "Material cost consumed plus other cost entered on those work orders. Wages and overhead are included only when entered as other cost." },
  tradeShipments: { label: "Shipments", definition: "Import and export shipments created in the period, by their status now." },
  landedCost: { label: "Landed cost in BDT", definition: "Costs recorded on shipments created in the period, converted with each shipment's own exchange rate. The price of the goods is not included." },
  landedWithoutRate: { label: "Costs without a rate", definition: "Recorded costs in foreign currency on shipments without an exchange rate. They are left out of landed cost." },
  lcExpiring: { label: "LCs expiring", definition: "Requested or opened LC references that are expired or expire within 30 days, for any period." },
  refundsPaid: { label: "Refunds paid", definition: "Refund payouts recorded as completed in the period." },
} as const satisfies Record<string, { label: string; definition: string }>;

export type MetricKey = keyof typeof METRICS;

export type ReportValueFormat = "text" | "count" | "money" | "percent" | "hours" | "days";
export type ReportValue = string | number | null;

export interface ReportMetric {
  metric: MetricKey;
  /** null = no data or not available; never replaced by a sample number. */
  value: number | null;
  format: Exclude<ReportValueFormat, "text">;
  note?: string;
}

export interface ReportColumn {
  key: string;
  label: string;
  format: ReportValueFormat;
}

export interface ReportRow {
  key: string;
  href?: string;
  cells: Record<string, ReportValue>;
}

export interface ReportTable {
  key: string;
  title: string;
  description?: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  total?: Record<string, ReportValue>;
  emptyText: string;
}

export interface ReportChart {
  title: string;
  kind: "bar" | "line";
  format: "money" | "count";
  labels: string[];
  series: { key: string; label: string; values: number[] }[];
}

export interface ReportResult {
  metrics: ReportMetric[];
  charts: ReportChart[];
  tables: ReportTable[];
  /** Disclosures shown above the figures. */
  notes: string[];
}

export const REPORT_FILTERS = ["period", "group", "by", "source", "category", "brand", "agent", "courier", "warehouse", "branch"] as const;
export type ReportFilterKey = (typeof REPORT_FILTERS)[number];

export interface ReportDefinition {
  title: string;
  summary: string;
  /** All are required, on top of reports.view. */
  permissions: readonly Permission[];
  filters: readonly ReportFilterKey[];
  metrics: readonly MetricKey[];
  /** Flagged module the figures come from: the report exists only while it is on. */
  module?: string;
}

export const REPORTS = {
  sales: {
    title: "Sales",
    summary: "Gross sales, discounts, returns, net sales, VAT and fees by day or month.",
    permissions: [],
    filters: ["period", "group", "source", "branch", "category", "brand", "agent"],
    metrics: ["grossSales", "discounts", "returns", "netSales", "vat", "deliveryFees", "orderValue", "orders", "aov"],
  },
  products: {
    title: "Products",
    summary: "Units, revenue and estimated gross profit by product, category or brand.",
    permissions: ["catalog.view"],
    filters: ["period", "by", "source", "branch", "category", "brand", "agent"],
    metrics: ["unitsSold", "productRevenue", "grossProfit", "uncostedLines"],
  },
  channels: {
    title: "Channels",
    summary: "Orders, order value and cancellations by order source.",
    permissions: [],
    filters: ["period", "agent"],
    metrics: ["orders", "orderValue", "aov", "cancelledOrders", "cancelRate"],
  },
  attribution: {
    title: "Marketing attribution",
    summary: "Website orders and order value by campaign, source and referring site.",
    permissions: [],
    filters: ["period"],
    metrics: ["orders", "orderValue", "aov", "attributedOrders"],
  },
  inventory: {
    title: "Inventory",
    summary: "Stock on hand, reserved, its value, stock-outs and low stock, as of now.",
    permissions: ["catalog.view", "inventory.view"],
    filters: ["warehouse", "category", "brand"],
    metrics: ["onHand", "reserved", "stockValue", "uncostedUnits", "stockOuts", "lowStock"],
  },
  couriers: {
    title: "Couriers",
    summary: "Delivery success, RTO, delivery time against target, exceptions, COD and charges per courier.",
    permissions: ["couriers.view"],
    filters: ["period", "courier", "source"],
    metrics: ["shipments", "delivered", "deliveryFailed", "rto", "courierSuccess", "rtoRate", "daysToDeliver", "slaMetRate", "lateParcels", "openExceptions", "codOutstanding", "codRemitted", "courierCharges"],
  },
  crm: {
    title: "CRM and support",
    summary: "Leads, response times, follow-ups, repeat buyers and ticket resolution.",
    permissions: ["customers.view"],
    filters: ["period", "agent"],
    metrics: ["leads", "leadWinRate", "followUps", "repeatBuyers", "firstResponse", "slaMet", "resolution"],
  },
  finance: {
    title: "Finance (operational)",
    summary: "COD, purchases received, courier charges and expenses. Operational records, not net profit or formal accounts.",
    permissions: ["finance.view"],
    filters: ["period"],
    metrics: ["codCollected", "codRemitted", "codOutstanding", "purchases", "courierCharges", "expenses", "returns", "refundsPaid"],
  },
  pos: {
    title: "Retail POS",
    summary: "Till sales, refunds and cash differences by location and cashier.",
    permissions: ["pos.manage"],
    filters: ["period", "branch"],
    metrics: ["tillSales", "tillReceipts", "aov", "tillRefunds", "cashDifference"],
    module: "pos",
  },
  distribution: {
    title: "Wholesale and distribution",
    summary: "Wholesale orders by account and dealer, balances and sales rep commissions.",
    permissions: ["wholesale.view", "distribution.view"],
    filters: ["period"],
    metrics: ["wholesaleOrders", "wholesaleValue", "accountBalances", "commissionsAccrued", "commissionsPaid"],
    module: "wholesale",
  },
  production: {
    title: "Production",
    summary: "Completed work orders: output, rejects, material and other cost per product.",
    permissions: ["production.view"],
    filters: ["period", "warehouse"],
    metrics: ["workOrders", "unitsProduced", "unitsRejected", "rejectRate", "productionCost"],
    module: "production",
  },
  trade: {
    title: "Import and export",
    summary: "Shipments by status, recorded landed cost by kind, and LCs that expire soon.",
    permissions: ["trade.view"],
    filters: ["period"],
    metrics: ["tradeShipments", "landedCost", "landedWithoutRate", "lcExpiring"],
    module: "import-export",
  },
} as const satisfies Record<string, ReportDefinition>;

export type ReportKey = keyof typeof REPORTS;
export const REPORT_KEYS = Object.keys(REPORTS) as ReportKey[];

export function isReportKey(value: string): value is ReportKey {
  return Object.prototype.hasOwnProperty.call(REPORTS, value);
}

export function reportDefinition(key: ReportKey): ReportDefinition {
  return REPORTS[key];
}

/** Shown with every figure of the finance report and register. */
export const OPERATIONAL_NOTICE = "Operational records only. These figures are not net profit, not formal accounts and not a tax return.";
export const NOT_MIGRATED = "not available until the Gate 7 database migration is applied";

/** CSV value: money in major units, everything else as stored. Numbers stay numbers (never formulas). */
export function csvValue(value: ReportValue | undefined, format: ReportValueFormat): string | number {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" && format === "money") return value / 100;
  return value;
}

/** Column heading in a CSV, with the unit when it is not obvious. */
export function csvHeader(column: ReportColumn): string {
  const unit = { money: " (BDT)", percent: " (%)", hours: " (hours)", days: " (days)", text: "", count: "" }[column.format];
  return `${column.label}${unit}`;
}
