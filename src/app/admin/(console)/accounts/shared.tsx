import Link from "next/link";
import type { ReactNode } from "react";
import { AdminPageHeader } from "@/components/admin/page-header";
import { Alert } from "@/components/ui/display";
import { LEDGER_NOTICE, NET_RESULT_NOTICE } from "@/modules/accounting/rules";
import { businessPeriodStart } from "@/modules/reports/definitions";
import { cn } from "@/lib/utils/cn";

const TABS = [
  { key: "overview", label: "Overview", href: "/admin/accounts" },
  { key: "chart", label: "Chart of accounts", href: "/admin/accounts/chart" },
  { key: "mappings", label: "Posting rules", href: "/admin/accounts/mappings" },
  { key: "journal", label: "Journal", href: "/admin/accounts/journal" },
  { key: "posting", label: "Automatic posting", href: "/admin/accounts/posting" },
  { key: "bank", label: "Bank reconciliation", href: "/admin/accounts/bank" },
  { key: "periods", label: "Fiscal periods", href: "/admin/accounts/periods" },
  { key: "opening", label: "Opening balances", href: "/admin/accounts/opening" },
  { key: "year-end", label: "Year-end closing", href: "/admin/accounts/year-end" },
  { key: "reports", label: "Reports", href: "/admin/accounts/reports" },
] as const;

export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

const dhakaDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit" });
export const businessToday = () => dhakaDay.format(new Date());
export const businessMonthStart = () => dhakaDay.format(businessPeriodStart("month", new Date()));

/** Title, section links and the standing disclosure of every accounting page. */
export function AccountsHeader({ active, title, description, actions }: { active: (typeof TABS)[number]["key"]; title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <>
      <AdminPageHeader title={title} description={description} actions={actions} />
      <nav aria-label="Accounting sections" className="mb-4 flex gap-1 overflow-x-auto border-b border-border pb-2">
        {TABS.map((t) => (
          <Link
            key={t.key}
            href={t.href}
            aria-current={t.key === active ? "page" : undefined}
            className={cn("rounded-md px-3 py-1.5 text-sm whitespace-nowrap hover:bg-surface-muted", t.key === active ? "bg-surface-muted font-semibold" : "text-muted-foreground")}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <Alert tone="info" className="mb-6">{LEDGER_NOTICE} {NET_RESULT_NOTICE}</Alert>
    </>
  );
}
