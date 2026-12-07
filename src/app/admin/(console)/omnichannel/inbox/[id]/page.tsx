import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils/cn";
import { getConversation } from "@/modules/channels/inbox.service";
import { CHANNEL_LABEL, templateKey } from "@/modules/channels/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { assignConversationAction, createLeadFromConversationAction, linkCustomerAction, linkLeadAction, sendTemplateAction } from "../actions";
import { CloseConversationForm, ReplyForm } from "../inbox-forms";

export const metadata: Metadata = { title: "Conversation" };

async function Conversation({ params }: Pick<PageProps<"/admin/omnichannel/inbox/[id]">, "params">) {
  const { id } = await params;
  const actor = await requireModule("inbox");
  if (!can(actor, "channels.manage")) return <AccessDenied permission="channels.manage" />;
  const c = await getConversation(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const manage = can(actor, "customers.manage");
  const hidden = { kind: "hidden" as const, name: "conversationId", value: c.id };
  return (
    <>
      <AdminPageHeader
        title={c.name}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={c.closed ? "neutral" : "info"}>{c.closed ? "Closed" : "Open"}</Badge> {CHANNEL_LABEL[c.provider] ?? c.provider}{c.contact ? ` · ${c.contact}` : ""}</span>}
        actions={<Link href="/admin/omnichannel/inbox" className="text-sm text-muted-foreground hover:underline">All conversations</Link>}
      />
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Messages</CardTitle></CardHeader>
            <div className="space-y-3 px-5 pb-5">
              {c.truncated ? <p className="text-xs text-muted-foreground">Only the latest messages are shown.</p> : null}
              <ol className="space-y-3">
                {c.messages.map((m) => (
                  <li key={m.id} className={cn("max-w-[85%] rounded-lg p-3 text-sm", m.direction === "OUTBOUND" ? "ml-auto bg-info-soft" : "bg-surface-muted")}>
                    <p className="break-words whitespace-pre-line">{m.body}</p>
                    <p className="mt-1 text-xs text-muted-foreground">{m.direction === "OUTBOUND" ? (m.author ?? "Staff") : "Customer"} · {formatDateTime(m.sentAt)}</p>
                  </li>
                ))}
              </ol>
            </div>
          </Card>
          <Card>
            <div className="p-5">
              {!c.reply.connected ? (
                <Alert tone="warning" title="Replies are off">This channel is not connected, so nothing can be sent from here.</Alert>
              ) : !c.reply.open ? (
                <Alert tone="info" title="Reply window closed">Meta allows replies for 24 hours after the customer&apos;s last message{c.reply.endsAt ? ` (until ${formatDateTime(c.reply.endsAt)})` : ""}. Call the customer instead.</Alert>
              ) : (
                <>
                  <ReplyForm conversationId={c.id} max={c.reply.max} />
                  {c.reply.endsAt ? <p className="mt-2 text-xs text-muted-foreground">You can reply until {formatDateTime(c.reply.endsAt)}.</p> : null}
                </>
              )}
              {c.reply.templates.length ? (
                <RecordForm
                  className="mt-4 border-t border-border pt-4"
                  action={sendTemplateAction}
                  idPrefix="wa-template"
                  collapsedLabel="Send an approved template"
                  submitLabel="Send template"
                  pendingLabel="Sending…"
                  confirm="Send this template to the customer on WhatsApp?"
                  fields={[
                    hidden,
                    { kind: "select", name: "template", label: "Template", required: true, options: [{ value: "", label: "Choose…" }, ...c.reply.templates.map((t) => ({ value: templateKey(t), label: `${t.name} (${t.language}), ${t.params} value(s)` }))] },
                    { kind: "textarea", name: "values", label: "Values", rows: 3, maxLength: 2000, hint: "One value per line, in the order of the template." },
                  ]}
                />
              ) : null}
            </div>
          </Card>
        </div>
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Handling</CardTitle></CardHeader>
            <div className="space-y-4 px-5 pb-5">
              <ActionForm action={assignConversationAction} submitLabel="Save assignment" variant="outline" fields={[hidden, { kind: "select", name: "assigneeId", label: "Assigned to", options: [{ value: "", label: "Unassigned" }, ...c.staff.map((s) => ({ value: s.id, label: s.name }))], defaultValue: c.assigneeId ?? "" }]} />
              <CloseConversationForm conversationId={c.id} closed={c.closed} />
            </div>
          </Card>
          <Card>
            <CardHeader><CardTitle>Customer and lead</CardTitle></CardHeader>
            <div className="space-y-4 px-5 pb-5 text-sm">
              <p>Customer: {c.customer ? <Link href={`/admin/crm/customers/${c.customer.id}`} className="underline">{c.customer.name}</Link> : <span className="text-muted-foreground">not linked</span>}</p>
              <p>Lead: {c.lead ? <span>{can(actor, "customers.view") ? <Link href={`/admin/crm/leads?stage=all&q=${c.lead.number}`} className="underline">{c.lead.number}</Link> : c.lead.number} · {c.lead.name}</span> : <span className="text-muted-foreground">none</span>}</p>
              {manage ? (
                <>
                  <ActionForm action={linkCustomerAction} collapsedLabel="Link a customer" submitLabel="Save customer link" fields={[hidden, { kind: "tel", name: "phone", label: "Customer's mobile", hint: "Leave empty to remove the link.", defaultValue: c.phone ?? "" }]} />
                  <ActionForm action={linkLeadAction} collapsedLabel="Link a lead" submitLabel="Save lead link" fields={[hidden, { kind: "text", name: "number", label: "Lead number", placeholder: "LEAD-000001", hint: "Leave empty to remove the link.", defaultValue: c.lead?.number ?? "" }]} />
                  {c.lead ? null : (
                    <ActionForm
                      action={createLeadFromConversationAction}
                      collapsedLabel="Create a lead"
                      submitLabel="Create lead"
                      fields={[
                        hidden,
                        { kind: "text", name: "name", label: "Name", defaultValue: c.customer?.name ?? "", required: true },
                        { kind: "tel", name: "phone", label: "Mobile", defaultValue: c.phone ?? "", hint: "A phone number or an email is needed." },
                        { kind: "email", name: "email", label: "Email" },
                        { kind: "text", name: "interest", label: "Interested in", required: true },
                      ]}
                    />
                  )}
                </>
              ) : null}
              {can(actor, "orders.create") ? (
                <div className="space-y-1">
                  <Link href="/admin/orders/new" className={buttonVariants({ variant: "outline", size: "sm" })}>Enter a manual order</Link>
                  <p className="text-xs text-muted-foreground">Opens the manual order form. Orders are never created from messages automatically.</p>
                </div>
              ) : null}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

export default function ConversationPage({ params }: PageProps<"/admin/omnichannel/inbox/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Conversation params={params} />
    </Suspense>
  );
}
