import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { getEntry } from "@/modules/accounting/journal.service";
import { ledgerMoney } from "@/modules/accounting/rules";
import { recordApprovals } from "@/modules/approvals/records.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { RecordApprovalCard } from "../../../approvals/record-approval";
import { entryAction } from "../../actions";
import { ConfirmForm } from "../../confirm-form";
import { ReverseForm } from "../../journal-forms";
import { AccountsHeader, businessToday, first, type SearchParams } from "../../shared";

export const metadata: Metadata = { title: "Journal entry" };

async function EntryDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const entry = await getEntry(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const approvals = await recordApprovals(actor, "JournalEntry", [entry.id]);
  const draft = entry.status === "DRAFT";
  const manage = can(actor, "accounting.manage");
  const post = can(actor, "accounting.post");
  const today = businessToday();
  const creditTotal = entry.journalLines.reduce((n, l) => n + l.creditMinor, 0n);
  return (
    <>
      <AccountsHeader
        active="journal"
        title={entry.number}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={draft ? "info" : "success"}>{draft ? "Draft" : "Posted"}</Badge> {formatDate(entry.entryDate)} · {entry.memo}</span>}
        actions={draft && manage && !entry.sourceType ? <Link href={`/admin/accounts/journal/${entry.id}/edit`} className={buttonVariants({ variant: "outline" })}>Edit draft</Link> : null}
      />
      {first(sp.saved) && draft ? <Alert tone="success" className="mb-4">Draft saved.</Alert> : null}
      {entry.reversedBy ? <Alert tone="warning" className="mb-4">Reversed by <Link href={`/admin/accounts/journal/${entry.reversedBy.id}`} className="font-mono underline">{entry.reversedBy.number}</Link>.</Alert> : null}
      {entry.reversalOf ? <Alert tone="info" className="mb-4">Reverses <Link href={`/admin/accounts/journal/${entry.reversalOf.id}`} className="font-mono underline">{entry.reversalOf.number}</Link>.</Alert> : null}
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <Card>
          <Table>
            <THead><tr><Th>Account</Th><Th>Note</Th><Th className="text-right">Debit</Th><Th className="text-right">Credit</Th></tr></THead>
            <TBody>
              {entry.journalLines.map((l) => (
                <Tr key={l.id}>
                  <Td>
                    <Link href={`/admin/accounts/reports/general-ledger?account=${l.account.id}`} className="hover:underline"><span className="font-mono">{l.account.code}</span> {l.account.name}</Link>
                    {l.bankStatementLine ? <Badge tone="info" className="ml-2">Bank matched</Badge> : null}
                  </Td>
                  <Td className="text-muted-foreground">{l.memo ?? ""}</Td>
                  <Td className="text-right tabular-nums">{l.debitMinor > 0n ? ledgerMoney(l.debitMinor) : ""}</Td>
                  <Td className="text-right tabular-nums">{l.creditMinor > 0n ? ledgerMoney(l.creditMinor) : ""}</Td>
                </Tr>
              ))}
              <Tr>
                <Td className="font-semibold">Total</Td>
                <Td />
                <Td className="text-right font-semibold tabular-nums">{ledgerMoney(entry.totalMinor)}</Td>
                <Td className="text-right font-semibold tabular-nums">{ledgerMoney(creditTotal)}</Td>
              </Tr>
            </TBody>
          </Table>
        </Card>
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Record</CardTitle></CardHeader>
            <dl className="space-y-2 px-5 pb-5 text-sm">
              <div><dt className="text-muted-foreground">Source</dt><dd>{entry.sourceLabel ? (entry.sourceHref ? <Link href={entry.sourceHref} className="underline">{entry.sourceLabel}</Link> : entry.sourceLabel) : "Manual"}</dd></div>
              <div><dt className="text-muted-foreground">Created</dt><dd>{formatDateTime(entry.createdAt)}{entry.createdByName ? ` by ${entry.createdByName}` : ""}</dd></div>
              {entry.postedAt ? <div><dt className="text-muted-foreground">Posted</dt><dd>{formatDateTime(entry.postedAt)}{entry.postedByName ? ` by ${entry.postedByName}` : ""}</dd></div> : null}
            </dl>
          </Card>
          <RecordApprovalCard approvals={approvals} type="JournalEntry" id={entry.id} ready={draft} />
          {(draft && (manage || (post && !approvals?.blocked.has(entry.id)))) || (entry.canReverse && post) ? (
            <Card>
              <CardHeader><CardTitle>Actions</CardTitle></CardHeader>
              <div className="space-y-3 px-5 pb-5">
                {draft && post && !approvals?.blocked.has(entry.id) ? <ConfirmForm action={entryAction} fields={{ entryId: entry.id, op: "post" }} label="Post entry" pendingLabel="Posting…" variant="primary" confirm={`Post ${entry.number}? A posted entry cannot be edited, only reversed.`} /> : null}
                {draft && manage ? <ConfirmForm action={entryAction} fields={{ entryId: entry.id, op: "delete" }} label="Delete draft" pendingLabel="Deleting…" variant="danger" confirm={`Delete the draft ${entry.number}?`} /> : null}
                {entry.canReverse && post ? (
                  <>
                    <ReverseForm entryId={entry.id} number={entry.number} today={entry.isLedgerEntry || today < entry.dateKey ? entry.dateKey : today} />
                    {entry.isLedgerEntry ? <p className="text-xs text-muted-foreground">It is reversed on its own date, so reopen that fiscal period first. It is refused while a later year is closed.</p> : null}
                    {entry.sourceType && !entry.isLedgerEntry ? <p className="text-xs text-muted-foreground">The document stays marked as posted and is not posted again after a reversal. Create the corrected entry by hand.</p> : null}
                  </>
                ) : null}
              </div>
            </Card>
          ) : null}
          <Link href="/admin/accounts/journal" className="text-sm text-muted-foreground hover:underline">← Journal</Link>
        </div>
      </div>
    </>
  );
}

export default function EntryPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <EntryDetail params={params} searchParams={searchParams} />
    </Suspense>
  );
}
