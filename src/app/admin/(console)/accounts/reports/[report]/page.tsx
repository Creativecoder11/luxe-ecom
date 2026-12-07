import { Download } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, Card, EmptyState } from "@/components/ui/display";
import { Input, Label, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { cn } from "@/lib/utils/cn";
import { listAccounts } from "@/modules/accounting/account.service";
import { buildReport, isReportKey, REPORTS, type ReportCell } from "@/modules/accounting/report.service";
import { ledgerMoney } from "@/modules/accounting/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { AccountsHeader, businessMonthStart, businessToday, first, type SearchParams } from "../../shared";

export const metadata: Metadata = { title: "Accounting report" };

const cellText = (cell: ReportCell | undefined) => (typeof cell === "bigint" ? ledgerMoney(cell) : (cell ?? ""));

async function Report({ params, searchParams }: { params: Promise<{ report: string }>; searchParams: SearchParams }) {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const [{ report: key }, sp] = await Promise.all([params, searchParams]);
  if (!isReportKey(key)) notFound();
  const definition = REPORTS[key];
  const ledger = key === "general-ledger";
  const accounts = ledger ? (await listAccounts(actor)).map((a) => a.account) : [];
  const to = first(sp.to) ?? businessToday();
  // Reports on a date have no first day.
  const from = definition.dates === "asOf" ? to : (first(sp.from) ?? businessMonthStart());
  const accountId = ledger ? (first(sp.account) ?? accounts[0]?.id) : undefined;
  const result = await buildReport(actor, key, { from, to, accountId }).catch((e: unknown) => {
    if (e instanceof ValidationError || e instanceof NotFoundError) return e.message;
    throw e;
  });
  const query = new URLSearchParams({ report: key, from, to, ...(accountId ? { account: accountId } : {}) });
  return (
    <>
      <AccountsHeader
        active="reports"
        title={definition.label}
        description={typeof result === "string" ? definition.description : result.subtitle}
        actions={can(actor, "reports.export") && typeof result !== "string" ? <a href={`/admin/accounts/reports/export?${query}`} className={buttonVariants({ variant: "outline" })}><Download /> Download CSV</a> : null}
      />
      <Card className="mb-4 p-4">
        <form aria-label="Report dates" className="flex flex-wrap items-end gap-3">
          {ledger ? (
            <div className="w-full space-y-1 sm:w-72">
              <Label htmlFor="r-account">Account</Label>
              <Select id="r-account" name="account" defaultValue={accountId} className="h-9">
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
              </Select>
            </div>
          ) : null}
          {definition.dates === "range" ? <div className="space-y-1"><Label htmlFor="r-from">From</Label><Input id="r-from" type="date" name="from" defaultValue={from} className="h-9" /></div> : null}
          <div className="space-y-1"><Label htmlFor="r-to">{definition.dates === "range" ? "To" : "As of"}</Label><Input id="r-to" type="date" name="to" defaultValue={to} className="h-9" /></div>
          <Button type="submit" variant="outline" className="h-9">Show report</Button>
        </form>
      </Card>
      {typeof result === "string" ? (
        <Alert tone="danger">{result}</Alert>
      ) : (
        <>
          {result.warning ? <Alert tone="danger" className="mb-4">{result.warning}</Alert> : null}
          <Card>
            {result.rows.length === 0 ? (
              <EmptyState title="Nothing to show" className="border-0" description="There is nothing recorded for these dates." />
            ) : (
              <Table>
                <THead><tr>{result.columns.map((c) => <Th key={c.label} className={c.numeric ? "text-right" : undefined}>{c.label}</Th>)}</tr></THead>
                <TBody>
                  {result.rows.map((row, i) => (
                    <Tr key={i} className={row.kind === "section" ? "bg-surface-muted/60" : undefined}>
                      {result.columns.map((c, j) => {
                        const value = cellText(row.cells[j]);
                        return (
                          <Td key={c.label} className={cn(c.numeric && "text-right tabular-nums", row.kind && "font-semibold")}>
                            {row.href && j === 1 ? <Link href={row.href} className="hover:underline">{value}</Link> : value}
                          </Td>
                        );
                      })}
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
          <ul className="mt-4 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
            {result.notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
        </>
      )}
      <p className="mt-6"><Link href="/admin/accounts/reports" className="text-sm text-muted-foreground hover:underline">← All accounting reports</Link></p>
    </>
  );
}

export default function ReportPage({ params, searchParams }: { params: Promise<{ report: string }>; searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Report params={params} searchParams={searchParams} />
    </Suspense>
  );
}
