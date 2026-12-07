import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate, formatDateTime } from "@/lib/format";
import { listPeriods } from "@/modules/accounting/period.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { periodAction } from "../actions";
import { ConfirmForm } from "../confirm-form";
import { NewPeriodForm, ReopenPeriodForm } from "../ledger-forms";
import { AccountsHeader } from "../shared";

export const metadata: Metadata = { title: "Fiscal periods" };

async function Periods() {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const periods = await listPeriods(actor);
  const close = can(actor, "accounting.close");
  return (
    <>
      <AccountsHeader active="periods" title="Fiscal periods" description="Nothing can be posted in a closed period. Dates outside every period stay open." />
      <Card className="mb-6">
        {periods.length === 0 ? (
          <EmptyState title="No fiscal periods yet" className="border-0" description="Create a month or a year so it can be closed when its books are done." />
        ) : (
          <Table>
            <THead><tr><Th>Period</Th><Th>Dates</Th><Th>Status</Th><Th className="text-right">Drafts</Th><Th><span className="sr-only">Actions</span></Th></tr></THead>
            <TBody>
              {periods.map((p) => (
                <Tr key={p.id}>
                  <Td className="font-medium">{p.name}</Td>
                  <Td className="whitespace-nowrap">{formatDate(p.startsOn)} to {formatDate(p.endsOn)}</Td>
                  <Td>
                    <Badge tone={p.status === "OPEN" ? "info" : "neutral"}>{p.status === "OPEN" ? "Open" : "Closed"}</Badge>
                    {p.closedAt ? <p className="mt-1 text-xs text-muted-foreground">{formatDateTime(p.closedAt)}{p.closedByName ? ` by ${p.closedByName}` : ""}</p> : null}
                  </Td>
                  <Td className="text-right tabular-nums">
                    {p.drafts ? <Link href={`/admin/accounts/journal?status=DRAFT&from=${p.startsOn.toISOString().slice(0, 10)}&to=${p.endsOn.toISOString().slice(0, 10)}`} className="underline">{p.drafts}</Link> : 0}
                  </Td>
                  <Td>
                    {close ? (
                      p.status === "OPEN" ? (
                        <ConfirmForm action={periodAction} fields={{ periodId: p.id, op: "close" }} label="Close period" pendingLabel="Closing…" confirm={`Close ${p.name}? Check automatic posting first: documents left unposted in it cannot be posted until it is reopened.`} />
                      ) : (
                        <ReopenPeriodForm periodId={p.id} name={p.name} />
                      )
                    ) : null}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {can(actor, "accounting.manage") ? (
        <Card>
          <CardHeader><CardTitle>New period</CardTitle></CardHeader>
          <div className="px-5 pb-5"><NewPeriodForm /></div>
        </Card>
      ) : null}
    </>
  );
}

export default function PeriodsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Periods />
    </Suspense>
  );
}
