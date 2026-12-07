import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Alert, Badge, Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { getRequest } from "@/modules/approvals/approvals.service";
import { requestRecord } from "@/modules/approvals/records.service";
import { APPROVAL_STATUS } from "@/modules/approvals/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { applyRequestAction, cancelRequestAction, decideRequestAction } from "../actions";

export const metadata: Metadata = { title: "Approval request" };

async function RequestDetail({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireModule("approvals");
  const { id } = await params;
  if (!can(actor, "approvals.view") && !can(actor, "approvals.request") && !can(actor, "approvals.decide")) return <AccessDenied permission="approvals.view" />;
  const request = await getRequest(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const status = APPROVAL_STATUS[request.status];
  const record = requestRecord(actor, request);
  const recordNote = !record
    ? null
    : request.status === "PENDING"
      ? `The last decision will ${record.effectLabel}, with the permissions of whoever decides last.`
      : request.appliedAt
        ? `Carried out ${formatDateTime(request.appliedAt)}.`
        : record.notApplied
          ? "The decision was not carried out yet."
          : "Nothing was changed on the record.";
  return (
    <>
      <AdminPageHeader title={`${request.number}: ${request.title}`} description={<span className="flex flex-wrap items-center gap-2"><Badge tone={status.tone}>{status.label}</Badge> {request.chainName} · requested by {request.requestedBy} on {formatDateTime(request.createdAt)}</span>} />
      <div className="grid gap-6 xl:grid-cols-[1fr_24rem]">
        <div className="space-y-6">
          <Card className="p-5">
            <p className="text-sm whitespace-pre-line">{request.detail ?? "No detail was given."}</p>
            {record ? (
              <p className="mt-3 text-sm text-muted-foreground"><Link href={record.href} className="underline">{record.label}</Link>. {recordNote}</p>
            ) : request.entityType ? (
              <p className="mt-3 text-sm text-muted-foreground">Refers to {request.entityType.toLowerCase()} {request.entityId}. The decision does not change that record.</p>
            ) : null}
          </Card>
          <Card>
            <CardHeader><CardTitle>History</CardTitle></CardHeader>
            <ol className="space-y-4 px-5 pb-5 text-sm">
              {request.decisions.length === 0 ? <li className="text-muted-foreground">No decisions yet.</li> : null}
              {request.decisions.map((d) => (
                <li key={d.id}>
                  <p className="flex flex-wrap items-center gap-2"><span className="text-muted-foreground">Step {d.position}</span> <Badge tone={d.approved ? "success" : "danger"}>{d.approved ? "Approved" : "Rejected"}</Badge> {d.decidedBy}{d.onBehalfOf ? ` on behalf of ${d.onBehalfOf}` : ""}</p>
                  <p className="text-xs text-muted-foreground">{formatDateTime(d.createdAt)}</p>
                  {d.note ? <p className="mt-1">{d.note}</p> : null}
                </li>
              ))}
              {request.status === "CANCELLED" && request.closedAt ? <li>Cancelled by {request.requestedBy} <span className="text-xs text-muted-foreground">{formatDateTime(request.closedAt)}</span></li> : null}
            </ol>
          </Card>
        </div>
        <div className="space-y-6">
          {record?.notApplied ? (
            <Alert tone="warning" title="Not carried out yet">
              <p>{request.applyError ?? "The decision was not carried out on the record yet."}</p>
              {record.canApply ? (
                <RecordForm
                  action={applyRequestAction}
                  idPrefix="apply"
                  className="mt-3"
                  submitLabel="Apply decision"
                  pendingLabel="Applying…"
                  confirm={`This will ${record.effectLabel}.`}
                  fields={[{ kind: "hidden", name: "requestId", value: request.id }]}
                />
              ) : null}
            </Alert>
          ) : null}
          {request.decide ? (
            <Card>
              <CardHeader>
                <CardTitle>Decide step {request.decide.position}</CardTitle>
                {request.decide.onBehalfOf ? <CardDescription>You decide on behalf of {request.decide.onBehalfOf}.</CardDescription> : null}
              </CardHeader>
              <div className="px-5 pb-5">
                <RecordForm
                  action={decideRequestAction}
                  idPrefix="decide"
                  submitLabel="Save decision"
                  confirm="Decisions cannot be changed. A rejection ends the request."
                  fields={[
                    { kind: "hidden", name: "requestId", value: request.id },
                    { kind: "hidden", name: "position", value: String(request.decide.position) },
                    { kind: "select", name: "decision", label: "Decision", required: true, options: [{ value: "", label: "Choose…" }, { value: "APPROVE", label: "Approve" }, { value: "REJECT", label: "Reject" }] },
                    { kind: "textarea", name: "note", label: "Note", hint: "Required when you reject.", maxLength: 1000 },
                  ]}
                />
              </div>
            </Card>
          ) : null}
          {request.remaining.length ? (
            <Card>
              <CardHeader><CardTitle>Steps left</CardTitle></CardHeader>
              <ol className="space-y-2 px-5 pb-5 text-sm">
                {request.remaining.map((s) => (
                  <li key={s.position} className="flex flex-wrap items-center gap-2"><span className="text-muted-foreground">Step {s.position}</span> {s.approver} {s.position === request.currentPosition ? <Badge tone="warning">Waiting</Badge> : null}</li>
                ))}
              </ol>
              {request.isRequester ? <p className="px-5 pb-5 text-xs text-muted-foreground">You cannot decide your own request, also not through a delegate.</p> : null}
            </Card>
          ) : null}
          {request.canCancel ? <RecordForm action={cancelRequestAction} idPrefix="cancel" submitLabel="Cancel request" pendingLabel="Cancelling…" variant="outline" confirm="This withdraws the request. It cannot be reopened." fields={[{ kind: "hidden", name: "requestId", value: request.id }]} /> : null}
          <Link href="/admin/approvals" className="block text-sm text-muted-foreground hover:underline">← Approvals</Link>
        </div>
      </div>
    </>
  );
}

export default function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <RequestDetail params={params} />
    </Suspense>
  );
}
