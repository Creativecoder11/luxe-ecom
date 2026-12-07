import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { getAccount, listAccounts } from "@/modules/accounting/account.service";
import { ACCOUNT_TYPE_LABEL, ACCOUNT_TYPES, mappingDefinition } from "@/modules/accounting/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { saveAccountAction } from "../../actions";
import { AccountsHeader } from "../../shared";

export const metadata: Metadata = { title: "Account" };

async function AccountDetail({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const { id } = await params;
  const account = await getAccount(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const others = (await listAccounts(actor)).map((a) => a.account).filter((a) => a.id !== account.id && a.type === account.type && (a.isActive || a.id === account.parentId));
  return (
    <>
      <AccountsHeader
        active="chart"
        title={`${account.code} ${account.name}`}
        description={<span className="flex flex-wrap items-center gap-2"><Badge>{ACCOUNT_TYPE_LABEL[account.type]}</Badge><Badge tone={account.isActive ? "success" : "neutral"}>{account.isActive ? "Active" : "Inactive"}</Badge></span>}
        actions={
          <>
            <Link href={`/admin/accounts/reports/general-ledger?account=${account.id}`} className={buttonVariants({ variant: "outline" })}>View ledger</Link>
            <Link href={`/admin/accounts/journal?account=${account.id}`} className={buttonVariants({ variant: "outline" })}>View entries</Link>
          </>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        {can(actor, "accounting.manage") ? (
          <Card>
            <CardHeader><CardTitle>Edit account</CardTitle></CardHeader>
            <div className="px-5 pb-5">
              <ActionForm
                action={saveAccountAction}
                columns={2}
                submitLabel="Save account"
                fields={[
                  { kind: "hidden", name: "accountId", value: account.id },
                  { kind: "text", name: "code", label: "Code", defaultValue: account.code, required: true },
                  { kind: "text", name: "name", label: "Name", defaultValue: account.name, required: true },
                  { kind: "select", name: "type", label: "Type", defaultValue: account.type, hint: "Cannot change once the account is used.", options: ACCOUNT_TYPES.map((t) => ({ value: t, label: ACCOUNT_TYPE_LABEL[t] })) },
                  { kind: "select", name: "parentId", label: "Under", defaultValue: account.parentId ?? "", options: [{ value: "", label: "Top level" }, ...others.map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))] },
                  { kind: "checkbox", name: "isActive", label: "Active (inactive accounts keep their history but take no new entries)", defaultChecked: account.isActive, wide: true },
                ]}
              />
            </div>
          </Card>
        ) : null}
        <Card>
          <CardHeader><CardTitle>Use</CardTitle></CardHeader>
          <dl className="space-y-2 px-5 pb-5 text-sm">
            <div className="flex justify-between"><dt className="text-muted-foreground">Journal lines</dt><dd className="tabular-nums">{account._count.journalLines}</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">Sub-accounts</dt><dd className="tabular-nums">{account._count.children}</dd></div>
            <div className="flex justify-between"><dt className="text-muted-foreground">Bank statement lines</dt><dd className="tabular-nums">{account._count.bankStatementLines}</dd></div>
            <div><dt className="text-muted-foreground">Posting rules</dt><dd>{account.accountMappings.map((m) => mappingDefinition(m.key)?.label ?? m.key).join(", ") || "None"}</dd></div>
          </dl>
        </Card>
      </div>
      <p className="mt-6"><Link href="/admin/accounts/chart" className="text-sm text-muted-foreground hover:underline">← Chart of accounts</Link></p>
    </>
  );
}

export default function AccountPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <AccountDetail params={params} />
    </Suspense>
  );
}
