import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils/cn";
import { listAssignableStaff } from "@/modules/crm/customer-360";
import { canMoveTicket, isTicketOpen, slaState } from "@/modules/crm/rules";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { getStoreIdentity } from "@/modules/settings/identity.service";
import { DISPOSITION_LABEL } from "@/modules/support/call.service";
import { fillReplyTemplate } from "@/modules/support/reply-template.rules";
import { listReplyTemplates } from "@/modules/support/reply-template.service";
import { getTicket, listEscalationTargets, TICKET_CATEGORY_LABEL, TICKET_CHANNEL_LABEL, TICKET_PRIORITY_LABEL, TICKET_STATUS_LABEL } from "@/modules/support/ticket.service";
import { createTaskAction } from "../../crm/actions";
import { escalateTicketAction, logCallAction, updateTicketAction } from "../actions";
import { callFields, SLA_BADGE, taskFields } from "../form-fields";
import { ReplyForm } from "../reply-form";

export const metadata: Metadata = { title: "Ticket" };

async function TicketDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireStaff();
  if (!can(actor, "support.view")) return <AccessDenied permission="support.view" />;
  const t = await getTicket(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const manage = can(actor, "support.manage");
  const staff = manage || can(actor, "customers.manage") ? await listAssignableStaff(actor) : [];
  const open = isTicketOpen(t.status);
  const [templates, store, targets] = manage ? await Promise.all([listReplyTemplates(actor, { activeOnly: true }), getStoreIdentity(actor.businessId), open ? listEscalationTargets(actor) : []]) : [[], null, []];
  const sla = SLA_BADGE[slaState(t)];
  const statuses = (Object.keys(TICKET_STATUS_LABEL) as (keyof typeof TICKET_STATUS_LABEL)[]).filter((s) => s === t.status || canMoveTicket(t.status, s));
  return (
    <>
      <AdminPageHeader
        title={`${t.number} · ${t.subject}`}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={t.status === "OPEN" ? "warning" : t.status === "CLOSED" ? "neutral" : "info"}>{TICKET_STATUS_LABEL[t.status]}</Badge>{TICKET_CATEGORY_LABEL[t.category]} · {TICKET_CHANNEL_LABEL[t.channel]} · {TICKET_PRIORITY_LABEL[t.priority]} · <Badge tone={sla.tone}>{sla.label}</Badge></span>}
      />
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Conversation</CardTitle></CardHeader>
            <ol className="space-y-3 px-5 pb-5 text-sm">
              {t.messages.map((m) => (
                <li key={m.id} className={cn("rounded-lg p-3", m.internal ? "border border-dashed border-warning bg-warning-soft/40" : m.authorType === "CUSTOMER" ? "bg-surface-muted" : "bg-info-soft/50")}>
                  <p className="text-xs text-muted-foreground">{m.authorName} · {m.authorType === "CUSTOMER" ? "customer" : m.internal ? "internal note (staff only)" : "staff reply"} · {formatDateTime(m.createdAt)}</p>
                  <p className="mt-1 whitespace-pre-line">{m.body}</p>
                </li>
              ))}
            </ol>
          </Card>
          {manage && t.status !== "CLOSED" ? (
            <Card>
              <CardHeader><CardTitle>Reply</CardTitle></CardHeader>
              <div className="px-5 pb-5">
                <ReplyForm
                  ticketId={t.id}
                  hint={t.requesterUserId ? "Replies appear in the customer's account under Support. Nothing is emailed yet." : "This customer has no account: tell them by phone; the reply is kept here."}
                  templates={templates.map((x) => ({ id: x.id, title: x.title, text: fillReplyTemplate(x.body, { customerName: t.customer?.name ?? t.requester?.name ?? "", ticketNumber: t.number, orderNumber: t.order?.number ?? "", storeName: store?.storeName ?? "" }) }))}
                />
              </div>
            </Card>
          ) : null}
        </div>
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Customer</CardTitle></CardHeader>
            <div className="space-y-1 px-5 pb-5 text-sm">
              {t.customer ? <Link href={`/admin/crm/customers/${t.customer.id}`} className="font-medium hover:underline">{t.customer.name}</Link> : <p className="font-medium">{t.requester?.name ?? "Unknown"}</p>}
              {t.phoneDisplay ? <p className="font-mono">{t.phoneDisplay}</p> : null}
              {t.emailDisplay ? <p>{t.emailDisplay}</p> : null}
              {!t.customer ? <p className="text-xs text-muted-foreground">No customer record yet (this account has not ordered).</p> : null}
              {t.order ? <p className="pt-2">Order {can(actor, "orders.view") ? <Link href={`/admin/orders/${t.order.id}`} className="underline">{t.order.number}</Link> : t.order.number} · {ORDER_STATUS_LABEL[t.order.status]}</p> : null}
            </div>
          </Card>
          <Card>
            <CardHeader><CardTitle>Handling</CardTitle></CardHeader>
            <div className="space-y-2 px-5 pb-5 text-sm">
              <p className="text-muted-foreground">Opened {formatDateTime(t.createdAt)} · first reply due {formatDateTime(t.slaDueAt)}{t.firstResponseAt ? ` · answered ${formatDateTime(t.firstResponseAt)}` : ""}</p>
              {manage ? (
                <ActionForm
                  action={updateTicketAction}
                  submitLabel="Save"
                  fields={[
                    { kind: "hidden", name: "ticketId", value: t.id },
                    { kind: "select", name: "status", label: "Status", options: statuses.map((s) => ({ value: s, label: TICKET_STATUS_LABEL[s] })), defaultValue: t.status },
                    { kind: "select", name: "priority", label: "Priority", options: Object.entries(TICKET_PRIORITY_LABEL).map(([value, label]) => ({ value, label })), defaultValue: t.priority },
                    { kind: "select", name: "assigneeId", label: "Assignee", options: [{ value: "", label: "Unassigned" }, ...staff.map((s) => ({ value: s.id, label: s.name }))], defaultValue: t.assignee?.id ?? "" },
                  ]}
                />
              ) : <p>Assignee: {t.assignee?.name ?? "Unassigned"}</p>}
              {manage && open && targets.some((x) => x.id !== t.assignee?.id) ? (
                <RecordForm
                  className="border-t border-border pt-3"
                  action={escalateTicketAction}
                  idPrefix="escalate"
                  collapsedLabel="Escalate"
                  submitLabel="Escalate ticket"
                  pendingLabel="Escalating…"
                  fields={[
                    { kind: "hidden", name: "ticketId", value: t.id },
                    { kind: "select", name: "assigneeId", label: "Hand over to", required: true, hint: "Raises the priority and gives them a follow-up.", options: [{ value: "", label: "Choose…" }, ...targets.filter((x) => x.id !== t.assignee?.id).map((x) => ({ value: x.id, label: x.label }))] },
                    { kind: "textarea", name: "reason", label: "Why", required: true, rows: 3, maxLength: 500 },
                  ]}
                />
              ) : null}
            </div>
          </Card>
          <Card>
            <CardHeader><CardTitle>Calls and follow-ups</CardTitle></CardHeader>
            <div className="space-y-3 px-5 pb-5 text-sm">
              {t.calls.map((k) => <p key={k.id}>{DISPOSITION_LABEL[k.disposition]} · <span className="text-muted-foreground">{k.agentName} · {formatDateTime(k.createdAt)}</span>{k.summary ? <span className="block text-muted-foreground">{k.summary}</span> : null}</p>)}
              {t.tasks.map((k) => <p key={k.id}>{can(actor, "customers.view") ? <Link href="/admin/crm/tasks?scope=all" className="underline">Follow-up</Link> : "Follow-up"}: {k.title} ·<span className="text-muted-foreground">{k.assignee.name} · {formatDateTime(k.dueAt)} · {k.status.toLowerCase().replace("_", " ")}</span></p>)}
              {manage && (t.customer || t.phoneDisplay) ? <ActionForm action={logCallAction} collapsedLabel="Log a call" submitLabel="Log call" fields={callFields({ ticketId: t.id, customerId: t.customer?.id, askPhone: !t.customer })} /> : null}
              {can(actor, "customers.manage") ? <ActionForm action={createTaskAction} collapsedLabel="Assign a follow-up" submitLabel="Assign" fields={taskFields({ ticketId: t.id }, staff, actor.userId)} /> : null}
            </div>
          </Card>
          <Link href="/admin/support" className="text-sm text-muted-foreground hover:underline">← All tickets</Link>
        </div>
      </div>
    </>
  );
}

export default function TicketPage({ params }: PageProps<"/admin/support/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <TicketDetail params={params} />
    </Suspense>
  );
}
