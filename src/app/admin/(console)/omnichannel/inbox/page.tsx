import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { inboxConnection, listConversations } from "@/modules/channels/inbox.service";
import { CHANNEL_LABEL } from "@/modules/channels/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { PROVIDER_STATUS_LABEL, PROVIDER_STATUS_TONE } from "@/modules/shipments/labels";
import { Pager } from "../../pager";
import { MetaConnectionForms } from "./inbox-forms";

export const metadata: Metadata = { title: "Channel inbox" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
const VIEWS = [["", "Open"], ["mine", "Mine"], ["unassigned", "Unassigned"], ["closed", "Closed"]] as const;

async function Inbox({ searchParams }: Pick<PageProps<"/admin/omnichannel/inbox">, "searchParams">) {
  const actor = await requireModule("inbox");
  if (!can(actor, "channels.manage")) return <AccessDenied permission="channels.manage" />;
  const sp = await searchParams;
  const view = first(sp.view) ?? "";
  const [connection, r] = await Promise.all([inboxConnection(actor), listConversations(actor, { view, page: Number(first(sp.page) ?? 1) || 1 })]);
  return (
    <>
      <AdminPageHeader title="Channel inbox" description="Messenger and WhatsApp conversations from a connected Meta app. Orders are never created automatically: staff enter them." />
      <Card className="mb-6">
        <CardHeader><CardTitle>Meta connection</CardTitle></CardHeader>
        <div className="space-y-2 px-5 pb-5 text-sm">
          <Badge tone={PROVIDER_STATUS_TONE[connection.status]}>{PROVIDER_STATUS_LABEL[connection.status]}</Badge>
          {connection.status === "ACTIVE" || connection.status === "SANDBOX" ? null : <p className="text-muted-foreground">{connection.reason}</p>}
          {connection.lastCheckAt ? <p className="text-xs text-muted-foreground">Last check {formatDateTime(connection.lastCheckAt)}{connection.lastCheckError ? ` · failed: ${connection.lastCheckError}` : " · succeeded"}</p> : null}
          {connection.ready ? <MetaConnectionForms status={connection.status} canSwitchOn={!!connection.verifiedAt && !connection.lastCheckError} /> : null}
        </div>
      </Card>
      <nav aria-label="Conversation filter" className="mb-4 flex flex-wrap gap-1">
        {VIEWS.map(([key, label]) => (
          <Link key={key} href={key ? `/admin/omnichannel/inbox?view=${key}` : "/admin/omnichannel/inbox"} aria-current={view === key ? "page" : undefined} className={`rounded-md px-3 py-1.5 text-sm ${view === key ? "bg-primary text-primary-foreground" : "hover:bg-surface-muted"}`}>{label}</Link>
        ))}
      </nav>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title="No conversations here" className="border-0" description="Messages appear when a customer writes to the connected page or number." />
        ) : (
          <Table>
            <THead><tr><Th>From</Th><Th>Channel</Th><Th>Last message</Th><Th>Customer</Th><Th>Assigned to</Th><Th>When</Th></tr></THead>
            <TBody>
              {r.rows.map((c) => (
                <Tr key={c.id}>
                  <Td><Link href={`/admin/omnichannel/inbox/${c.id}`} className="font-medium hover:underline">{c.name}</Link>{c.contact ? <span className="block text-xs text-muted-foreground">{c.contact}</span> : null}</Td>
                  <Td>{CHANNEL_LABEL[c.provider] ?? c.provider}</Td>
                  <Td className="max-w-xs"><span className="line-clamp-2 text-muted-foreground">{c.last ? `${c.last.direction === "OUTBOUND" ? "You: " : ""}${c.last.body}` : "—"}</span></Td>
                  <Td>{c.customer ? <Link href={`/admin/crm/customers/${c.customer.id}`} className="hover:underline">{c.customer.name}</Link> : c.lead ? (can(actor, "customers.view") ? <Link href={`/admin/crm/leads?stage=all&q=${c.lead.number}`} className="hover:underline">{c.lead.number}</Link> : c.lead.number) : <span className="text-muted-foreground">Not linked</span>}</Td>
                  <Td>{c.assignee ?? <span className="text-muted-foreground">Unassigned</span>}</Td>
                  <Td className="text-muted-foreground">{formatDateTime(c.lastMessageAt)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ view }} basePath="/admin/omnichannel/inbox" />
      </Card>
    </>
  );
}

export default function InboxPage({ searchParams }: PageProps<"/admin/omnichannel/inbox">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Inbox searchParams={searchParams} />
    </Suspense>
  );
}
