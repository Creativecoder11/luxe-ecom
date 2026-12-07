import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Input } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { slaState } from "@/modules/crm/rules";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { listTickets, TICKET_CATEGORY_LABEL, TICKET_PRIORITY_LABEL, TICKET_STATUS_LABEL } from "@/modules/support/ticket.service";
import { Pager } from "../pager";
import { SLA_BADGE } from "./form-fields";

export const metadata: Metadata = { title: "Support" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Support({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "support.view")) return <AccessDenied permission="support.view" />;
  const filters = { status: first(sp.status), mine: sp.mine === "1", q: first(sp.q), page: Number(first(sp.page) ?? 1) || 1 };
  const r = await listTickets(actor, filters);
  const now = new Date();
  const open = (r.counts.OPEN ?? 0) + (r.counts.PENDING_CUSTOMER ?? 0);
  const tab = (label: string, q: string, active: boolean) => <Link href={`/admin/support${q}`} aria-current={active ? "page" : undefined} className={`rounded-md px-3 py-1.5 text-sm ${active ? "bg-primary text-primary-foreground" : "hover:bg-surface-muted"}`}>{label}</Link>;
  return (
    <>
      <AdminPageHeader
        title="Support"
        description={`${open} open ticket(s). Sorted by the first-response deadline. Open a new ticket from the customer's page.`}
        actions={<><Link href="/admin/support/templates" className={buttonVariants({ variant: "outline", size: "sm" })}>Reply templates</Link><Link href="/admin/support/calls" className={buttonVariants({ variant: "outline", size: "sm" })}>Call log</Link></>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-1">
        {tab(`Open (${open})`, "", !filters.status && !filters.mine)}
        {tab("Assigned to me", "?mine=1", filters.mine)}
        {tab(`Resolved (${r.counts.RESOLVED ?? 0})`, "?status=RESOLVED", filters.status === "RESOLVED")}
        {tab(`Closed (${r.counts.CLOSED ?? 0})`, "?status=CLOSED", filters.status === "CLOSED")}
        {tab("All", "?status=all", filters.status === "all")}
        <form className="flex items-center gap-2 sm:ml-auto" role="search" aria-label="Search tickets">
          {filters.status ? <input type="hidden" name="status" value={filters.status} /> : null}
          {filters.mine ? <input type="hidden" name="mine" value="1" /> : null}
          <label htmlFor="tk-q" className="sr-only">Search tickets</label>
          <Input id="tk-q" name="q" defaultValue={filters.q ?? ""} placeholder="Ticket, subject or customer" className="h-9 w-56" />
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3 text-sm">Search</button>
        </form>
      </div>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title={filters.q ? "No tickets match" : "No tickets here"} description="Customers raise tickets from their account; staff open them from a customer's page." className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Ticket</Th><Th>Customer</Th><Th>Type</Th><Th>Priority</Th><Th>Status</Th><Th>First reply</Th><Th>Assignee</Th><Th>Updated</Th></tr></THead>
            <TBody>
              {r.rows.map((t) => {
                const sla = SLA_BADGE[slaState(t, now)];
                return (
                  <Tr key={t.id}>
                    <Td><Link href={`/admin/support/${t.id}`} className="font-medium hover:underline">{t.number}</Link><p className="max-w-64 truncate text-xs text-muted-foreground">{t.subject}</p></Td>
                    <Td>{t.customer ? (can(actor, "customers.view") ? <Link href={`/admin/crm/customers/${t.customer.id}`} className="hover:underline">{t.customer.name}</Link> : t.customer.name) : (t.requester?.name ?? "—")}</Td>
                    <Td>{TICKET_CATEGORY_LABEL[t.category]}{t.order ? <p className="text-xs text-muted-foreground">{can(actor, "orders.view") ? <Link href={`/admin/orders/${t.order.id}`} className="underline">{t.order.number}</Link> : t.order.number}</p> : null}</Td>
                    <Td>{TICKET_PRIORITY_LABEL[t.priority]}</Td>
                    <Td>{TICKET_STATUS_LABEL[t.status]}</Td>
                    <Td><Badge tone={sla.tone}>{sla.label}</Badge></Td>
                    <Td>{t.assignee?.name ?? <span className="text-muted-foreground">Unassigned</span>}</Td>
                    <Td className="text-muted-foreground">{formatDateTime(t.updatedAt)}</Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ status: filters.status, mine: filters.mine ? "1" : undefined, q: filters.q }} basePath="/admin/support" />
      </Card>
    </>
  );
}

export default function SupportPage({ searchParams }: PageProps<"/admin/support">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Support searchParams={searchParams} />
    </Suspense>
  );
}
