import { AlarmClock, FileText, Store, Wallet } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { KpiCard } from "@/components/admin/kpi-card";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { getWholesaleOverview } from "@/modules/wholesale/account.service";
import { formatBig, QUOTE_STATUS_LABEL, QUOTE_STATUS_TONE } from "@/modules/wholesale/rules";
import { WholesaleNav } from "./wholesale-nav";

export const metadata: Metadata = { title: "Wholesale" };

async function Wholesale() {
  const actor = await requireModule("wholesale");
  if (!can(actor, "wholesale.view")) return <AccessDenied permission="wholesale.view" />;
  const o = await getWholesaleOverview(actor);
  const waiting = (o.quoteCounts.REQUESTED ?? 0) + (o.quoteCounts.SENT ?? 0) + (o.quoteCounts.ACCEPTED ?? 0);
  return (
    <>
      <AdminPageHeader title="Wholesale" description="Accounts, price lists, quotes and credit." actions={<WholesaleNav />} />
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Active accounts" icon={Store} value={String(o.accountCounts.ACTIVE ?? 0)} definition={`${o.accountCounts.PENDING ?? 0} pending, ${o.accountCounts.SUSPENDED ?? 0} suspended.`} />
        <KpiCard label="Owed by accounts" icon={Wallet} value={formatBig(o.receivableMinor)} definition="Sum of balances above zero." />
        <KpiCard label="Overdue" icon={AlarmClock} value={formatBig(o.overdueMinor)} definition="Charges past their due date that payments do not cover." />
        <KpiCard label="Open quotes" icon={FileText} value={String(waiting)} definition="Requested, sent or accepted." />
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Quotes to handle</CardTitle></CardHeader>
          {o.openQuotes.length === 0 ? (
            <EmptyState title="No open quotes" description="Requested, sent and accepted quotes appear here." className="m-4" />
          ) : (
            <Table>
              <THead><tr><Th>Quote</Th><Th>Account</Th><Th>Status</Th><Th className="text-right">Total</Th></tr></THead>
              <TBody>
                {o.openQuotes.map((q) => (
                  <Tr key={q.id}>
                    <Td><Link href={`/admin/wholesale/quotes/${q.id}`} className="font-mono font-medium hover:underline">{q.number}</Link><p className="text-xs text-muted-foreground">{formatDate(q.createdAt)}</p></Td>
                    <Td>{q.account.companyName}</Td>
                    <Td><Badge tone={QUOTE_STATUS_TONE[q.status]}>{QUOTE_STATUS_LABEL[q.status]}</Badge></Td>
                    <Td className="text-right tabular-nums">{formatMoney(q.totalMinor, q.currency)}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
        <Card>
          <CardHeader><CardTitle>Overdue accounts</CardTitle></CardHeader>
          {o.overdueAccounts.length === 0 ? (
            <EmptyState title="Nothing is overdue" className="m-4" />
          ) : (
            <Table>
              <THead><tr><Th>Account</Th><Th className="text-right">Overdue</Th><Th className="text-right">Balance</Th></tr></THead>
              <TBody>
                {o.overdueAccounts.map((a) => (
                  <Tr key={a.id}>
                    <Td><Link href={`/admin/wholesale/accounts/${a.id}`} className="font-medium hover:underline">{a.companyName}</Link></Td>
                    <Td className="text-right tabular-nums text-danger">{formatBig(a.overdueMinor)}</Td>
                    <Td className="text-right tabular-nums">{formatBig(a.balanceMinor)}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}

export default function WholesalePage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Wholesale />
    </Suspense>
  );
}
