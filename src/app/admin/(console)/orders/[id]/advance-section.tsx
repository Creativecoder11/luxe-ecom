import { randomUUID } from "node:crypto";
import Link from "next/link";
import { RecordForm } from "@/components/admin/record-form";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import type { getAdminOrder } from "@/modules/orders/admin-orders";
import { can, type StaffActor } from "@/modules/identity/actor";
import { ADVANCE_METHOD_LABEL, ADVANCE_METHODS, advanceBlockedReason, advancesPaidMinor, isAdvance, maxAdvanceMinor } from "@/modules/payments/advance.rules";
import { advanceConfig } from "@/modules/payments/advance.service";
import { recordAdvanceAction, voidAdvanceAction } from "../side-actions";

type Order = Awaited<ReturnType<typeof getAdminOrder>>;

/** Advances of a Cash on Delivery order and what is left to collect. Hidden when there are none and none can be taken. */
export function AdvanceSection({ actor, order }: { actor: StaffActor; order: Order }) {
  if (!can(actor, "payments.view")) return null;
  const config = advanceConfig();
  const facts = { ...order, hasLiveShipment: order.shipments.length > 0 };
  const advances = order.payments.filter((p) => isAdvance(p, order.paymentMethod));
  const record = can(actor, "payments.record");
  const canTake = can(actor, "payments.advance") && advanceBlockedReason(facts, config) === null;
  if (advances.length === 0 && !canTake) return null;
  const cod = order.payments[0];
  const paid = advancesPaidMinor(order.payments, order.paymentMethod);
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="font-medium">Advance payments</p>
      {advances.length ? (
        <ul className="space-y-2">
          {advances.map((p) => (
            <li key={p.id} className="space-y-1 rounded-lg bg-surface-muted p-3">
              <p className="flex flex-wrap justify-between gap-2"><span>{ADVANCE_METHOD_LABEL[p.method as keyof typeof ADVANCE_METHOD_LABEL]}{p.status === "REFUNDED" ? " · refunded" : ""}</span><span className="tabular-nums">{formatMoney(p.amountMinor, order.currency)}</span></p>
              <p className="text-xs break-words text-muted-foreground">{p.collectedAt ? formatDateTime(p.collectedAt) : ""}{p.reference ? ` · ${p.reference}` : ""}</p>
              {record && p.status === "PAID" && cod?.method === "COD" && cod.status === "COD_UNPAID" && order.shipments.length === 0 ? (
                <RecordForm
                  action={voidAdvanceAction}
                  idPrefix={`void-${p.id}`}
                  collapsedLabel="Recorded by mistake"
                  submitLabel="Take back"
                  variant="danger"
                  confirm="Use this only when no money was received. The amount is collected on delivery again."
                  fields={[{ kind: "hidden", name: "orderId", value: order.id }, { kind: "hidden", name: "paymentId", value: p.id }, { kind: "text", name: "reason", label: "Reason", required: true, maxLength: 200 }]}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {paid > 0 && cod?.method === "COD" && cod.status !== "VOID" ? <p>To collect on delivery: <span className="font-medium tabular-nums">{formatMoney(cod.amountMinor, order.currency)}</span></p> : null}
      {paid > 0 && order.status === "CANCELLED" ? <p className="text-danger">This order was cancelled. Refund the advance{can(actor, "payments.refund") ? <> from the <Link href={`/admin/payments/refunds?q=${encodeURIComponent(order.number)}`} className="underline">refunds</Link> card below</> : null}.</p> : null}
      {canTake ? (
        <RecordForm
          action={recordAdvanceAction}
          idPrefix="advance"
          collapsedLabel="Record an advance"
          submitLabel="Record advance"
          pendingLabel="Recording…"
          fields={[
            { kind: "hidden", name: "orderId", value: order.id },
            { kind: "hidden", name: "idempotencyKey", value: randomUUID() },
            { kind: "text", name: "amount", label: "Amount received (৳)", required: true, inputMode: "decimal", hint: `Up to ${formatMoney(maxAdvanceMinor(facts, config), order.currency)}` },
            { kind: "select", name: "method", label: "Paid by", required: true, options: ADVANCE_METHODS.map((m) => ({ value: m, label: ADVANCE_METHOD_LABEL[m] })) },
            { kind: "text", name: "reference", label: "Reference", hint: "Needed for a transfer.", maxLength: 120 },
          ]}
        />
      ) : null}
    </div>
  );
}
