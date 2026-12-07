import { randomUUID } from "node:crypto";
import Link from "next/link";
import { Badge, Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { getOrderAttribution } from "@/modules/attribution/attribution.service";
import { minorToInput } from "@/modules/catalog/admin-queries";
import { getOrderWork } from "@/modules/crm/order-work";
import { TASK_STATUS_LABEL } from "@/modules/crm/work.service";
import { can, type StaffActor } from "@/modules/identity/actor";
import { getOrderAssignment, listAssignees } from "@/modules/orders/assignment.service";
import { PAYMENT_METHOD_LABEL } from "@/modules/orders/labels";
import { riskFlagLabel } from "@/modules/orders/risk-rules";
import { listOrderRiskFlags } from "@/modules/orders/risk.service";
import { REFUND_STATUS_LABEL, REFUND_STATUS_TONE } from "@/modules/payments/refund.rules";
import { getOrderRefunds } from "@/modules/payments/refund.service";
import { TICKET_STATUS_LABEL } from "@/modules/support/ticket.service";
import { RefundActions, RequestRefundForm } from "../../payments/refunds/refund-forms";
import { AssignOrderForm, CheckRiskForm, FlagOrderForm, ResolveRiskFlagForm } from "../side-forms";

const FLAG_TONE = { OPEN: "warning", CONFIRMED: "danger", CLEARED: "neutral" } as const;
const FLAG_STATUS = { OPEN: "Open", CONFIRMED: "Confirmed", CLEARED: "Cleared" } as const;

/** These cards read tables of the Gate 7–10 migration and are hidden until it is applied. */
export async function AssignmentCard({ actor, orderId }: { actor: StaffActor; orderId: string }) {
  const manage = can(actor, "orders.assign");
  const [{ available, assignment }, staff] = await Promise.all([getOrderAssignment(actor, orderId), manage ? listAssignees(actor) : []]);
  if (!available) return null;
  return (
    <Card>
      <CardHeader><CardTitle>Assignment</CardTitle></CardHeader>
      <div className="space-y-2 px-5 pb-5 text-sm">
        <p>{assignment ? <><span className="font-medium">{assignment.assigneeName}</span> <span className="text-muted-foreground">since {formatDateTime(assignment.assignedAt)}</span></> : <span className="text-muted-foreground">Not assigned.</span>}</p>
        {manage ? <AssignOrderForm orderId={orderId} assigneeId={assignment?.assigneeId ?? ""} staff={staff} /> : null}
      </div>
    </Card>
  );
}

export async function RiskCard({ actor, orderId }: { actor: StaffActor; orderId: string }) {
  const { available, flags } = await listOrderRiskFlags(actor, orderId);
  if (!available) return null;
  const update = can(actor, "orders.update");
  const resolve = can(actor, "orders.assign");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Risk</CardTitle>
        <CardDescription>A flag asks someone to look. It never blocks or cancels the order.</CardDescription>
      </CardHeader>
      <div className="space-y-3 px-5 pb-5 text-sm">
        {flags.length === 0 ? <p className="text-muted-foreground">No flags.</p> : (
          <ul className="space-y-3">
            {flags.map((f) => (
              <li key={f.id} className="rounded-lg bg-surface-muted p-3">
                <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{riskFlagLabel(f.kind)}</span><Badge tone={FLAG_TONE[f.status]}>{FLAG_STATUS[f.status]}</Badge></p>
                {f.note ? <p className="mt-1 whitespace-pre-line text-muted-foreground">{f.note}</p> : null}
                <p className="mt-1 text-xs text-muted-foreground">{formatDateTime(f.resolvedAt ?? f.createdAt)}</p>
                {f.status === "OPEN" && resolve ? <ResolveRiskFlagForm orderId={orderId} flagId={f.id} /> : null}
              </li>
            ))}
          </ul>
        )}
        {update ? (
          <div className="flex flex-wrap items-start gap-2">
            <CheckRiskForm orderId={orderId} />
            {flags.some((f) => f.kind === "MANUAL" && f.status === "OPEN") ? null : <FlagOrderForm orderId={orderId} />}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

export async function RefundCard({ actor, orderId, currency }: { actor: StaffActor; orderId: string; currency: string }) {
  if (!can(actor, "payments.view")) return null;
  const r = await getOrderRefunds(actor, orderId);
  const manage = can(actor, "payments.refund");
  if (!r.available || (r.refunds.length === 0 && !(manage && r.payments.length))) return null;
  return (
    <Card>
      <CardHeader><CardTitle><Link href="/admin/payments/refunds" className="hover:underline">Refunds</Link></CardTitle></CardHeader>
      <div className="space-y-3 px-5 pb-5 text-sm">
        {r.refunds.length ? (
          <ul className="space-y-3">
            {r.refunds.map((f) => (
              <li key={f.id} className="space-y-1 rounded-lg bg-surface-muted p-3">
                <p className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{f.number}</span><Badge tone={REFUND_STATUS_TONE[f.status]}>{REFUND_STATUS_LABEL[f.status]}</Badge></p>
                <p className="tabular-nums">{formatMoney(f.amountMinor, f.currency)} · {PAYMENT_METHOD_LABEL[f.method]}</p>
                <p className="text-muted-foreground">{f.reason}</p>
                {f.providerRef ? <p className="text-muted-foreground">Ref: <span className="font-mono">{f.providerRef}</span></p> : null}
                {f.failure ? <p className="text-danger">{f.failure}</p> : null}
                <p className="text-xs text-muted-foreground">{formatDateTime(f.completedAt ?? f.createdAt)}</p>
                {f.status === "PENDING" && f.method === "GATEWAY" ? <p className="text-xs text-muted-foreground">Waiting for the payment gateway to confirm.</p> : null}
                {f.status === "PENDING" && manage ? <RefundActions refundId={f.id} number={f.number} amount={formatMoney(f.amountMinor, f.currency)} method={f.method} /> : null}
              </li>
            ))}
          </ul>
        ) : null}
        {manage && r.payments.length ? (
          <RequestRefundForm
            orderId={orderId}
            idempotencyKey={randomUUID()}
            payments={r.payments.map((p) => ({ id: p.id, label: `${PAYMENT_METHOD_LABEL[p.method]} · ${formatMoney(p.refundableMinor, currency)} refundable`, refundable: minorToInput(p.refundableMinor), gateway: p.method === "GATEWAY" }))}
            returns={r.returns.map((x) => ({ id: x.id, label: `${x.number} · ${formatMoney(x.refundMinor ?? 0, currency)}` }))}
          />
        ) : null}
      </div>
    </Card>
  );
}

/** Support tickets and follow-ups about the order. Hidden from staff who may open neither. */
export async function WorkCard({ actor, orderId }: { actor: StaffActor; orderId: string }) {
  const { tickets, tasks } = await getOrderWork(actor, orderId);
  if (!tickets && !tasks) return null;
  return (
    <Card>
      <CardHeader><CardTitle>Tickets and follow-ups</CardTitle></CardHeader>
      <ul className="space-y-2 px-5 pb-5 text-sm">
        {!tickets?.length && !tasks?.length ? <li className="text-muted-foreground">None for this order.</li> : null}
        {tickets?.map((t) => <li key={t.id}><Link href={`/admin/support/${t.id}`} className="font-medium hover:underline">{t.number}</Link> {t.subject} <span className="text-muted-foreground">· {TICKET_STATUS_LABEL[t.status]}</span></li>)}
        {tasks?.map((t) => <li key={t.id}>{t.title} <span className="text-muted-foreground">· {t.assignee.name} · {formatDateTime(t.dueAt)} · {TASK_STATUS_LABEL[t.status]}</span></li>)}
        {tasks?.length ? <li><Link href="/admin/crm/tasks" className="underline">All follow-ups</Link></li> : null}
      </ul>
    </Card>
  );
}

export async function AttributionCard({ orderId }: { orderId: string }) {
  const a = await getOrderAttribution(orderId);
  const rows = a ? [["Source", a.utmSource], ["Medium", a.utmMedium], ["Campaign", a.utmCampaign], ["Referrer", a.referrer]].filter((r): r is [string, string] => !!r[1]) : [];
  if (rows.length === 0) return null;
  return (
    <Card>
      <CardHeader><CardTitle>Where it came from</CardTitle></CardHeader>
      <dl className="space-y-1 px-5 pb-5 text-sm">
        {rows.map(([label, value]) => <div key={label} className="flex justify-between gap-3"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 truncate">{value}</dd></div>)}
      </dl>
    </Card>
  );
}
