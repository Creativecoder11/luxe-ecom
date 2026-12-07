import { Download } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { AdminPageHeader } from "@/components/admin/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Card, EmptyState } from "@/components/ui/display";
import { SubmitButton } from "@/components/ui/submit-button";
import { EXPENSE_EXPORT_LIMIT } from "@/modules/finance/expense.service";
import { BUSINESS_WIDE_HIDDEN } from "@/modules/finance/scope";
import { NOT_MIGRATED, OPERATIONAL_NOTICE } from "@/modules/reports/report-definitions";
import { businessDay, PRESET_LABEL, PRESETS, type ReportPeriod } from "@/modules/reports/report-filters";
import { cn } from "@/lib/utils/cn";
import { PeriodFields } from "../reports/period-fields";

const TABS = [
  { href: "/admin/finance", label: "Expenses" },
  { href: "/admin/finance/settlements", label: "COD settlements" },
  { href: "/admin/finance/purchases", label: "Purchase cost" },
  { href: "/admin/finance/categories", label: "Expense categories" },
] as const;

export type FinanceTab = (typeof TABS)[number]["href"];

/** Header, notice and tabs shared by the finance register pages. */
export function FinanceShell({ active, description, canReport, children }: { active: FinanceTab; description: string; canReport: boolean; children: ReactNode }) {
  return (
    <>
      <AdminPageHeader
        title="Finance"
        description={description}
        actions={canReport ? <Link href="/admin/reports/finance" className={buttonVariants({ variant: "outline", size: "sm" })}>Open finance report</Link> : null}
      />
      <nav aria-label="Finance registers" className="mb-4 flex flex-wrap gap-1">
        {TABS.map((t) => (
          <Link
            key={t.href}
            href={t.href}
            aria-current={t.href === active ? "page" : undefined}
            className={cn("rounded-md px-3 py-1.5 text-sm", t.href === active ? "bg-primary text-primary-foreground" : "hover:bg-surface-muted")}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <Alert tone="info" className="mb-4">{OPERATIONAL_NOTICE}</Alert>
      {children}
    </>
  );
}

/** Period filter form; `children` are extra fields. */
export function FinanceFilter({ period, now, basePath, children }: { period: ReportPeriod; now: Date; basePath: string; children?: ReactNode }) {
  return (
    <>
      {period.problem ? <Alert tone="warning" className="mb-4">{period.problem}</Alert> : null}
      <Card className="mb-4 p-4">
        <form key={`${period.preset}-${period.fromDay}-${period.toDay}`} role="search" aria-label="Filter register" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end">
          <PeriodFields
            preset={period.preset}
            from={period.preset === "custom" ? (period.fromDay ?? "") : ""}
            to={period.preset === "custom" ? period.toDay : ""}
            today={businessDay(now)}
            presets={PRESETS.map((p) => ({ value: p, label: PRESET_LABEL[p] }))}
          />
          {children}
          <div className="flex gap-2">
            <SubmitButton variant="outline">Apply filters</SubmitButton>
            <Link href={basePath} className={buttonVariants({ variant: "ghost" })}>Clear</Link>
          </div>
        </form>
      </Card>
    </>
  );
}

export function NotMigrated({ what }: { what: string }) {
  return (
    <Card>
      <EmptyState title={`${what} ${NOT_MIGRATED}`} className="m-4" />
    </Card>
  );
}

/** Staff limited to assigned records (or, with a reason, to locations): the register covers the whole business. */
export function ScopeHidden({ reason }: { reason?: string } = {}) {
  return (
    <Card>
      <EmptyState title="Not available for your account" description={reason ?? BUSINESS_WIDE_HIDDEN} className="m-4" />
    </Card>
  );
}

/** Says when a CSV cannot hold every row of the register. */
export function ExportLimitNote({ total }: { total: number }) {
  return total > EXPENSE_EXPORT_LIMIT ? (
    <p className="border-t border-border px-4 py-3 text-sm text-muted-foreground">
      The CSV holds the first {new Intl.NumberFormat("en-IN").format(EXPENSE_EXPORT_LIMIT)} of {new Intl.NumberFormat("en-IN").format(total)} rows. Choose a shorter period to export the rest.
    </p>
  ) : null;
}

export function ExportLink({ href }: { href: string | null }) {
  return href ? (
    <a href={href} className={buttonVariants({ variant: "outline", size: "sm" })}>
      <Download /> Export CSV
    </a>
  ) : null;
}

export function Figure({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <Card className="p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums">{value}</p>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </Card>
  );
}
