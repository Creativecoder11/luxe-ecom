import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { chartOfAccounts } from "@/modules/accounting/account.service";
import { ACCOUNT_TYPE_LABEL, ACCOUNT_TYPES, ledgerMoney, naturalBalance } from "@/modules/accounting/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { createStandardAccountsAction, saveAccountAction } from "../actions";
import { ConfirmForm } from "../confirm-form";
import { AccountsHeader } from "../shared";

export const metadata: Metadata = { title: "Chart of accounts" };

async function Chart() {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const accounts = await chartOfAccounts(actor);
  const manage = can(actor, "accounting.manage");
  return (
    <>
      <AccountsHeader active="chart" title="Chart of accounts" description="Balances are posted entries to date: debit less credit for assets and expenses, credit less debit for the others." />
      <Card className="mb-6">
        {accounts.length === 0 ? (
          <EmptyState
            title="No accounts yet"
            className="border-0"
            description="Create the standard accounts, or add your own below."
            action={manage ? <ConfirmForm action={createStandardAccountsAction} fields={{}} label="Create standard accounts" confirm="Create 15 standard accounts and their posting rules?" variant="primary" /> : null}
          />
        ) : (
          <Table>
            <THead><tr><Th>Code</Th><Th>Account</Th><Th>Type</Th><Th className="text-right">Balance</Th><Th>Status</Th></tr></THead>
            <TBody>
              {accounts.map((a) => (
                <Tr key={a.id}>
                  <Td className="font-mono">{a.code}</Td>
                  <Td>
                    <span style={{ paddingLeft: `${Math.min(a.depth, 6) * 1.25}rem` }}>
                      <Link href={`/admin/accounts/chart/${a.id}`} className="font-medium hover:underline">{a.name}</Link>
                    </span>
                  </Td>
                  <Td>{ACCOUNT_TYPE_LABEL[a.type]}</Td>
                  <Td className="text-right tabular-nums">{ledgerMoney(naturalBalance(a.type, a.debit, a.credit))}</Td>
                  <Td><Badge tone={a.isActive ? "success" : "neutral"}>{a.isActive ? "Active" : "Inactive"}</Badge></Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {manage ? (
        <Card>
          <CardHeader><CardTitle>Add an account</CardTitle></CardHeader>
          <div className="px-5 pb-5">
            <ActionForm
              action={saveAccountAction}
              columns={2}
              submitLabel="Add account"
              fields={[
                { kind: "text", name: "code", label: "Code", required: true },
                { kind: "text", name: "name", label: "Name", required: true },
                { kind: "select", name: "type", label: "Type", required: true, options: [{ value: "", label: "Choose a type" }, ...ACCOUNT_TYPES.map((t) => ({ value: t, label: ACCOUNT_TYPE_LABEL[t] }))] },
                { kind: "select", name: "parentId", label: "Under (optional)", hint: "Must have the same type.", options: [{ value: "", label: "Top level" }, ...accounts.filter((a) => a.isActive).map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))] },
              ]}
            />
          </div>
        </Card>
      ) : null}
    </>
  );
}

export default function ChartPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Chart />
    </Suspense>
  );
}
