import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Card, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { DISPOSITION_LABEL, listCalls } from "@/modules/support/call.service";
import { logCallAction } from "../actions";
import { callFields } from "../form-fields";

export const metadata: Metadata = { title: "Call log" };

async function Calls({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "support.view")) return <AccessDenied permission="support.view" />;
  const mine = sp.mine === "1";
  const calls = await listCalls(actor, { mine, disposition: typeof sp.disposition === "string" ? sp.disposition : undefined });
  return (
    <>
      <AdminPageHeader title="Call log" description="Every logged call, newest first. Calls are recorded by hand: no dialer is connected. Entries cannot be edited or deleted." />
      <div className="mb-4 flex gap-1 text-sm">
        <Link href="/admin/support/calls" aria-current={!mine ? "page" : undefined} className={`rounded-md px-3 py-1.5 ${!mine ? "bg-primary text-primary-foreground" : "hover:bg-surface-muted"}`}>All calls</Link>
        <Link href="/admin/support/calls?mine=1" aria-current={mine ? "page" : undefined} className={`rounded-md px-3 py-1.5 ${mine ? "bg-primary text-primary-foreground" : "hover:bg-surface-muted"}`}>My calls</Link>
      </div>
      {can(actor, "support.manage") ? (
        <Card className="mb-4 p-4">
          <ActionForm action={logCallAction} collapsedLabel="Log a call by phone number" submitLabel="Log call" columns={2} fields={callFields({ askPhone: true, defaultDirection: "INBOUND" })} />
          <p className="mt-2 text-xs text-muted-foreground">The call is added to the customer who owns that number, if there is one.</p>
        </Card>
      ) : null}
      <Card>
        {calls.length === 0 ? <EmptyState title="No calls logged yet" className="m-4" /> : (
          <Table>
            <THead><tr><Th>When</Th><Th>Number</Th><Th>Customer</Th><Th>Direction</Th><Th>Outcome</Th><Th>About</Th><Th>Agent</Th><Th>Notes</Th></tr></THead>
            <TBody>
              {calls.map((c) => (
                <Tr key={c.id}>
                  <Td className="whitespace-nowrap text-muted-foreground">{formatDateTime(c.createdAt)}</Td>
                  <Td className="font-mono text-xs">{c.phoneDisplay}</Td>
                  <Td>{c.customer ? <Link href={`/admin/crm/customers/${c.customer.id}`} className="hover:underline">{c.customer.name}</Link> : "—"}</Td>
                  <Td>{c.direction === "INBOUND" ? "In" : "Out"}</Td>
                  <Td>{DISPOSITION_LABEL[c.disposition]}{c.callbackAt ? <p className="text-xs text-muted-foreground">Call back {formatDateTime(c.callbackAt)}</p> : null}</Td>
                  <Td>
                    {c.order ? <Link href={`/admin/orders/${c.order.id}`} className="hover:underline">{c.order.number}</Link> : null}
                    {c.ticket ? <Link href={`/admin/support/${c.ticket.id}`} className="hover:underline">{c.ticket.number}</Link> : null}
                    {c.lead ? <span>{c.lead.number}</span> : null}
                  </Td>
                  <Td>{c.agentName}</Td>
                  <Td className="max-w-64 text-muted-foreground">{c.summary}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}

export default function CallsPage({ searchParams }: PageProps<"/admin/support/calls">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Calls searchParams={searchParams} />
    </Suspense>
  );
}
