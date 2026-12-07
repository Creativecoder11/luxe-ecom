import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { KpiCard } from "@/components/admin/kpi-card";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { formatDate } from "@/lib/format";
import { accountingOverview } from "@/modules/accounting/account.service";
import { unpostedSummary } from "@/modules/accounting/posting.service";
import { ledgerMoney } from "@/modules/accounting/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { createStandardAccountsAction } from "./actions";
import { ConfirmForm } from "./confirm-form";
import { AccountsHeader, businessToday } from "./shared";

export const metadata: Metadata = { title: "Accounting" };

async function Unposted() {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return null;
  const u = await unpostedSummary(actor, businessToday());
  const range = `from=${u.from}&to=${u.to}`;
  return (
    <div className="px-5 pb-5 text-sm">
      <p className="mb-2 text-muted-foreground">{u.total === 0 ? "Everything is posted" : `${u.total} not posted`}, {formatDate(`${u.from}T00:00:00Z`)} to today.{u.oldest ? ` The oldest is from ${formatDate(`${u.oldest}T00:00:00Z`)}.` : ""}</p>
      <ul className="space-y-1">
        {u.byType.map((t) => (
          <li key={t.type} className="flex justify-between gap-4">
            <Link href={`/admin/accounts/posting?${range}&type=${t.type}`} className="hover:underline">{t.label}</Link>
            <span className="tabular-nums">{t.count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

async function Overview() {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const o = await accountingOverview(actor);
  const money = (v: bigint | null) => (v === null ? null : ledgerMoney(v));
  return (
    <>
      <AccountsHeader active="overview" title="Accounting" description="General ledger: accounts, journal, automatic posting, bank reconciliation and reports." />
      {o.accounts === 0 ? (
        <EmptyState
          title="No accounts yet"
          description="Create the standard accounts to start, or add your own on the chart of accounts."
          action={
            <div className="flex flex-col items-center gap-2">
              {can(actor, "accounting.manage") ? <ConfirmForm action={createStandardAccountsAction} fields={{}} label="Create standard accounts" confirm="Create the standard accounts and their posting rules?" variant="primary" /> : null}
              <Link href="/admin/accounts/chart" className={buttonVariants({ variant: "outline", size: "sm" })}>Open chart of accounts</Link>
            </div>
          }
        />
      ) : (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            <KpiCard label="Cash" value={money(o.cash)} definition="Posted balance of the account mapped as cash." />
            <KpiCard label="Bank" value={money(o.bank)} definition="Posted balance of the account mapped as bank." />
            <KpiCard label="COD receivable" value={money(o.codReceivable)} definition="Posted balance of the account mapped as COD receivable." />
          </div>
          <div className="mb-6 grid gap-6 xl:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Fiscal periods</CardTitle>
                <CardDescription>{o.lastClosedYearEnd ? `Last year-end closing: ${formatDate(`${o.lastClosedYearEnd}T00:00:00Z`)}.` : "No year has been closed yet."}</CardDescription>
              </CardHeader>
              {o.periods.length === 0 ? (
                <p className="px-5 pb-5 text-sm text-muted-foreground">No fiscal periods yet. <Link href="/admin/accounts/periods" className="underline">Create one</Link></p>
              ) : (
                <ul className="space-y-2 px-5 pb-5 text-sm">
                  {o.periods.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span>{p.name} <span className="text-xs text-muted-foreground">{formatDate(p.startsOn)} to {formatDate(p.endsOn)}</span></span>
                      <span className="flex items-center gap-2">
                        {p.current ? <Badge tone="primary">Current</Badge> : null}
                        {p.overdue ? <Badge tone="warning">Ended, still open</Badge> : <Badge tone={p.status === "OPEN" ? "info" : "neutral"}>{p.status === "OPEN" ? "Open" : "Closed"}</Badge>}
                      </span>
                    </li>
                  ))}
                  <li><Link href="/admin/accounts/periods" className="text-xs underline">All fiscal periods</Link></li>
                </ul>
              )}
            </Card>
            <Card>
              <CardHeader><CardTitle>Unposted documents</CardTitle></CardHeader>
              <Suspense fallback={<p className="px-5 pb-5 text-sm text-muted-foreground">Counting documents…</p>}>
                <Unposted />
              </Suspense>
            </Card>
          </div>
          <div className="mb-6 flex flex-wrap gap-2">
            {can(actor, "accounting.manage") ? <Link href="/admin/accounts/journal/new" className={buttonVariants({ variant: "outline", size: "sm" })}>Create journal entry</Link> : null}
            <Link href="/admin/accounts/reports/profit-and-loss" className={buttonVariants({ variant: "outline", size: "sm" })}>Open profit and loss</Link>
            <Link href="/admin/accounts/reports/balance-sheet" className={buttonVariants({ variant: "outline", size: "sm" })}>Open balance sheet</Link>
            <Link href="/admin/accounts/reports/trial-balance" className={buttonVariants({ variant: "outline", size: "sm" })}>Open trial balance</Link>
            {o.hasOpening ? null : <Link href="/admin/accounts/opening" className={buttonVariants({ variant: "outline", size: "sm" })}>Enter opening balances</Link>}
            <Link href="/admin/accounts/year-end" className={buttonVariants({ variant: "outline", size: "sm" })}>Check year-end closing</Link>
          </div>
          <Card>
            <CardHeader><CardTitle>Ledger status</CardTitle></CardHeader>
            <dl className="grid gap-4 px-5 pb-5 text-sm sm:grid-cols-2 xl:grid-cols-4">
              <div><dt className="text-muted-foreground">Posted entries</dt><dd className="tabular-nums"><Link href="/admin/accounts/journal?status=POSTED" className="hover:underline">{o.posted}</Link></dd></div>
              <div><dt className="text-muted-foreground">Drafts</dt><dd className="tabular-nums"><Link href="/admin/accounts/journal?status=DRAFT" className="hover:underline">{o.drafts}</Link></dd></div>
              <div><dt className="text-muted-foreground">Open fiscal periods</dt><dd className="tabular-nums"><Link href="/admin/accounts/periods" className="hover:underline">{o.openPeriods}</Link></dd></div>
              <div><dt className="text-muted-foreground">Unmatched bank lines</dt><dd className="tabular-nums"><Link href="/admin/accounts/bank" className="hover:underline">{o.unmatched}</Link></dd></div>
            </dl>
          </Card>
        </>
      )}
    </>
  );
}

export default function AccountsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Overview />
    </Suspense>
  );
}
