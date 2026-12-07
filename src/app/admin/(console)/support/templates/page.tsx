import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm, type RecordField } from "@/components/admin/record-form";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { formatDateTime } from "@/lib/format";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { REPLY_PLACEHOLDERS } from "@/modules/support/reply-template.rules";
import { listReplyTemplates } from "@/modules/support/reply-template.service";
import { slaHours, TICKET_PRIORITY_LABEL } from "@/modules/support/ticket.service";
import { saveReplyTemplateAction } from "../actions";

export const metadata: Metadata = { title: "Reply templates" };

const hint = `Placeholders: ${REPLY_PLACEHOLDERS.map((p) => `{{${p}}}`).join(" ")}`;

function fields(t?: { id: string; title: string; body: string; active: boolean }): RecordField[] {
  return [
    ...(t ? [{ kind: "hidden" as const, name: "templateId", value: t.id }] : []),
    { kind: "text", name: "title", label: "Name", required: true, maxLength: 80, defaultValue: t?.title },
    { kind: "textarea", name: "body", label: "Reply", required: true, rows: 5, maxLength: 2000, hint, defaultValue: t?.body },
    { kind: "checkbox", name: "active", label: "Offer it in replies", defaultChecked: t?.active ?? true },
  ];
}

async function Templates() {
  const actor = await requireStaff();
  if (!can(actor, "support.view")) return <AccessDenied permission="support.view" />;
  const templates = await listReplyTemplates(actor);
  const manage = can(actor, "support.manage");
  const sla = await slaHours(actor.businessId);
  const slaSource = { policy: "Set by the owner in Settings → Policies", environment: "Set with SUPPORT_SLA_HOURS", default: "Default hours (D-044); the owner can set them in Settings → Policies" }[sla.source];
  return (
    <>
      <AdminPageHeader title="Reply templates" description="Texts agents insert into a ticket reply and can change before sending. Nothing is sent from here." actions={<Link href="/admin/support" className={buttonVariants({ variant: "outline" })}>All tickets</Link>} />
      {sla.problem ? <Alert tone="warning" className="mb-4">{sla.problem}</Alert> : null}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle>First reply targets</CardTitle>
          <CardDescription>Hours until the first staff reply is due. {slaSource}; new tickets and priority changes use them.</CardDescription>
        </CardHeader>
        <dl className="grid grid-cols-2 gap-4 px-5 pb-5 text-sm sm:grid-cols-4">
          {(["URGENT", "HIGH", "NORMAL", "LOW"] as const).map((p) => <div key={p}><dt className="text-muted-foreground">{TICKET_PRIORITY_LABEL[p]}</dt><dd className="font-medium tabular-nums">{sla.hours[p]} h</dd></div>)}
        </dl>
      </Card>
      {manage ? (
        <Card className="mb-6 max-w-2xl">
          <CardHeader><CardTitle>New template</CardTitle></CardHeader>
          <div className="px-5 pb-5"><RecordForm action={saveReplyTemplateAction} idPrefix="tpl-new" collapsedLabel="Add a template" submitLabel="Add template" fields={fields()} /></div>
        </Card>
      ) : null}
      {templates.length === 0 ? (
        <EmptyState title="No reply templates yet" description={manage ? "Add the answers your team writes most often." : "Someone who handles tickets can add them."} />
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {templates.map((t) => (
            <Card key={t.id} className="p-5">
              <p className="flex flex-wrap items-center gap-2 font-medium">{t.title}{t.active ? null : <Badge tone="warning">Turned off</Badge>}</p>
              <p className="mt-2 text-sm whitespace-pre-line text-muted-foreground">{t.body}</p>
              <p className="mt-2 text-xs text-muted-foreground">Version {t.version} · {formatDateTime(t.updatedAt)}</p>
              {manage ? <RecordForm className="mt-3" action={saveReplyTemplateAction} idPrefix={`tpl-${t.id}`} collapsedLabel="Edit" submitLabel="Save template" fields={fields(t)} /> : null}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}

export default function ReplyTemplatesPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Templates />
    </Suspense>
  );
}
