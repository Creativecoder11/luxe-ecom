import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { recordPiiAccess } from "@/modules/audit/pii";
import { CONSENT_CHANNELS, CONSENT_PURPOSES, getCustomer360, listAssignableStaff } from "@/modules/crm/customer-360";
import { taskDueState } from "@/modules/crm/rules";
import { TASK_STATUS_LABEL } from "@/modules/crm/work.service";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { ORDER_STATUS_LABEL, ORDER_STATUS_TONE } from "@/modules/orders/labels";
import { TICKET_CATEGORY_LABEL, TICKET_STATUS_LABEL } from "@/modules/support/ticket.service";
import { createTicketAction, logCallAction } from "../../../support/actions";
import { callFields, taskFields } from "../../../support/form-fields";
import { addCustomerNoteAction, addIdentityAction, createTaskAction, recordConsentAction, removeIdentityAction, setCustomerTagsAction, updateCustomerAction } from "../../actions";

export const metadata: Metadata = { title: "Customer" };

type Tone = "neutral" | "info" | "success" | "warning" | "danger";
const KIND_LABEL = { customer: "Customer", order: "Order", order_status: "Status", return: "Return", note: "Note", call: "Call", ticket: "Ticket", task: "Follow-up", lead: "Lead", consent: "Consent" } as const;
const DUE_TONE = { overdue: "danger", today: "warning", upcoming: "neutral", done: "success" } as const;

async function Customer360({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireStaff();
  if (!can(actor, "customers.view")) return <AccessDenied permission="customers.view" />;
  const c = await getCustomer360(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  after(() => recordPiiAccess(actor, "Customer", c.id));
  const manage = can(actor, "customers.manage");
  const support = can(actor, "support.manage");
  const mayOpen = (href: string) => (href.startsWith("/admin/orders/") ? can(actor, "orders.view") : href.startsWith("/admin/returns/") ? can(actor, "returns.manage") : href.startsWith("/admin/support/") ? can(actor, "support.view") : true);
  const staff = manage ? await listAssignableStaff(actor) : [];
  const consentOf = (ch: string, p: string) => c.consents.find((x) => x.channel === ch && x.purpose === p);
  const openTasks = c.tasks.filter((t) => t.status === "OPEN" || t.status === "IN_PROGRESS");

  return (
    <>
      <AdminPageHeader
        title={c.name}
        description={<span className="flex flex-wrap items-center gap-2"><span className="font-mono">{c.phoneDisplay}</span>{c.tags.map((t) => <Badge key={t.tagId} tone={t.tag.tone as Tone}>{t.tag.name}</Badge>)}{c.userId ? <Badge tone="info">Has account</Badge> : null}</span>}
        actions={
          <>
            <Link href="/admin/crm/customers" className={buttonVariants({ variant: "outline", size: "sm" })}>All customers</Link>
            {can(actor, "orders.create") ? <Link href="/admin/orders/new" className={buttonVariants({ variant: "outline", size: "sm" })}>New order</Link> : null}
          </>
        }
      />
      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ["Orders", String(c.stats.orders)],
          ["Spent", formatMoney(c.stats.spentMinor)],
          ["Delivery success", c.stats.deliveryRate === null ? "—" : `${c.stats.deliveryRate}%`],
          ["Customer since", c.stats.firstOrderAt ? formatDate(c.stats.firstOrderAt) : formatDate(c.createdAt)],
          ...(c.stats.storeCreditIssuedMinor ? [["Store credit issued (use is not tracked)", formatMoney(c.stats.storeCreditIssuedMinor)]] : []),
        ].map(([label, value]) => (
          <Card key={label} className="p-4"><p className="text-sm text-muted-foreground">{label}</p><p className="mt-1 text-xl font-bold tabular-nums">{value}</p></Card>
        ))}
      </div>

      <div className="grid gap-6 xl:grid-cols-[1fr_24rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Timeline</CardTitle></CardHeader>
            {c.timeline.length === 0 ? <p className="px-5 pb-5 text-sm text-muted-foreground">Nothing yet.</p> : (
              <ol className="space-y-3 px-5 pb-5 text-sm">
                {c.timeline.map((e, i) => (
                  <li key={i} className="grid grid-cols-[6.5rem_1fr] gap-3 border-l-2 border-border pl-3">
                    <span className="text-xs text-muted-foreground">{formatDateTime(e.at)}<br /><span className="font-medium">{KIND_LABEL[e.kind]}</span></span>
                    <span>
                      {e.href && mayOpen(e.href) ? <Link href={e.href} className="font-medium hover:underline">{e.title}</Link> : <span className="font-medium">{e.title}</span>}
                      {e.detail ? <span className="block whitespace-pre-line text-muted-foreground">{e.detail}</span> : null}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </Card>

          <Card>
            <CardHeader><CardTitle>Orders</CardTitle></CardHeader>
            {c.orders.length === 0 ? <p className="px-5 pb-5 text-sm text-muted-foreground">No orders yet.</p> : (
              <ul className="divide-y divide-border px-5 pb-3 text-sm">
                {c.orders.map((o) => (
                  <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    {can(actor, "orders.view") ? <Link href={`/admin/orders/${o.id}`} className="font-medium hover:underline">{o.number}</Link> : <span className="font-medium">{o.number}</span>}
                    <span className="text-muted-foreground">{formatDate(o.placedAt)}</span>
                    <span className="tabular-nums">{formatMoney(o.totalMinor, o.currency)}</span>
                    <Badge tone={ORDER_STATUS_TONE[o.status] ?? "neutral"}>{ORDER_STATUS_LABEL[o.status]}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {manage ? (
            <Card>
              <CardHeader><CardTitle>Add a note</CardTitle></CardHeader>
              <div className="px-5 pb-5">
                <ActionForm action={addCustomerNoteAction} submitLabel="Add note" fields={[{ kind: "hidden", name: "customerId", value: c.id }, { kind: "textarea", name: "body", label: "Note (staff only)", rows: 2 }]} />
              </div>
            </Card>
          ) : null}
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Follow-ups</CardTitle></CardHeader>
            <div className="space-y-3 px-5 pb-5 text-sm">
              {openTasks.length ? (
                <ul className="space-y-2">
                  {openTasks.map((t) => {
                    const due = taskDueState(t.status, t.dueAt);
                    return <li key={t.id}><p className="font-medium">{t.title}</p><p className="text-muted-foreground">{t.assignee.name} · <Badge tone={DUE_TONE[due]}>{due === "overdue" ? "Overdue" : formatDateTime(t.dueAt)}</Badge> · {TASK_STATUS_LABEL[t.status]}</p></li>;
                  })}
                </ul>
              ) : <p className="text-muted-foreground">No open follow-ups.</p>}
              {manage ? <ActionForm action={createTaskAction} collapsedLabel="Assign a follow-up" submitLabel="Assign follow-up" fields={taskFields({ customerId: c.id }, staff, actor.userId)} /> : null}
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle>Calls and tickets</CardTitle></CardHeader>
            <div className="space-y-3 px-5 pb-5 text-sm">
              {c.tickets.length ? (
                <ul className="space-y-1">
                  {c.tickets.map((t) => <li key={t.id}>{can(actor, "support.view") ? <Link href={`/admin/support/${t.id}`} className="font-medium hover:underline">{t.number}</Link> : <span className="font-medium">{t.number}</span>} {t.subject} · <span className="text-muted-foreground">{TICKET_STATUS_LABEL[t.status]}</span></li>)}
                </ul>
              ) : <p className="text-muted-foreground">No tickets.</p>}
              {support ? (
                <>
                  <ActionForm action={logCallAction} collapsedLabel="Log a call" submitLabel="Log call" fields={callFields({ customerId: c.id })} />
                  <ActionForm
                    action={createTicketAction}
                    collapsedLabel="Open a ticket"
                    submitLabel="Open ticket"
                    fields={[
                      { kind: "hidden", name: "customerId", value: c.id },
                      { kind: "text", name: "subject", label: "Subject", required: true },
                      { kind: "select", name: "category", label: "Type", options: Object.entries(TICKET_CATEGORY_LABEL).map(([value, label]) => ({ value, label })), defaultValue: "ORDER" },
                      { kind: "select", name: "priority", label: "Priority", options: [{ value: "NORMAL", label: "Normal (24 h)" }, { value: "HIGH", label: "High (8 h)" }, { value: "URGENT", label: "Urgent (4 h)" }, { value: "LOW", label: "Low (72 h)" }], defaultValue: "NORMAL" },
                      { kind: "select", name: "channel", label: "Came in by", options: [{ value: "PHONE", label: "Phone" }, { value: "FACEBOOK", label: "Facebook" }, { value: "EMAIL", label: "Email" }, { value: "IN_PERSON", label: "In person" }], defaultValue: "PHONE" },
                      { kind: "select", name: "orderId", label: "About order", options: [{ value: "", label: "No specific order" }, ...c.orders.map((o) => ({ value: o.id, label: o.number }))], defaultValue: "" },
                      { kind: "textarea", name: "body", label: "What is the issue?", required: true },
                    ]}
                  />
                </>
              ) : null}
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle>Contact</CardTitle></CardHeader>
            <div className="space-y-3 px-5 pb-5 text-sm">
              <p><span className="text-muted-foreground">Mobile:</span> <span className="font-mono">{c.phoneDisplay}</span></p>
              {c.emailDisplay ? <p><span className="text-muted-foreground">Email:</span> {c.emailDisplay}</p> : null}
              {c.identities.map((i) => (
                <div key={i.id} className="flex items-center justify-between gap-2">
                  <p><span className="text-muted-foreground">{i.type === "FACEBOOK" ? "Facebook" : i.type === "PHONE" ? "Other mobile" : "Other email"}:</span> <span className="font-mono">{i.valueDisplay}</span>{i.verified ? " ✓" : ""}</p>
                  {manage && c.pii ? <ActionForm action={removeIdentityAction} submitLabel="Remove" variant="outline" fields={[{ kind: "hidden", name: "customerId", value: c.id }, { kind: "hidden", name: "identityId", value: i.id }]} /> : null}
                </div>
              ))}
              {c.addresses.map((a) => <p key={a.id} className="text-muted-foreground">{a.label ?? "Address"}: {a.addressLine}, {a.upazila}</p>)}
              {manage && c.pii ? (
                <ActionForm
                  action={addIdentityAction}
                  collapsedLabel="Add phone, email or Facebook"
                  submitLabel="Add contact"
                  fields={[
                    { kind: "hidden", name: "customerId", value: c.id },
                    { kind: "select", name: "type", label: "Type", options: [{ value: "PHONE", label: "Another mobile" }, { value: "EMAIL", label: "Email" }, { value: "FACEBOOK", label: "Facebook profile" }], defaultValue: "FACEBOOK" },
                    { kind: "text", name: "value", label: "Value", hint: "A contact already on another customer is refused.", required: true },
                    { kind: "checkbox", name: "verified", label: "Verified with the customer" },
                  ]}
                />
              ) : null}
              {manage ? (
                <ActionForm
                  action={updateCustomerAction}
                  collapsedLabel="Edit details"
                  submitLabel="Save details"
                  fields={[
                    { kind: "hidden", name: "customerId", value: c.id },
                    { kind: "text", name: "name", label: "Name", defaultValue: c.name, required: true },
                    // Without customers.pii the email is not sent to the browser at all.
                    ...(c.pii ? [{ kind: "email" as const, name: "email", label: "Email", defaultValue: c.email ?? "" }] : []),
                    { kind: "select", name: "type", label: "Type", options: [{ value: "RETAIL", label: "Retail" }, { value: "WHOLESALE", label: "Wholesale" }], defaultValue: c.type },
                  ]}
                />
              ) : null}
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle>Tags</CardTitle></CardHeader>
            <div className="space-y-3 px-5 pb-5 text-sm">
              <p className="flex flex-wrap gap-1">{c.tags.length ? c.tags.map((t) => <Badge key={t.tagId} tone={t.tag.tone as Tone}>{t.tag.name}</Badge>) : <span className="text-muted-foreground">No tags.</span>}</p>
              {manage ? <ActionForm action={setCustomerTagsAction} collapsedLabel="Edit tags" submitLabel="Save tags" fields={[{ kind: "hidden", name: "customerId", value: c.id }, { kind: "text", name: "tags", label: "Tags", hint: "Comma separated, e.g. VIP, Wholesale lead", defaultValue: c.tags.map((t) => t.tag.name).join(", ") }]} /> : null}
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle>Consent</CardTitle></CardHeader>
            <div className="space-y-3 px-5 pb-5 text-sm">
              <table className="w-full text-left">
                <thead><tr className="text-xs text-muted-foreground"><th className="font-medium">Channel</th>{CONSENT_PURPOSES.map((p) => <th key={p} className="font-medium">{p === "MARKETING" ? "Marketing" : "Order updates"}</th>)}</tr></thead>
                <tbody>
                  {CONSENT_CHANNELS.map((ch) => (
                    <tr key={ch}>
                      <td className="py-1">{ch === "SMS" ? "SMS" : ch === "EMAIL" ? "Email" : "Phone calls"}</td>
                      {CONSENT_PURPOSES.map((p) => {
                        const x = consentOf(ch, p);
                        return <td key={p}>{x ? (x.granted ? "Allowed" : "Withdrawn") : p === "MARKETING" ? "Not given" : "Default"}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-muted-foreground">Marketing needs an explicit opt-in. Nothing is sent until messaging providers are connected (Gate 6).</p>
              {manage ? (
                <ActionForm
                  action={recordConsentAction}
                  collapsedLabel="Record a consent change"
                  submitLabel="Record consent"
                  fields={[
                    { kind: "hidden", name: "customerId", value: c.id },
                    { kind: "select", name: "consent", label: "Channel and purpose", options: CONSENT_CHANNELS.flatMap((ch) => CONSENT_PURPOSES.map((p) => ({ value: `${ch}:${p}`, label: `${ch} · ${p === "MARKETING" ? "marketing" : "order updates"}` }))), defaultValue: "SMS:MARKETING" },
                    { kind: "select", name: "granted", label: "Customer said", options: [{ value: "yes", label: "Yes, allowed" }, { value: "no", label: "No, withdraw" }], defaultValue: "yes" },
                    { kind: "text", name: "source", label: "How they told you", placeholder: "e.g. Phone call today", required: true },
                  ]}
                />
              ) : null}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

export default function CustomerPage({ params }: PageProps<"/admin/crm/customers/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Customer360 params={params} />
    </Suspense>
  );
}
