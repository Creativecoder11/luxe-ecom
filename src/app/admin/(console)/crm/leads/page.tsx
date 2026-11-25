import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { formatDate } from "@/lib/format";
import { listAssignableStaff } from "@/modules/crm/customer-360";
import { nextLeadStages } from "@/modules/crm/rules";
import { LEAD_SOURCE_LABEL, LEAD_STAGE_LABEL, listLeads } from "@/modules/crm/work.service";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { logCallAction } from "../../support/actions";
import { callFields, taskFields } from "../../support/form-fields";
import { assignLeadAction, createLeadAction, createTaskAction, moveLeadAction } from "../actions";

export const metadata: Metadata = { title: "Leads" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
const STAGE_TONE = { NEW: "warning", CONTACTED: "info", QUALIFIED: "info", WON: "success", LOST: "danger" } as const;

async function Leads({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "customers.view")) return <AccessDenied permission="customers.view" />;
  const filters = { stage: first(sp.stage), mine: sp.mine === "1", q: first(sp.q) };
  const [r, staff] = await Promise.all([listLeads(actor, filters), listAssignableStaff(actor)]);
  const manage = can(actor, "customers.manage");
  const tab = (label: string, href: string, active: boolean) => <Link href={href} aria-current={active ? "page" : undefined} className={`rounded-md px-3 py-1.5 text-sm ${active ? "bg-primary text-primary-foreground" : "hover:bg-surface-muted"}`}>{label}</Link>;
  return (
    <>
      <AdminPageHeader title="Leads" description="People who asked about something but have not ordered. A phone that already belongs to a customer is linked to that customer." />
      <div className="mb-4 flex flex-wrap items-center gap-1">
        {tab("Open", "/admin/crm/leads", !filters.stage && !filters.mine)}
        {tab("Mine", "/admin/crm/leads?mine=1", !!filters.mine)}
        {(Object.keys(LEAD_STAGE_LABEL) as (keyof typeof LEAD_STAGE_LABEL)[]).map((s) => tab(`${LEAD_STAGE_LABEL[s]} (${r.counts[s] ?? 0})`, `/admin/crm/leads?stage=${s}`, filters.stage === s))}
      </div>
      {manage ? (
        <Card className="mb-4 p-4">
          <ActionForm
            action={createLeadAction}
            collapsedLabel="Add a lead"
            submitLabel="Add lead"
            columns={2}
            fields={[
              { kind: "text", name: "name", label: "Name", required: true },
              { kind: "tel", name: "phone", label: "Mobile", placeholder: "01712345678" },
              { kind: "email", name: "email", label: "Email" },
              { kind: "select", name: "source", label: "Source", options: Object.entries(LEAD_SOURCE_LABEL).map(([value, label]) => ({ value, label })), defaultValue: "FACEBOOK" },
              { kind: "text", name: "interest", label: "Interested in", placeholder: "e.g. Bulk order of 50 mugs", required: true, wide: true },
              { kind: "select", name: "assigneeId", label: "Assign to", options: [{ value: "", label: "Unassigned" }, ...staff.map((s) => ({ value: s.id, label: s.name }))], defaultValue: actor.userId },
            ]}
          />
        </Card>
      ) : null}
      {r.rows.length === 0 ? (
        <Card><EmptyState title="No leads here" className="m-4" /></Card>
      ) : (
        <div className="space-y-3">
          {r.rows.map((l) => (
            <Card key={l.id} className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 text-sm">
                  <p className="font-semibold">{l.name} <span className="font-mono text-xs text-muted-foreground">{l.number}</span></p>
                  <p>{l.interest}</p>
                  <p className="text-muted-foreground">
                    {LEAD_SOURCE_LABEL[l.source]} · {formatDate(l.createdAt)}{l.phoneDisplay ? <> · <span className="font-mono">{l.phoneDisplay}</span></> : null}{l.emailDisplay ? ` · ${l.emailDisplay}` : ""} · {l.assignee?.name ?? "Unassigned"} · {l._count.calls} call(s)
                  </p>
                  {l.customer ? <p>Customer: <Link href={`/admin/crm/customers/${l.customer.id}`} className="underline">{l.customer.name}</Link></p> : null}
                  {l.lostReason ? <p className="text-danger">Lost: {l.lostReason}</p> : null}
                </div>
                <Badge tone={STAGE_TONE[l.stage]}>{LEAD_STAGE_LABEL[l.stage]}</Badge>
              </div>
              {manage && nextLeadStages(l.stage).length ? (
                <div className="mt-3 grid gap-3 border-t border-border pt-3 lg:grid-cols-4">
                  <ActionForm
                    action={moveLeadAction}
                    submitLabel="Move"
                    fields={[
                      { kind: "hidden", name: "leadId", value: l.id },
                      { kind: "select", name: "stage", label: "Next stage", options: nextLeadStages(l.stage).map((s) => ({ value: s, label: LEAD_STAGE_LABEL[s] })), defaultValue: nextLeadStages(l.stage)[0] },
                      { kind: "text", name: "lostReason", label: "Reason (if lost)" },
                    ]}
                  />
                  <ActionForm action={assignLeadAction} submitLabel="Assign" fields={[{ kind: "hidden", name: "leadId", value: l.id }, { kind: "select", name: "assigneeId", label: "Assignee", options: [{ value: "", label: "Unassigned" }, ...staff.map((s) => ({ value: s.id, label: s.name }))], defaultValue: l.assigneeId ?? "" }]} />
                  {can(actor, "support.manage") && l.phoneE164 ? <ActionForm action={logCallAction} collapsedLabel="Log a call" submitLabel="Log call" fields={callFields({ leadId: l.id })} /> : null}
                  <ActionForm action={createTaskAction} collapsedLabel="Assign a follow-up" submitLabel="Assign" fields={taskFields({ leadId: l.id }, staff, actor.userId)} />
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}

export default function LeadsPage({ searchParams }: PageProps<"/admin/crm/leads">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Leads searchParams={searchParams} />
    </Suspense>
  );
}
