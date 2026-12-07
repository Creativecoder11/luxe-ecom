import Link from "next/link";
import { Badge } from "@/components/ui/display";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { can, type StaffActor } from "@/modules/identity/actor";
import { PAYMENT_STATUS_LABEL } from "@/modules/orders/labels";
import { listOrderGatewayAttempts } from "@/modules/payments/gateway-admin.service";
import { listApiBookingAttempts } from "@/modules/shipments/api-booking.service";

const PAYMENT_TONE: Record<string, "neutral" | "success" | "danger" | "info" | "warning"> = { PAID: "success", REFUNDED: "neutral", FAILED: "danger", VOID: "neutral" };
const FLAG_LABEL = { REFUND_NEEDED: "Refund needed", MISMATCH: "Mismatch", RISK: "Risk" } as const;
const STEP_LABEL: Record<string, string> = { INITIATE: "Start", CALLBACK: "Notification", VERIFY: "Verification", REFUND: "Refund", RECONCILE: "Recorded by staff" };
const STEP_STATUS: Record<string, string> = { PENDING: "pending", SUCCEEDED: "succeeded", FAILED: "failed" };

/** Online payment attempts of the order. One block per attempt, so nothing scrolls sideways on a phone. */
export async function OnlinePaymentAttempts({ actor, orderId, currency }: { actor: StaffActor; orderId: string; currency: string }) {
  if (!can(actor, "payments.view")) return null;
  const attempts = await listOrderGatewayAttempts(actor, orderId);
  if (attempts.length === 0) return null;
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="font-medium">Online payment attempts</p>
      <ul className="space-y-2">
        {attempts.map((a) => (
          <li key={a.id} className="space-y-1 rounded-lg bg-surface-muted p-3">
            <p className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{a.gateway}</span><span className="tabular-nums">{formatMoney(a.amountMinor, currency)}</span></p>
            <p className="flex flex-wrap gap-2">
              <Badge tone={PAYMENT_TONE[a.status] ?? "info"}>{PAYMENT_STATUS_LABEL[a.status]}</Badge>
              {a.flag ? <Badge tone={a.flag === "MISMATCH" ? "danger" : "warning"}>{FLAG_LABEL[a.flag]}</Badge> : null}
            </p>
            {a.flagNote ? <p className="break-words text-muted-foreground">{a.flagNote}</p> : null}
            {a.reference ? <p className="text-muted-foreground">Ref: <span className="font-mono break-all">{a.reference}</span></p> : null}
            <p className="text-xs text-muted-foreground">
              Started {formatDateTime(a.startedAt)}
              {a.lastStep ? ` · ${STEP_LABEL[a.lastStep.kind] ?? a.lastStep.kind} ${STEP_STATUS[a.lastStep.status] ?? a.lastStep.status} ${formatDateTime(a.lastStep.at)}` : ""}
            </p>
          </li>
        ))}
      </ul>
      {can(actor, "payments.reconcile") ? <Link href="/admin/payments/gateway" className="text-sm underline">Open online payments</Link> : null}
    </div>
  );
}

/** Courier API bookings that did not become a shipment: still open, or closed with the reason. */
export async function ApiBookingAttempts({ actor, orderId }: { actor: StaffActor; orderId: string }) {
  if (!can(actor, "couriers.view")) return null;
  const attempts = await listApiBookingAttempts(actor, orderId);
  if (attempts.length === 0) return null;
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="font-medium">API booking attempts</p>
      <ul className="space-y-2">
        {attempts.map((a) => (
          <li key={a.id} className="space-y-1 rounded-lg bg-surface-muted p-3">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{a.courier}</span>
              <Badge tone={a.state === "CLOSED" ? "neutral" : a.trackingCode ? "warning" : "danger"}>{a.state === "CLOSED" ? "Not booked" : a.trackingCode ? "Booked, not recorded" : "Result unknown"}</Badge>
            </p>
            {a.trackingCode ? <p className="text-muted-foreground">Tracking: <span className="font-mono break-all">{a.trackingCode}</span></p> : null}
            {a.note ? <p className="break-words text-muted-foreground">{a.note}</p> : null}
            <p className="text-xs text-muted-foreground">{formatDateTime(a.startedAt)} · <Link href={`/admin/couriers/${a.id}`} className="underline">Open</Link></p>
          </li>
        ))}
      </ul>
    </div>
  );
}
