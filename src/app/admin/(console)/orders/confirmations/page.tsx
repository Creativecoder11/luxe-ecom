import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { MAX_UNREACHED_ATTEMPTS, RETRY_AFTER_MINUTES } from "@/modules/crm/rules";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { SOURCE_LABEL } from "@/modules/orders/labels";
import { getConfirmationQueue } from "@/modules/support/call.service";
import { logCallAction } from "../../support/actions";
import { callFields } from "../../support/form-fields";

export const metadata: Metadata = { title: "Confirmation calls" };

const STATE = {
  needs_decision: { label: `Unreached ${MAX_UNREACHED_ATTEMPTS}× · decide`, tone: "danger" },
  due: { label: "Call now", tone: "warning" },
  callback: { label: "Callback scheduled", tone: "info" },
  waiting: { label: "Retry later", tone: "neutral" },
} as const;

async function Queue() {
  const actor = await requireStaff();
  if (!can(actor, "support.view")) return <AccessDenied permission="support.view" />;
  if (!can(actor, "orders.view")) return <AccessDenied permission="orders.view" />;
  const queue = await getConfirmationQueue(actor);
  const canCall = can(actor, "support.manage");
  const due = queue.filter((q) => q.state === "due" || q.state === "needs_decision").length;
  return (
    <>
      <AdminPageHeader
        title="Confirmation calls"
        description={`${queue.length} order(s) awaiting confirmation, ${due} to call now. Logging “Confirmed the order” confirms it${can(actor, "orders.update") ? "" : " (you need order update permission for that)"}; unanswered calls come back after ${RETRY_AFTER_MINUTES} minutes. Cancelling is always your decision on the order page.`}
      />
      {queue.length === 0 ? (
        <Card><EmptyState title="No orders waiting for confirmation" description="New website, Facebook and phone orders appear here until they are confirmed or cancelled." className="m-4" /></Card>
      ) : (
        <ul className="space-y-3">
          {queue.map((q) => {
            const s = STATE[q.state];
            return (
              <li key={q.id}>
                <Card className="grid gap-4 p-4 lg:grid-cols-[1fr_26rem]">
                  <div className="space-y-1 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/admin/orders/${q.id}`} className="font-semibold hover:underline">{q.number}</Link>
                      <Badge tone={s.tone}>{s.label}</Badge>
                      <span className="text-muted-foreground">{SOURCE_LABEL[q.source]} · {formatDateTime(q.placedAt)} · {formatMoney(q.totalMinor, q.currency)}</span>
                    </div>
                    <p>{q.contactName} · <span className="font-mono">{q.phoneDisplay}</span> · <Link href={`/admin/crm/customers/${q.customerId}`} className="underline">customer history</Link></p>
                    {q.customerNote ? <p className="text-muted-foreground">Note: {q.customerNote}</p> : null}
                    <p className="text-muted-foreground">{q.attempts ? `${q.attempts} call(s): last ${q.lastSummary}` : "Not called yet."}{q.state === "waiting" || q.state === "callback" ? ` · next ${formatDateTime(q.nextCallAt)}` : ""}</p>
                  </div>
                  {canCall ? <ActionForm action={logCallAction} submitLabel="Log call" columns={2} fields={callFields({ orderId: q.id, confirmation: true })} /> : null}
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

export default function ConfirmationsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Queue />
    </Suspense>
  );
}
