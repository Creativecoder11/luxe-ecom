import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Card, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { listBankAccounts } from "@/modules/accounting/bank.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { AccountsHeader } from "../shared";

export const metadata: Metadata = { title: "Bank reconciliation" };

async function Bank() {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const accounts = await listBankAccounts(actor);
  return (
    <>
      <AccountsHeader active="bank" title="Bank reconciliation" description="Choose an asset account, import its statement and match each line to a posted ledger line." />
      <Card>
        {accounts.length === 0 ? (
          <EmptyState title="No asset accounts yet" className="border-0" description={<Link href="/admin/accounts/chart" className="underline">Open the chart of accounts</Link>} />
        ) : (
          <Table>
            <THead><tr><Th>Account</Th><Th className="text-right">Statement lines</Th><Th className="text-right">Unmatched</Th></tr></THead>
            <TBody>
              {accounts.map((a) => (
                <Tr key={a.id}>
                  <Td><Link href={`/admin/accounts/bank/${a.id}`} className="font-medium hover:underline"><span className="font-mono">{a.code}</span> {a.name}</Link></Td>
                  <Td className="text-right tabular-nums">{a.lines}</Td>
                  <Td className="text-right tabular-nums">{a.unmatched}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}

export default function BankPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Bank />
    </Suspense>
  );
}
