import { Download } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Card } from "@/components/ui/display";
import { Field, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { isModuleEnabled } from "@/modules/features/flags";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { SOURCE_LABEL } from "@/modules/orders/labels";
import { missingReportPermission } from "@/modules/reports/access";
import { isReportKey, reportDefinition, type ReportFilterKey } from "@/modules/reports/report-definitions";
import { businessDay, filterParams, parseReportFilters, PRESET_LABEL, PRESETS, SOURCES, type RawParams } from "@/modules/reports/report-filters";
import { getReportFilterOptions, runReport } from "@/modules/reports/report.service";
import { PeriodFields } from "../period-fields";
import { DefinitionList, MetricGrid, ReportChartCard, ReportTableCard, tablePageParam } from "../report-view";

export const metadata: Metadata = { title: "Report" };

interface Props {
  params: Promise<{ report: string }>;
  searchParams: Promise<RawParams>;
}

function FilterSelect({ id, name, label, value, all, options }: { id: string; name: string; label: string; value: string | undefined; all: string | null; options: { id: string; label: string }[] }) {
  return (
    <Field id={id} label={label}>
      {(aria) => (
        <Select {...aria} name={name} defaultValue={value ?? ""}>
          {all !== null ? <option value="">{all}</option> : null}
          {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </Select>
      )}
    </Field>
  );
}

async function Report({ params, searchParams }: Props) {
  const [{ report: key }, raw] = await Promise.all([params, searchParams]);
  const actor = await requireStaff();
  if (!isReportKey(key)) notFound();
  const required = reportDefinition(key).module;
  if (required && !(await isModuleEnabled(actor.businessId, required))) notFound();
  const missing = missingReportPermission(actor, key);
  if (missing) return <AccessDenied permission={missing} />;
  const report = reportDefinition(key);
  const now = new Date();
  const filters = parseReportFilters(raw, now);
  const [result, options] = await Promise.all([runReport(actor, key, filters), getReportFilterOptions(actor, key)]);
  const offers = (k: ReportFilterKey) => report.filters.includes(k);
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(filterParams(raw))) if (v) query.set(k, v);
  const exportHref = (table: string) => {
    if (!can(actor, "reports.export")) return null;
    const sp = new URLSearchParams(query);
    sp.set("table", table);
    return `/admin/reports/${key}/export?${sp}`;
  };
  const summaryHref = exportHref("summary");
  // Each table pages on its own; changing one keeps the others.
  const tablePage = (table: string) => Number(raw[tablePageParam(table)]) || 1;
  const tablePages = Object.fromEntries(result.tables.filter((t) => tablePage(t.key) > 1).map((t) => [tablePageParam(t.key), String(tablePage(t.key))]));

  return (
    <>
      <AdminPageHeader
        title={report.title}
        description={offers("period") ? `${filters.period.label}. ${report.summary}` : report.summary}
        actions={
          <>
            <Link href="/admin/reports" className={buttonVariants({ variant: "outline", size: "sm" })}>All reports</Link>
            {summaryHref ? <a href={summaryHref} className={buttonVariants({ variant: "outline", size: "sm" })}><Download /> Export summary</a> : null}
          </>
        }
      />
      {filters.period.problem && offers("period") ? <Alert tone="warning" className="mb-4">{filters.period.problem}</Alert> : null}
      <Card className="mb-4 p-4">
        {/* Remounted per query so the controls always show the filters in use. */}
        <form key={query.toString()} role="search" aria-label="Filter report" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
          {offers("period") ? (
            <PeriodFields
              preset={filters.period.preset}
              from={filters.period.preset === "custom" ? (filters.period.fromDay ?? "") : ""}
              to={filters.period.preset === "custom" ? filters.period.toDay : ""}
              today={businessDay(now)}
              presets={PRESETS.map((p) => ({ value: p, label: PRESET_LABEL[p] }))}
            />
          ) : null}
          {offers("group") ? <FilterSelect id="rf-group" name="group" label="Show by" value={filters.group} all={null} options={[{ id: "day", label: "Day" }, { id: "month", label: "Month" }]} /> : null}
          {offers("by") ? <FilterSelect id="rf-by" name="by" label="Show by" value={filters.by} all={null} options={[{ id: "product", label: "Product" }, { id: "category", label: "Category" }, { id: "brand", label: "Brand" }]} /> : null}
          {offers("source") ? <FilterSelect id="rf-source" name="source" label="Channel" value={filters.source} all="All channels" options={SOURCES.map((s) => ({ id: s, label: SOURCE_LABEL[s] ?? s }))} /> : null}
          {offers("branch") && options.branches.length ? <FilterSelect id="rf-branch" name="branch" label="Retail location" value={filters.branchId} all="All locations and online" options={options.branches} /> : null}
          {offers("category") ? <FilterSelect id="rf-category" name="category" label="Category" value={filters.categoryId} all="All categories" options={options.categories} /> : null}
          {offers("brand") ? <FilterSelect id="rf-brand" name="brand" label="Brand" value={filters.brandId} all="All brands" options={options.brands} /> : null}
          {offers("warehouse") ? <FilterSelect id="rf-warehouse" name="warehouse" label="Location" value={filters.warehouseId} all="All locations" options={options.warehouses} /> : null}
          {offers("courier") ? <FilterSelect id="rf-courier" name="courier" label="Courier" value={filters.courierId} all="All couriers" options={options.couriers} /> : null}
          {offers("agent") ? <FilterSelect id="rf-agent" name="agent" label={key === "crm" ? "Agent (assignee)" : "Agent (entered the order)"} value={filters.agentId} all="All agents" options={options.agents} /> : null}
          <div className="flex gap-2">
            <SubmitButton variant="outline">Apply filters</SubmitButton>
            <Link href={`/admin/reports/${key}`} className={buttonVariants({ variant: "ghost" })}>Clear</Link>
          </div>
        </form>
      </Card>
      {result.notes.length > 0 ? (
        <Alert tone="info" className="mb-4">
          <ul className="space-y-1">{result.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </Alert>
      ) : null}
      <MetricGrid metrics={result.metrics} />
      {result.charts.map((c) => <ReportChartCard key={c.title} chart={c} />)}
      {result.tables.map((t) => (
        <ReportTableCard key={t.key} table={t} exportHref={exportHref(t.key)} page={tablePage(t.key)} params={{ ...tablePages, ...Object.fromEntries(query), [tablePageParam(t.key)]: undefined }} basePath={`/admin/reports/${key}`} />
      ))}
      <DefinitionList metrics={[...new Set([...report.metrics, ...result.metrics.map((m) => m.metric)])]} />
    </>
  );
}

export default function ReportPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Report params={params} searchParams={searchParams} />
    </Suspense>
  );
}
