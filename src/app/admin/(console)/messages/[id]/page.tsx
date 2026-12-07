import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { getDispatch } from "@/modules/messaging/admin.service";
import { DISPATCH_STATUS_LABEL, DISPATCH_STATUS_TONE } from "@/modules/messaging/labels";
import { MESSAGE_EVENTS } from "@/modules/messaging/templates";
import { RetryDispatchButton } from "../message-forms";

export const metadata: Metadata = { title: "Message" };

async function MessageDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireStaff();
  if (!can(actor, "messaging.view")) return <AccessDenied permission="messaging.view" />;
  const d = await getDispatch(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const label = MESSAGE_EVENTS.find((e) => e.key === d.event)?.label ?? d.event;
  const retryable = can(actor, "messaging.manage") && (d.status === "FAILED" || d.status === "UNCONFIGURED");
  return (
    <>
      <AdminPageHeader
        title={`${label} · ${d.channel === "SMS" ? "SMS" : "Email"}`}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={DISPATCH_STATUS_TONE[d.status]}>{DISPATCH_STATUS_LABEL[d.status]}</Badge>{d.recipientMasked ?? "No recipient"}{d.order ? <> · Order <Link href={`/admin/orders/${d.order.id}`} className="underline">{d.order.number}</Link></> : null}</span>}
      />
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Message</CardTitle></CardHeader>
            <div className="space-y-2 px-5 pb-5 text-sm">
              {d.bodyHidden ? <p className="text-muted-foreground">The text contains customer details and needs the customers.pii permission.</p> : null}
              {d.renderedSubject ? <p className="font-medium">{d.renderedSubject}</p> : null}
              {d.renderedBody ? <p className="whitespace-pre-line rounded-lg bg-surface-muted p-3">{d.renderedBody}</p> : null}
              <p className="text-xs text-muted-foreground">Template version {d.templateVersion ?? "default"} · {d.purpose === "TRANSACTIONAL" ? "Transactional" : "Marketing"} · locale {d.locale}</p>
            </div>
          </Card>
          <Card>
            <CardHeader><CardTitle>Delivery history</CardTitle></CardHeader>
            <ol className="space-y-2 px-5 pb-5 text-sm">
              {d.events.map((e) => (
                <li key={e.id}><Badge tone={DISPATCH_STATUS_TONE[e.status]}>{DISPATCH_STATUS_LABEL[e.status]}</Badge> <span className="text-muted-foreground">· {formatDateTime(e.createdAt)}{e.detail ? ` · ${e.detail}` : ""}</span></li>
              ))}
            </ol>
          </Card>
        </div>
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Details</CardTitle></CardHeader>
            <div className="space-y-1 px-5 pb-5 text-sm">
              <p><span className="text-muted-foreground">Provider:</span> {d.provider && d.provider !== "none" ? d.provider : "None configured"}</p>
              <p><span className="text-muted-foreground">Provider message ID:</span> <span className="font-mono">{d.providerMessageId ?? "—"}</span></p>
              <p><span className="text-muted-foreground">Attempts:</span> {d.attempts}</p>
              {d.sentAt ? <p className="text-muted-foreground">Sent {formatDateTime(d.sentAt)}</p> : null}
              {d.lastError ? <p className="text-danger">{d.lastError}</p> : null}
              {retryable ? <div className="pt-2"><RetryDispatchButton dispatchId={d.id} /></div> : null}
            </div>
          </Card>
          <Link href="/admin/messages" className="text-sm text-muted-foreground hover:underline">← All messages</Link>
        </div>
      </div>
    </>
  );
}

export default function MessagePage({ params }: PageProps<"/admin/messages/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <MessageDetail params={params} />
    </Suspense>
  );
}
