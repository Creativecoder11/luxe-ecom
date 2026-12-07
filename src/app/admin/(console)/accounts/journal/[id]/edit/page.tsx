import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { NotFoundError } from "@/lib/errors";
import { listAccounts } from "@/modules/accounting/account.service";
import { getEntry } from "@/modules/accounting/journal.service";
import { ledgerDecimal } from "@/modules/accounting/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { JournalForm } from "../../../journal-forms";
import { AccountsHeader } from "../../../shared";

export const metadata: Metadata = { title: "Edit journal entry" };

async function EditEntry({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  if (!can(actor, "accounting.manage")) return <AccessDenied permission="accounting.manage" />;
  const { id } = await params;
  const entry = await getEntry(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  if (entry.status !== "DRAFT" || entry.sourceType) redirect(`/admin/accounts/journal/${entry.id}`);
  const accounts = await listAccounts(actor, { activeOnly: true });
  return (
    <>
      <AccountsHeader active="journal" title={`Edit ${entry.number}`} />
      <JournalForm
        entryId={entry.id}
        accounts={accounts.map(({ account: a }) => ({ id: a.id, label: `${a.code} ${a.name}` }))}
        initial={{
          entryDate: entry.dateKey,
          memo: entry.memo,
          lines: entry.journalLines.map((l) => ({
            accountId: accounts.some((a) => a.account.id === l.accountId) ? l.accountId : "",
            debit: l.debitMinor > 0n ? ledgerDecimal(l.debitMinor) : "",
            credit: l.creditMinor > 0n ? ledgerDecimal(l.creditMinor) : "",
            memo: l.memo ?? "",
          })),
        }}
      />
    </>
  );
}

export default function EditEntryPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <EditEntry params={params} />
    </Suspense>
  );
}
