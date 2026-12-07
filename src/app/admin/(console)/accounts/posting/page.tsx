import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Button } from "@/components/ui/button";
import { Alert, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input, Label, Select } from "@/components/ui/form-controls";
import { formatDate } from "@/lib/format";
import { SOURCE_LABEL, SOURCE_TYPES } from "@/modules/accounting/posting-rules";
import { previewPostings } from "@/modules/accounting/posting.service";
import { ledgerMoney } from "@/modules/accounting/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { Pager } from "../../pager";
import { PostingForm } from "../ledger-forms";
import { AccountsHeader, businessMonthStart, businessToday, first, type SearchParams } from "../shared";

export const metadata: Metadata = { title: "Automatic posting" };

async function Posting({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const sp = await searchParams;
  const params = { from: first(sp.from) ?? businessMonthStart(), to: first(sp.to) ?? businessToday(), type: first(sp.type) };
  const r = await previewPostings(actor, { ...params, page: Number(first(sp.page) ?? 1) || 1 });
  return (
    <>
      <AccountsHeader active="posting" title="Automatic posting" description="Documents without a journal entry. Check each entry, then post the ones you choose. A document posts once." />
      <Card className="mb-4 p-4">
        <form role="search" aria-label="Choose documents" className="grid gap-3 sm:grid-cols-4 sm:items-end">
          <div className="space-y-1"><Label htmlFor="p-from">From</Label><Input id="p-from" type="date" name="from" defaultValue={params.from} className="h-9" /></div>
          <div className="space-y-1"><Label htmlFor="p-to">To</Label><Input id="p-to" type="date" name="to" defaultValue={params.to} className="h-9" /></div>
          <div className="space-y-1">
            <Label htmlFor="p-type">Document</Label>
            <Select id="p-type" name="type" defaultValue={params.type ?? ""} className="h-9">
              <option value="">All documents</option>
              {SOURCE_TYPES.map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
            </Select>
          </div>
          <Button type="submit" variant="outline" className="h-9">Show documents</Button>
        </form>
      </Card>
      {r.error ? <Alert tone="danger" className="mb-4">{r.error}</Alert> : null}
      {r.error ? null : <p className="mb-3 text-sm text-muted-foreground tabular-nums">{r.total} unposted {r.total === 1 ? "document" : "documents"} in this range.</p>}
      {r.beforeOpening ? <Alert tone="info" className="mb-4">{r.beforeOpening.count} {r.beforeOpening.count === 1 ? "document is" : "documents are"} dated before the opening balances of {formatDate(`${r.beforeOpening.dateKey}T00:00:00Z`)} and left out: those balances already include {r.beforeOpening.count === 1 ? "it" : "them"}.</Alert> : null}
      {r.rows.length ? (
        <PostingForm
          canPost={can(actor, "accounting.post")}
          rows={r.rows.map((row) => ({
            key: row.key,
            date: formatDate(`${row.dateKey}T00:00:00Z`),
            typeLabel: row.typeLabel,
            label: row.label,
            lines: row.lines.map((l) => ({ account: l.account, debit: l.debitMinor > 0n ? ledgerMoney(l.debitMinor) : null, credit: l.creditMinor > 0n ? ledgerMoney(l.creditMinor) : null })),
            notes: row.notes,
            blocked: row.blocked,
          }))}
        />
      ) : r.error ? null : (
        <EmptyState title="Nothing to post" description="Every finished document in this range has a journal entry." action={<Link href="/admin/accounts/journal" className="text-sm underline">Open the journal</Link>} />
      )}
      <Pager page={r.page} pageCount={r.pageCount} params={params} basePath="/admin/accounts/posting" />
      <Card className="mt-6">
        <CardHeader><CardTitle>What is not posted from here</CardTitle></CardHeader>
        <ul className="list-disc space-y-1 px-5 pb-5 pl-9 text-sm text-muted-foreground">
          <li>Opening balances have their own page. Owner money, gateway payouts and stock adjustments: create entries by hand.</li>
          <li>Payments received before delivery: they are posted with the sale when the order is delivered.</li>
          <li>Courier charges recorded outside a COD statement, and bills without a purchase order.</li>
          <li>VAT on purchases and expenses: they post at full cost.</li>
        </ul>
      </Card>
    </>
  );
}

export default function PostingPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Posting searchParams={searchParams} />
    </Suspense>
  );
}
