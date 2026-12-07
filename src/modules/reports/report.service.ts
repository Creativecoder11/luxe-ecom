import "server-only";
import { escapeCsvCell, toCsv } from "@/lib/csv";
import { db } from "@/lib/db/client";
import { NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { isAssignedOnly, scopedAssignees, scopedLocationIds, scopedWarehouseIds } from "@/modules/identity/scope";
import { assertModuleEnabled, enabledModuleKeys } from "@/modules/features/flags";
import { assertReport, missingReportPermission } from "./access";
import { getAttributionReport } from "./attribution-report";
import { getCourierReport } from "./courier-report";
import { getCrmReport } from "./crm-report";
import { getFinanceReport } from "./finance-report";
import { getInventoryReport, getProductReport } from "./product-report";
import { getDistributionReport, getPosReport, getProductionReport, getTradeReport } from "./module-reports";
import { csvHeader, csvValue, METRICS, REPORT_KEYS, reportDefinition, type ReportFilterKey, type ReportKey, type ReportResult } from "./report-definitions";
import type { ReportFilters } from "./report-filters";
import { getChannelReport, getSalesReport } from "./sales-report";

const RUNNERS: Record<ReportKey, (actor: StaffActor, f: ReportFilters) => Promise<ReportResult>> = {
  sales: getSalesReport,
  products: getProductReport,
  channels: getChannelReport,
  attribution: getAttributionReport,
  inventory: getInventoryReport,
  couriers: getCourierReport,
  crm: getCrmReport,
  finance: getFinanceReport,
  pos: getPosReport,
  distribution: getDistributionReport,
  production: getProductionReport,
  trade: getTradeReport,
};

/** Reports of the actor's permissions whose module is on, and how many more only miss a permission. */
export async function openReports(actor: StaffActor): Promise<{ keys: ReportKey[]; hidden: number }> {
  const enabled = await enabledModuleKeys(actor.businessId);
  const exists = REPORT_KEYS.filter((k) => moduleOn(k, enabled));
  const keys = exists.filter((k) => missingReportPermission(actor, k) === null);
  return { keys, hidden: exists.length - keys.length };
}

function moduleOn(key: ReportKey, enabled: ReadonlySet<string>): boolean {
  const { module: required } = reportDefinition(key);
  return !required || enabled.has(required);
}

async function assertOpen(actor: StaffActor, key: ReportKey): Promise<void> {
  assertReport(actor, key);
  const { module: required } = reportDefinition(key);
  if (required) await assertModuleEnabled(actor.businessId, required);
}

/** Filters a report does not offer are dropped, so a stray URL parameter never changes its figures. */
function applicable(key: ReportKey, f: ReportFilters, posOn: boolean): ReportFilters {
  const offers = (k: ReportFilterKey) => reportDefinition(key).filters.includes(k);
  return {
    period: f.period,
    group: f.group,
    by: offers("by") ? f.by : "product",
    source: offers("source") ? f.source : undefined,
    categoryId: offers("category") ? f.categoryId : undefined,
    brandId: offers("brand") ? f.brandId : undefined,
    agentId: offers("agent") ? f.agentId : undefined,
    courierId: offers("courier") ? f.courierId : undefined,
    warehouseId: offers("warehouse") ? f.warehouseId : undefined,
    branchId: offers("branch") && posOn ? f.branchId : undefined,
  };
}

/** Every report limits its figures to the actor's record scope; this states it above them (and in the summary CSV). */
export async function runReport(actor: StaffActor, key: ReportKey, filters: ReportFilters): Promise<ReportResult> {
  await assertOpen(actor, key);
  const posOn = (await enabledModuleKeys(actor.businessId)).has("pos");
  const [result, assignedOnly] = await Promise.all([RUNNERS[key](actor, applicable(key, filters, posOn)), isAssignedOnly(actor)]);
  // Stock belongs to nobody, and these reports say themselves which figures they hide.
  if (!assignedOnly || ["inventory", "finance", "pos", "distribution", "production", "trade"].includes(key)) return result;
  const note = key === "crm" ? "Your assigned records only: leads, follow-ups, tickets and orders assigned to you." : "Your assigned records only: orders assigned to you.";
  return { ...result, notes: [note, ...result.notes] };
}

export interface FilterOption {
  id: string;
  label: string;
}

export interface ReportFilterOptions {
  categories: FilterOption[];
  brands: FilterOption[];
  agents: FilterOption[];
  couriers: FilterOption[];
  warehouses: FilterOption[];
  branches: FilterOption[];
}

async function when<T>(wanted: boolean, query: () => PromiseLike<T[]>): Promise<T[]> {
  return wanted ? query() : [];
}

/** Choices for the filters this report offers (names only), within the actor's record scope. */
export async function getReportFilterOptions(actor: StaffActor, key: ReportKey): Promise<ReportFilterOptions> {
  await assertOpen(actor, key);
  const businessId = actor.businessId;
  const [assignees, warehouseIds, locationIds, enabled] = await Promise.all([scopedAssignees(actor), scopedWarehouseIds(actor), scopedLocationIds(actor), enabledModuleKeys(businessId)]);
  const offers = (k: ReportFilterKey) => reportDefinition(key).filters.includes(k);
  const [categories, brands, agents, couriers, warehouses, branches] = await Promise.all([
    when(offers("category"), () => db.category.findMany({ where: { businessId }, orderBy: { name: "asc" }, select: { id: true, name: true, parent: { select: { name: true } } } })),
    when(offers("brand"), () => db.brand.findMany({ where: { businessId }, orderBy: { name: "asc" }, select: { id: true, name: true } })),
    when(offers("agent"), () => db.staffMember.findMany({ where: { businessId, ...(assignees && key === "crm" ? { userId: { in: assignees } } : {}) }, orderBy: { user: { name: "asc" } }, select: { userId: true, user: { select: { name: true } } } })),
    when(offers("courier"), () => db.courierProvider.findMany({ where: { businessId }, orderBy: { name: "asc" }, select: { id: true, name: true } })),
    when(offers("warehouse"), () => db.warehouse.findMany({ where: { businessId, ...(warehouseIds ? { id: { in: warehouseIds } } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true } })),
    when(offers("branch") && enabled.has("pos"), () => db.retailLocation.findMany({ where: { businessId, ...(locationIds ? { id: { in: locationIds } } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true } })),
  ]);
  return {
    categories: categories.map((c) => ({ id: c.id, label: c.parent ? `${c.parent.name} › ${c.name}` : c.name })).sort((a, b) => a.label.localeCompare(b.label)),
    brands: brands.map((b) => ({ id: b.id, label: b.name })),
    agents: agents.map((a) => ({ id: a.userId, label: a.user.name })),
    couriers: couriers.map((c) => ({ id: c.id, label: c.name })),
    warehouses: warehouses.map((w) => ({ id: w.id, label: w.name })),
    branches: branches.map((b) => ({ id: b.id, label: b.name })),
  };
}

/** One table of a report, or "summary" for its headline figures with their definitions. */
export async function exportReportCsv(actor: StaffActor, key: ReportKey, filters: ReportFilters, tableKey: string): Promise<{ csv: string; rowCount: number }> {
  await assertOpen(actor, key);
  assertCan(actor, "reports.export");
  const result = await runReport(actor, key, filters);
  let csv: string;
  let rowCount: number;
  if (tableKey === "summary") {
    rowCount = result.metrics.length;
    csv = toCsv(result.metrics, [
      { header: "Metric", value: (m) => csvHeader({ key: m.metric, label: METRICS[m.metric].label, format: m.format }) },
      { header: "Value", value: (m) => csvValue(m.value, m.format) },
      { header: "Note", value: (m) => m.note },
      { header: "Definition", value: (m) => METRICS[m.metric].definition },
    ]);
    csv += result.notes.map((n) => `${escapeCsvCell("Note")},${escapeCsvCell(n)}\r\n`).join("");
  } else {
    const table = result.tables.find((t) => t.key === tableKey);
    if (!table) throw new NotFoundError("Report table");
    rowCount = table.rows.length;
    csv = toCsv(
      table.rows,
      table.columns.map((c) => ({ header: csvHeader(c), value: (row) => csvValue(row.cells[c.key], c.format) })),
    );
  }
  await db.$transaction((tx) =>
    recordAudit(tx, actor, { action: "report.exported", entityType: "Report", entityId: key, after: { table: tableKey, rows: rowCount, from: filters.period.fromDay, to: filters.period.toDay } }),
  );
  return { csv, rowCount };
}
