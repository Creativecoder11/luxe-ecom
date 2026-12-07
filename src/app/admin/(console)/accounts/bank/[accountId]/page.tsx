import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input, Label } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import { getReconciliation } from "@/modules/accounting/bank.service";
import { isDateKey, ledgerMoney } from "@/modules/accounting/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { Pager } from "../../../pager";
import { statementLineAction } from "../../actions";
import { ConfirmForm } from "../../confirm-form";
import { MatchForm, StatementImportForm } from "../../ledger-forms";
import { AccountsHeader, businessToday, first, type SearchParams } from "../../shared";

export const metadata: Metadata = { title: "Bank reconciliation" };

async function Reconciliation({ params, searchParams }: { params: Promise<{ accountId: string }>; searchParams: SearchParams }) {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const [{ accountId }, sp] = await Promise.all([params, searchParams]);
  const requested = first(sp.asOf);
  const asOf = requested && isDateKey(requested) ? requested : businessToday();
  const view = first(sp.view) === "matched" ? "matched" : "unmatched";
  const r = await getReconciliation(actor, accountId, { asOf, view, page: Number(first(sp.page) ?? 1) || 1 }).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const s = r.summary;
  const manage = can(actor, "accounting.manage");
  const base = `/admin/accounts/bank/${r.account.id}`;
  return (
    <>
      <AccountsHeader active="bank" title={`${r.account.code} ${r.account.name}`} description="Bank reconciliation" />
      <div className="mb-6 grid gap-6 xl:grid-cols-[1fr_24rem]">
        <Card>
          <CardHeader>
            <CardTitle>Summary as of {formatDate(`${asOf}T00:00:00Z`)}</CardTitle>
            <CardDescription>Compare the expected bank balance with the closing balance on the bank&rsquo;s own statement.</CardDescription>
          </CardHeader>
          <dl className="space-y-2 px-5 pb-4 text-sm tabular-nums">
            <div className="flex justify-between gap-4"><dt>Ledger balance</dt><dd>{ledgerMoney(s.ledgerMinor)}</dd></div>
            <div className="flex justify-between gap-4"><dt>Less ledger lines not matched to the bank ({s.openLedgerCount})</dt><dd>{ledgerMoney(-s.openLedgerMinor)}</dd></div>
            <div className="flex justify-between gap-4"><dt>Plus bank lines not matched to the ledger ({s.openBankCount})</dt><dd>{ledgerMoney(s.openBankMinor)}</dd></div>
            <div className="flex justify-between gap-4 border-t border-border pt-2 font-semibold"><dt>Expected bank balance</dt><dd>{ledgerMoney(s.expectedBankMinor)}</dd></div>
            <div className="flex justify-between gap-4 text-muted-foreground"><dt>Total of imported statement lines ({s.statementCount})</dt><dd>{ledgerMoney(s.statementMinor)}</dd></div>
          </dl>
          <p className="px-5 pb-4 text-xs text-muted-foreground">An opening bank balance counts only if it is a posted entry matched to an imported opening line.</p>
          <form className="flex flex-wrap items-end gap-2 border-t border-border p-4">
            <input type="hidden" name="view" value={view} />
            <div className="space-y-1"><Label htmlFor="as-of">As of</Label><Input id="as-of" type="date" name="asOf" defaultValue={asOf} className="h-9" /></div>
            <Button type="submit" variant="outline" className="h-9">Show date</Button>
          </form>
        </Card>
        {manage ? (
          <Card>
            <CardHeader><CardTitle>Import a statement</CardTitle></CardHeader>
            <div className="px-5 pb-5"><StatementImportForm accountId={r.account.id} /></div>
          </Card>
        ) : null}
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        <Link href={`${base}?asOf=${asOf}`} aria-current={view === "unmatched" ? "page" : undefined} className={buttonVariants({ variant: view === "unmatched" ? "secondary" : "ghost", size: "sm" })}>Unmatched lines</Link>
        <Link href={`${base}?asOf=${asOf}&view=matched`} aria-current={view === "matched" ? "page" : undefined} className={buttonVariants({ variant: view === "matched" ? "secondary" : "ghost", size: "sm" })}>Matched lines</Link>
      </div>
      <Card className="mb-6">
        {r.lines.length === 0 ? (
          <EmptyState title={view === "matched" ? "No matched lines" : "No unmatched lines"} className="border-0" description={s.statementCount ? "Try another date or view." : "Import a bank statement to start."} />
        ) : (
          <Table>
            <THead><tr><Th>Date</Th><Th>Statement line</Th><Th className="text-right">Amount</Th><Th>Ledger</Th></tr></THead>
            <TBody>
              {r.lines.map((l) => (
                <Tr key={l.id}>
                  <Td className="whitespace-nowrap">{formatDate(l.lineDate)}</Td>
                  <Td className="min-w-48"><p>{l.description}</p>{l.reference ? <p className="text-xs text-muted-foreground">{l.reference}</p> : null}</Td>
                  <Td className="text-right tabular-nums">{ledgerMoney(l.amountMinor)}</Td>
                  <Td>
                    {l.matchedTo ? (
                      <div className="flex flex-wrap items-center gap-3">
                        <Link href={`/admin/accounts/journal/${l.matchedTo.id}`} className="font-mono hover:underline">{l.matchedTo.number}</Link>
                        <span className="text-xs text-muted-foreground">{formatDate(l.matchedTo.entryDate)} · {l.matchedTo.memo}</span>
                        {manage ? <ConfirmForm action={statementLineAction} fields={{ statementLineId: l.id, op: "unmatch" }} label="Unmatch" variant="ghost" confirm="Unmatch this line?" /> : null}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {l.candidates.length ? (
                          manage ? <MatchForm statementLineId={l.id} candidates={l.candidates.map((c) => ({ id: c.id, label: `${c.number} · ${formatDate(`${c.dateKey}T00:00:00Z`)} · ${c.memo}${c.reversed ? " (reversed or reversal)" : ""}` }))} /> : <p className="text-sm text-muted-foreground">{l.candidates.length} possible ledger line(s)</p>
                        ) : (
                          <p className="text-sm text-muted-foreground">No unmatched posted line of this amount.</p>
                        )}
                        {manage ? <ConfirmForm action={statementLineAction} fields={{ statementLineId: l.id, op: "delete" }} label="Delete line" variant="ghost" confirm="Delete this imported statement line? Use this only for lines imported by mistake." /> : null}
                      </div>
                    )}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ asOf, view: view === "matched" ? view : undefined }} basePath={base} />
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Posted ledger lines not matched to the bank</CardTitle>
          {s.openLedgerCount > r.outstanding.length ? <CardDescription>The latest {r.outstanding.length} of {s.openLedgerCount}.</CardDescription> : null}
        </CardHeader>
        {r.outstanding.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-muted-foreground">None.</p>
        ) : (
          <Table>
            <THead><tr><Th>Date</Th><Th>Entry</Th><Th>Description</Th><Th className="text-right">Amount</Th></tr></THead>
            <TBody>
              {r.outstanding.map((o) => (
                <Tr key={o.id}>
                  <Td className="whitespace-nowrap">{formatDate(o.entry.entryDate)}</Td>
                  <Td><Link href={`/admin/accounts/journal/${o.entry.id}`} className="font-mono hover:underline">{o.entry.number}</Link></Td>
                  <Td className="min-w-48">{o.entry.memo}</Td>
                  <Td className="text-right tabular-nums">{ledgerMoney(o.amountMinor)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}

export default function ReconciliationPage({ params, searchParams }: { params: Promise<{ accountId: string }>; searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Reconciliation params={params} searchParams={searchParams} />
    </Suspense>
  );
}
