import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { DISPOSITION_LABEL, listCalls } from "@/modules/support/call.service";
import { logCallAction } from "../actions";
import { Pager } from "../../pager";
import { callFields } from "../form-fields";

export const metadata: Metadata = { title: "Call log" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Calls({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "support.view")) return <AccessDenied permission="support.view" />;
  const crm = can(actor, "customers.view");
  const mine = sp.mine === "1";
  const filters = { disposition: first(sp.disposition), q: first(sp.q) };
  const result = await listCalls(actor, { mine, ...filters, page: Number(first(sp.page) ?? 1) || 1 });
  const calls = result.rows;
  const filtered = Boolean(filters.disposition || filters.q);
  return (
    <>
      <AdminPageHeader
        title="Call log"
        description="Every logged call, newest first. Calls are recorded by hand: no dialer is connected. Entries cannot be edited or deleted."
        actions={<Link href="/admin/support" className={buttonVariants({ variant: "outline", size: "sm" })}>Tickets</Link>}
      />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter calls">
          {mine ? <input type="hidden" name="mine" value="1" /> : null}
          <label htmlFor="call-q" className="sr-only">Search calls</label>
          <Input id="call-q" name="q" defaultValue={filters.q ?? ""} placeholder="Customer, full number, order or ticket" className="h-9 w-72" />
          <label htmlFor="call-disposition" className="sr-only">Outcome</label>
          <Select id="call-disposition" name="disposition" defaultValue={filters.disposition ?? ""} className="h-9 w-52">
            <option value="">All outcomes</option>
            {Object.entries(DISPOSITION_LABEL).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
          {filtered ? <Link href={mine ? "/admin/support/calls?mine=1" : "/admin/support/calls"} className={buttonVariants({ variant: "ghost", size: "sm" })}>Clear</Link> : null}
        </form>
      </Card>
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
        {calls.length === 0 ? <EmptyState title={filtered ? "No calls match" : mine ? "You have not logged any calls" : "No calls logged yet"} description={filtered ? "Try different filters." : "Log calls here, on an order, a ticket or a customer's page."} className="m-4" /> : (
          <Table>
            <THead><tr><Th>When</Th><Th>Number</Th><Th>Customer</Th><Th>Direction</Th><Th>Outcome</Th><Th>About</Th><Th>Agent</Th><Th>Notes</Th></tr></THead>
            <TBody>
              {calls.map((c) => (
                <Tr key={c.id}>
                  <Td className="whitespace-nowrap text-muted-foreground">{formatDateTime(c.createdAt)}</Td>
                  <Td className="font-mono text-xs">{c.phoneDisplay}</Td>
                  <Td>{c.customer ? (crm ? <Link href={`/admin/crm/customers/${c.customer.id}`} className="hover:underline">{c.customer.name}</Link> : c.customer.name) : "—"}</Td>
                  <Td>{c.direction === "INBOUND" ? "In" : "Out"}</Td>
                  <Td>{DISPOSITION_LABEL[c.disposition]}{c.callbackAt ? <p className="text-xs text-muted-foreground">Call back {formatDateTime(c.callbackAt)}</p> : null}</Td>
                  <Td>
                    <span className="flex flex-col">
                      {c.order ? (can(actor, "orders.view") ? <Link href={`/admin/orders/${c.order.id}`} className="hover:underline">{c.order.number}</Link> : <span>{c.order.number}</span>) : null}
                      {c.ticket ? <Link href={`/admin/support/${c.ticket.id}`} className="hover:underline">{c.ticket.number}</Link> : null}
                      {c.lead ? (crm ? <Link href={`/admin/crm/leads?stage=all&q=${c.lead.number}`} className="hover:underline">{c.lead.number}</Link> : <span>{c.lead.number}</span>) : null}
                    </span>
                  </Td>
                  <Td>{c.agentName}</Td>
                  <Td className="max-w-64 text-muted-foreground">{c.summary}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={result.page} pageCount={result.pageCount} params={{ mine: mine ? "1" : undefined, disposition: filters.disposition, q: filters.q }} basePath="/admin/support/calls" />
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
