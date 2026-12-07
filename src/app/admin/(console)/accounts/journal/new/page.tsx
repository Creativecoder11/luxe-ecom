import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/display";
import { listAccounts } from "@/modules/accounting/account.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { JournalForm } from "../../journal-forms";
import { AccountsHeader, businessToday } from "../../shared";

export const metadata: Metadata = { title: "New journal entry" };

async function NewEntry() {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  if (!can(actor, "accounting.manage")) return <AccessDenied permission="accounting.manage" />;
  const accounts = await listAccounts(actor, { activeOnly: true });
  return (
    <>
      <AccountsHeader active="journal" title="New journal entry" description="Saved as a draft. Posting it is a separate step." />
      {accounts.length < 2 ? (
        <EmptyState title="Accounts are needed first" description="An entry uses at least two accounts." action={<Link href="/admin/accounts/chart" className={buttonVariants()}>Open chart of accounts</Link>} />
      ) : (
        <JournalForm accounts={accounts.map(({ account: a }) => ({ id: a.id, label: `${a.code} ${a.name}` }))} initial={{ entryDate: businessToday(), memo: "", lines: [] }} />
      )}
    </>
  );
}

export default function NewEntryPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewEntry />
    </Suspense>
  );
}
