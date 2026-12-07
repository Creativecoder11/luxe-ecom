import { Download } from "lucide-react";
import Link from "next/link";
import { BarChart } from "@/components/admin/charts/bar-chart";
import { LineChart } from "@/components/admin/charts/line-chart";
import { SERIES_COLORS } from "@/components/admin/charts/palette";
import { KpiCard } from "@/components/admin/kpi-card";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatMoney } from "@/lib/money";
import { METRICS, type MetricKey, type ReportChart, type ReportMetric, type ReportTable, type ReportValue, type ReportValueFormat } from "@/modules/reports/report-definitions";
import { PageLinks } from "../finance/page-links";

/** Rows per page on screen; the CSV always has every row. */
const ROWS_ON_SCREEN = 100;

const COUNT = new Intl.NumberFormat("en-IN");

export function formatReportValue(value: ReportValue | undefined, format: ReportValueFormat): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  switch (format) {
    case "money":
      return formatMoney(value);
    case "percent":
      return `${value}%`;
    case "hours":
      return `${COUNT.format(value)} h`;
    case "days":
      return `${COUNT.format(value)} days`;
    default:
      return COUNT.format(value);
  }
}

export function MetricGrid({ metrics }: { metrics: ReportMetric[] }) {
  return (
    <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {metrics.map((m) => (
        <KpiCard
          key={m.metric}
          label={METRICS[m.metric].label}
          value={m.value === null ? null : formatReportValue(m.value, m.format)}
          definition={m.note ? `${m.note}. ${METRICS[m.metric].definition}` : METRICS[m.metric].definition}
        />
      ))}
    </div>
  );
}

export function ReportChartCard({ chart }: { chart: ReportChart }) {
  const series = chart.series.map((s, i) => ({ ...s, color: SERIES_COLORS[i % SERIES_COLORS.length]! }));
  return (
    <Card className="mb-4 min-w-0 p-5">
      <h2 className="mb-3 font-sans text-sm font-medium tracking-normal text-muted-foreground">{chart.title}</h2>
      {chart.kind === "line" ? (
        <LineChart title={chart.title} labels={chart.labels} series={series} format={chart.format} />
      ) : (
        <BarChart title={chart.title} labels={chart.labels} series={series} format={chart.format} />
      )}
    </Card>
  );
}

/** Page parameter of one table, so every table of a report pages on its own. */
export const tablePageParam = (tableKey: string) => `page-${tableKey}`;

export function ReportTableCard({ table, exportHref, page, params, basePath }: { table: ReportTable; exportHref: string | null; page: number; params: Record<string, string | undefined>; basePath: string }) {
  const pageCount = Math.max(1, Math.ceil(table.rows.length / ROWS_ON_SCREEN));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pageCount);
  const from = (current - 1) * ROWS_ON_SCREEN;
  const shown = table.rows.slice(from, from + ROWS_ON_SCREEN);
  return (
    <Card className="mb-4">
      <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-3">
        <div>
          <CardTitle>{table.title}</CardTitle>
          {table.description ? <CardDescription>{table.description}</CardDescription> : null}
        </div>
        {exportHref && table.rows.length > 0 ? (
          <a href={exportHref} className={buttonVariants({ variant: "outline", size: "sm" })}>
            <Download /> Export CSV
          </a>
        ) : null}
      </div>
      {table.rows.length === 0 ? (
        <EmptyState title={table.emptyText} className="m-4 mt-0" />
      ) : (
        <>
          <Table>
            <THead>
              <tr>
                {table.columns.map((c) => (
                  <Th key={c.key} className={c.format === "text" ? undefined : "text-right"}>{c.label}</Th>
                ))}
              </tr>
            </THead>
            <TBody>
              {shown.map((row) => (
                <Tr key={row.key}>
                  {table.columns.map((c, i) => (
                    <Td key={c.key} className={c.format === "text" ? undefined : "text-right tabular-nums"}>
                      {i === 0 && row.href ? (
                        <Link href={row.href} className="font-medium hover:underline">{formatReportValue(row.cells[c.key], c.format)}</Link>
                      ) : (
                        formatReportValue(row.cells[c.key], c.format)
                      )}
                    </Td>
                  ))}
                </Tr>
              ))}
            </TBody>
            {table.total ? (
              <tfoot className="border-t border-border-strong font-semibold">
                <tr>
                  {table.columns.map((c) => (
                    <Td key={c.key} className={c.format === "text" ? undefined : "text-right tabular-nums"}>
                      {table.total?.[c.key] === undefined ? "" : formatReportValue(table.total[c.key], c.format)}
                    </Td>
                  ))}
                </tr>
              </tfoot>
            ) : null}
          </Table>
          {table.rows.length > shown.length ? (
            <p className="border-t border-border px-4 py-3 text-sm text-muted-foreground">
              Rows {COUNT.format(from + 1)} to {COUNT.format(from + shown.length)} of {COUNT.format(table.rows.length)}. {table.total ? "The totals cover all of them. " : ""}{exportHref ? "The CSV has every row." : ""}
            </p>
          ) : null}
          <PageLinks name={tablePageParam(table.key)} page={current} pageCount={pageCount} params={params} basePath={basePath} />
        </>
      )}
    </Card>
  );
}

export function DefinitionList({ metrics }: { metrics: readonly MetricKey[] }) {
  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold">Definitions</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Sales orders are orders that are not drafts and not cancelled, dated by when they were placed. Times are Bangladesh time. A dash means there is no data.
      </p>
      <dl className="mt-4 grid gap-x-8 gap-y-3 text-sm md:grid-cols-2">
        {metrics.map((m) => (
          <div key={m}>
            <dt className="font-medium">{METRICS[m].label}</dt>
            <dd className="text-muted-foreground">{METRICS[m].definition}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
