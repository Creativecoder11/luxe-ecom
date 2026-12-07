import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Field, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { listExpenseCategories, listExpenseLocations, listExpenses } from "@/modules/finance/expense.service";
import { expenseMethodLabel } from "@/modules/finance/rules";
import { can } from "@/modules/identity/actor";
import { isAssignedOnly, scopedLocationIds } from "@/modules/identity/scope";
import { requireStaff } from "@/modules/identity/session";
import { businessDay, filterParams, parsePeriod, type RawParams } from "@/modules/reports/report-filters";
import { Pager } from "../pager";
import { ExpenseForm, VoidExpenseForm } from "./finance-forms";
import { ExportLimitNote, ExportLink, Figure, FinanceFilter, FinanceShell, NotMigrated, ScopeHidden } from "./finance-shell";

export const metadata: Metadata = { title: "Finance" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Expenses({ searchParams }: { searchParams: Promise<RawParams> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "finance.view")) return <AccessDenied permission="finance.view" />;
  const shell = { active: "/admin/finance" as const, description: "Money spent on running the business, recorded by hand.", canReport: can(actor, "reports.view") };
  if (await isAssignedOnly(actor)) return <FinanceShell {...shell}><ScopeHidden /></FinanceShell>;
  const now = new Date();
  const dates = filterParams(sp);
  const period = parsePeriod(dates, now);
  const stateParam = first(sp.state);
  const state = stateParam === "active" || stateParam === "voided" ? stateParam : undefined;
  const categoryId = dates.category;
  const locationId = first(sp.location);
  const [categories, result, locations, scopedLocations] = await Promise.all([
    listExpenseCategories(actor),
    listExpenses(actor, { period, categoryId, state, locationId, page: Number(first(sp.page) ?? 1) || 1 }),
    listExpenseLocations(actor),
    scopedLocationIds(actor),
  ]);
  if (categories === null || result === null) {
    return (
      <FinanceShell {...shell}>
        <NotMigrated what="The expense register is" />
      </FinanceShell>
    );
  }
  const manage = can(actor, "finance.manage");
  const active = categories.filter((c) => c.isActive);
  const params: Record<string, string | undefined> = { period: dates.period, from: dates.from, to: dates.to, category: categoryId, state, location: locationId };
  const exportQuery = new URLSearchParams({ register: "expenses" });
  for (const [k, v] of Object.entries(params)) if (v) exportQuery.set(k, v);

  return (
    <FinanceShell {...shell}>
      {manage ? (
        <Card className="mb-4">
          <CardHeader><CardTitle>Record an expense</CardTitle></CardHeader>
          <div className="p-5 pt-0">
            {active.length > 0 ? (
              <ExpenseForm categories={active.map((c) => ({ id: c.id, name: c.name }))} locations={locations ?? []} locationRequired={scopedLocations !== null} today={businessDay(now)} />
            ) : (
              <p className="text-sm text-muted-foreground">
                <Link href="/admin/finance/categories" className="font-medium text-foreground underline underline-offset-4">Add an expense category</Link> first.
              </p>
            )}
          </div>
        </Card>
      ) : null}
      <FinanceFilter period={period} now={now} basePath="/admin/finance">
        <Field id="exp-filter-category" label="Category">
          {(aria) => (
            <Select {...aria} name="category" defaultValue={categoryId ?? ""} key={categoryId ?? "all"}>
              <option value="">All categories</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.isActive ? c.name : `${c.name} (inactive)`}</option>)}
            </Select>
          )}
        </Field>
        <Field id="exp-filter-state" label="State">
          {(aria) => (
            <Select {...aria} name="state" defaultValue={state ?? ""} key={state ?? "all"}>
              <option value="">All entries</option>
              <option value="active">Not voided</option>
              <option value="voided">Voided</option>
            </Select>
          )}
        </Field>
        {locations && locations.length > 0 ? (
          <Field id="exp-filter-location" label="Branch">
            {(aria) => (
              <Select {...aria} name="location" defaultValue={locationId ?? ""} key={locationId ?? "all"}>
                <option value="">All branches</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
            )}
          </Field>
        ) : null}
      </FinanceFilter>
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <Figure label="Expenses" value={formatMoney(result.activeTotalMinor)} hint={`${period.label} · ${result.activeCount} entries, voided ones excluded`} />
      </div>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-3">
          <CardTitle>Expense register</CardTitle>
          <ExportLink href={can(actor, "reports.export") && result.total > 0 ? `/admin/finance/export?${exportQuery}` : null} />
        </div>
        {result.rows.length === 0 ? (
          <EmptyState title="No expenses match" description="Change the period or filters, or record an expense." className="m-4 mt-0" />
        ) : (
          <Table>
            <THead>
              <tr>
                <Th>Number</Th>
                <Th>Date</Th>
                <Th>Category</Th>
                <Th>Details</Th>
                <Th>Paid by</Th>
                <Th className="text-right">Amount</Th>
                <Th>Recorded by</Th>
                {manage ? <Th><span className="sr-only">Actions</span></Th> : null}
              </tr>
            </THead>
            <TBody>
              {result.rows.map((e) => (
                <Tr key={e.id}>
                  <Td className="font-mono">{e.number}</Td>
                  <Td className="whitespace-nowrap">{formatDate(e.spentOn)}</Td>
                  <Td>{e.category.name}</Td>
                  <Td className="min-w-48">
                    {e.payee ? <p>{e.payee}</p> : null}
                    {e.branch ? <p className="text-xs text-muted-foreground">Branch: {e.branch}</p> : null}
                    {e.reference || e.note ? <p className="text-xs text-muted-foreground">{[e.reference, e.note].filter(Boolean).join(" · ")}</p> : null}
                    {e.voidedAt ? (
                      <p className="mt-1 text-xs text-muted-foreground">
                        <Badge tone="danger">Voided</Badge> {formatDate(e.voidedAt)}{e.voidedBy ? ` by ${e.voidedBy}` : ""}: {e.voidReason}
                      </p>
                    ) : null}
                  </Td>
                  <Td>{expenseMethodLabel(e.method)}</Td>
                  <Td className={e.voidedAt ? "text-right text-muted-foreground tabular-nums line-through" : "text-right tabular-nums"}>{formatMoney(e.amountMinor, e.currency)}</Td>
                  <Td className="text-muted-foreground">{e.recordedBy ?? "—"}</Td>
                  {manage ? <Td className="text-right">{e.voidedAt ? null : <VoidExpenseForm expenseId={e.id} number={e.number} />}</Td> : null}
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        {can(actor, "reports.export") ? <ExportLimitNote total={result.total} /> : null}
        <Pager page={result.page} pageCount={result.pageCount} params={params} basePath="/admin/finance" />
      </Card>
    </FinanceShell>
  );
}

export default function FinancePage({ searchParams }: { searchParams: Promise<RawParams> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Expenses searchParams={searchParams} />
    </Suspense>
  );
}
