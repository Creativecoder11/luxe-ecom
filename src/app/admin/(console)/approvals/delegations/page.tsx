import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { businessToday } from "@/lib/calendar-day";
import { formatDate } from "@/lib/format";
import { listDelegates, listDelegations } from "@/modules/approvals/approvals.service";
import { MAX_DELEGATION_DAYS } from "@/modules/approvals/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { createDelegationAction, revokeDelegationAction } from "../actions";

export const metadata: Metadata = { title: "Delegations" };

async function Delegations() {
  const actor = await requireModule("approvals");
  const decide = can(actor, "approvals.decide");
  if (!decide && !can(actor, "approvals.manage")) return <AccessDenied permission="approvals.decide" />;
  const [delegations, delegates] = await Promise.all([listDelegations(actor), decide ? listDelegates(actor) : []]);
  const today = businessToday();
  return (
    <>
      <AdminPageHeader title="Delegations" description="Let a colleague decide in your place for some days. You can still decide too. Nobody can use it to decide their own request." />
      {decide ? (
        <Card className="mb-6 max-w-3xl">
          <CardHeader><CardTitle>Delegate my approvals</CardTitle><CardDescription>Up to {MAX_DELEGATION_DAYS} days. A delegate cannot pass it on.</CardDescription></CardHeader>
          <div className="px-5 pb-5">
            {delegates.length ? (
              <RecordForm
                action={createDelegationAction}
                idPrefix="delegate"
                columns={3}
                submitLabel="Create delegation"
                pendingLabel="Creating…"
                fields={[
                  { kind: "select", name: "toUserId", label: "Colleague", required: true, options: [{ value: "", label: "Choose…" }, ...delegates.map((d) => ({ value: d.userId, label: d.label }))] },
                  { kind: "date", name: "startsOn", label: "First day", required: true, min: today, defaultValue: today },
                  { kind: "date", name: "endsOn", label: "Last day", required: true, min: today },
                ]}
              />
            ) : <p className="text-sm text-muted-foreground">No other active staff member may decide approvals.</p>}
          </div>
        </Card>
      ) : null}
      <Card>
        {delegations.length === 0 ? (
          <EmptyState title="No delegations" className="border-0" />
        ) : (
          <Table>
            <THead><tr><Th>From</Th><Th>To</Th><Th>Days</Th><Th>Status</Th><Th>Change</Th></tr></THead>
            <TBody>
              {delegations.map((d) => (
                <Tr key={d.id}>
                  <Td>{d.from}</Td>
                  <Td>{d.to}</Td>
                  <Td className="whitespace-nowrap">{formatDate(d.startsOn)} – {formatDate(d.endsOn)}</Td>
                  <Td><Badge tone={d.state.tone}>{d.state.label}</Badge></Td>
                  <Td>{d.canRevoke ? <RecordForm action={revokeDelegationAction} idPrefix={`revoke-${d.id}`} submitLabel="Revoke" pendingLabel="Revoking…" variant="outline" confirm="The delegate can no longer decide in this person's place." fields={[{ kind: "hidden", name: "delegationId", value: d.id }]} /> : null}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      <Link href="/admin/approvals" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Approvals</Link>
    </>
  );
}

export default function DelegationsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Delegations />
    </Suspense>
  );
}
