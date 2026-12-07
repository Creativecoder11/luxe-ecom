"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { formatMoney } from "@/lib/money";
import { createReturnAction } from "../orders/actions";
import { completeReturnAction, returnDecisionAction } from "./actions";

export function NewReturnForm({ orderId, reasons, lines }: { orderId: string; reasons: readonly string[]; lines: { id: string; label: string; sku: string; returnable: number; ordered: number }[] }) {
  const [state, formAction] = useActionState(createReturnAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="space-y-6">
      <input type="hidden" name="orderId" value={orderId} />
      <FormAlert state={state} />
      <Card className="space-y-3 p-5">
        <h2 className="font-semibold">Items coming back</h2>
        {errors.lines ? <p className="text-sm text-danger">{errors.lines}</p> : null}
        {lines.map((l) => (
          <div key={l.id} className="flex items-end justify-between gap-3">
            <input type="hidden" name="orderItemId" value={l.id} />
            <div className="min-w-0 text-sm">
              <p className="font-medium">{l.label}</p>
              <p className="text-muted-foreground">{l.sku} · ordered {l.ordered}{l.returnable < l.ordered ? ` · ${l.ordered - l.returnable} already returned` : ""}</p>
            </div>
            <Field id={`ret-qty-${l.id}`} label="Return qty" error={errors[`qty.${l.id}`]}>
              {(aria) => <Input {...aria} name="quantity" inputMode="numeric" defaultValue="0" disabled={l.returnable === 0} className="h-9 w-24" />}
            </Field>
          </div>
        ))}
      </Card>
      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        <Field id="ret-reason" label="Reason" error={errors.reason} required>
          {(aria) => (
            <Select {...aria} name="reason" defaultValue={echoed(state, "reason") ?? ""}>
              <option value="">Choose a reason</option>
              {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
          )}
        </Field>
        <Field id="ret-note" label="Details" error={errors.note}>
          {(aria) => <Input {...aria} name="note" defaultValue={echoed(state, "note") ?? ""} placeholder="What the customer told you" />}
        </Field>
      </Card>
      <SubmitButton pendingLabel="Creating…">Create return</SubmitButton>
    </form>
  );
}

export function ReturnDecisionForm({ returnId, canApprove, canReceive }: { returnId: string; canApprove: boolean; canReceive: boolean }) {
  const [state, formAction] = useActionState(returnDecisionAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="returnId" value={returnId} />
      {canApprove ? (
        <Field id="ret-decision-note" label="Note" hint="Required when rejecting." error={errors.note}>
          {(aria) => <Textarea {...aria} name="note" rows={2} defaultValue={echoed(state, "note") ?? ""} />}
        </Field>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canApprove ? <SubmitButton size="sm" name="op" value="approve">Approve return</SubmitButton> : null}
        {canApprove ? <SubmitButton size="sm" name="op" value="reject" variant="outline" className="text-danger">Reject</SubmitButton> : null}
        {canReceive ? <SubmitButton size="sm" name="op" value="receive" variant="outline">Parcel received</SubmitButton> : null}
      </div>
      <FormAlert state={state} />
    </form>
  );
}

export function InspectionForm({ returnId, items, suggestedRefundMinor, currency, canRefund }: { returnId: string; items: { orderItemId: string; label: string; quantity: number }[]; suggestedRefundMinor: number; currency: string; canRefund: boolean }) {
  const [state, formAction] = useActionState(completeReturnAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  // Release 1 refunds to the original payment method only; store credit is not offered (D-079).
  const [resolution, setResolution] = useState(echoed(state, "resolution") ?? (canRefund ? "REFUND" : "EXCHANGE"));
  const paysMoney = resolution === "REFUND";
  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="returnId" value={returnId} />
      <FormAlert state={state} />
      <div className="space-y-3">
        {items.map((i) => (
          <Field key={i.orderItemId} id={`cond-${i.orderItemId}`} label={`${i.quantity}× ${i.label}`} error={errors[`condition.${i.orderItemId}`]} required>
            {(aria) => (
              <Select {...aria} name={`condition.${i.orderItemId}`} defaultValue="">
                <option value="">Condition after inspection…</option>
                <option value="RESALEABLE">Resaleable: put back in stock</option>
                <option value="DAMAGED">Damaged: do not restock</option>
                <option value="MISSING">Missing / not received</option>
              </Select>
            )}
          </Field>
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="ret-resolution" label="Outcome" error={errors.resolution} required>
          {(aria) => (
            <Select {...aria} name="resolution" value={resolution} onChange={(e) => setResolution(e.target.value)}>
              {canRefund ? <option value="REFUND">Refund to the original payment method</option> : null}
              <option value="EXCHANGE">Exchange (new order)</option>
              <option value="NO_REFUND">No refund</option>
            </Select>
          )}
        </Field>
        {paysMoney ? (
          <Field id="ret-refund" label="Amount (৳)" hint={`Suggested ${formatMoney(suggestedRefundMinor, currency)}: what was paid for these units, excluding delivery.`} error={errors.refund}>
            {(aria) => <Input {...aria} name="refund" inputMode="decimal" defaultValue={echoed(state, "refund") ?? ""} placeholder={(suggestedRefundMinor / 100).toFixed(2)} />}
          </Field>
        ) : null}
        <Field id="ret-complete-note" label="Inspection note" className="sm:col-span-2">
          {(aria) => <Textarea {...aria} name="note" rows={2} defaultValue={echoed(state, "note") ?? ""} />}
        </Field>
      </div>
      <SubmitButton pendingLabel="Completing…">Complete return</SubmitButton>
    </form>
  );
}
