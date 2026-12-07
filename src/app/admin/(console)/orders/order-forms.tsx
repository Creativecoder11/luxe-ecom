"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import type { PaymentOperation } from "@/modules/payments/transitions";
import { addOrderNoteAction, bulkOrderStatusAction, changeOrderStatusAction, issueInvoiceAction, paymentOperationAction, reReserveStockAction, updateTrackingAction } from "./actions";

/** Next-step buttons; shipping and cancelling ask for the details they need first. */
export function StatusChangeForm({ orderId, next, courierName, trackingCode }: { orderId: string; next: string[]; courierName: string | null; trackingCode: string | null }) {
  const [state, formAction] = useActionState(changeOrderStatusAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [to, setTo] = useState<string | null>(null);
  if (next.length === 0) return <p className="text-sm text-muted-foreground">No further status changes here.</p>;
  const needsDetails = to === "SHIPPED" || to === "CANCELLED";
  return (
    <div className="space-y-3">
      <FormAlert state={state} />
      <div className="flex flex-wrap gap-2">
        {next.map((s) => (
          <form key={s} action={formAction} onSubmit={(e) => { if (s === "SHIPPED" || s === "CANCELLED") { if (to !== s) { e.preventDefault(); setTo(s); } } }}>
            <input type="hidden" name="orderId" value={orderId} />
            <input type="hidden" name="to" value={s} />
            {to !== s || !needsDetails ? (
              <SubmitButton size="sm" variant={s === "CANCELLED" || s === "DELIVERY_FAILED" ? "outline" : "primary"} className={s === "CANCELLED" ? "text-danger" : undefined}>
                {s === "CANCELLED" ? "Cancel order" : `Mark ${ORDER_STATUS_LABEL[s]?.toLowerCase()}`}
              </SubmitButton>
            ) : null}
          </form>
        ))}
      </div>
      {to === "SHIPPED" ? (
        <form action={formAction} className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
          <input type="hidden" name="orderId" value={orderId} />
          <input type="hidden" name="to" value="SHIPPED" />
          <Field id="ship-courier" label="Courier" error={errors.courierName} required>
            {(aria) => <Input {...aria} name="courierName" defaultValue={echoed(state, "courierName") ?? courierName ?? ""} placeholder="e.g. Pathao (manual)" />}
          </Field>
          <Field id="ship-code" label="Tracking code" error={errors.trackingCode} required>
            {(aria) => <Input {...aria} name="trackingCode" defaultValue={echoed(state, "trackingCode") ?? trackingCode ?? ""} />}
          </Field>
          <div className="flex gap-2 sm:col-span-2">
            <SubmitButton size="sm" pendingLabel="Shipping…">Ship order</SubmitButton>
            <Button size="sm" variant="ghost" onClick={() => setTo(null)}>Back</Button>
          </div>
        </form>
      ) : null}
      {to === "CANCELLED" ? (
        <form action={formAction} className="space-y-3 rounded-lg border border-danger/40 p-3">
          <input type="hidden" name="orderId" value={orderId} />
          <input type="hidden" name="to" value="CANCELLED" />
          <Field id="cancel-reason" label="Reason for cancelling" error={errors.cancelReason} hint="Reserved stock goes back to available and the COD payment is voided." required>
            {(aria) => <Input {...aria} name="cancelReason" defaultValue={echoed(state, "cancelReason") ?? ""} placeholder="e.g. Customer did not answer confirmation calls" />}
          </Field>
          <div className="flex gap-2">
            <SubmitButton size="sm" variant="outline" className="text-danger" pendingLabel="Cancelling…">Cancel order</SubmitButton>
            <Button size="sm" variant="ghost" onClick={() => setTo(null)}>Keep order</Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

export function NoteForm({ orderId }: { orderId: string }) {
  const [state, formAction] = useActionState(addOrderNoteAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="orderId" value={orderId} />
      <Field id="note-body" label="Internal note" hint="Only staff see notes." error={errors.body}>
        {(aria) => <Textarea {...aria} name="body" rows={2} maxLength={2000} defaultValue={echoed(state, "body") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <SubmitButton size="sm" variant="outline" pendingLabel="Saving…">Add note</SubmitButton>
    </form>
  );
}

export function TrackingForm({ orderId, courierName, trackingCode }: { orderId: string; courierName: string; trackingCode: string }) {
  const [state, formAction] = useActionState(updateTrackingAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Correct tracking</Button>;
  return (
    <form action={formAction} className="grid gap-2 sm:grid-cols-2">
      <input type="hidden" name="orderId" value={orderId} />
      <Field id="trk-courier" label="Courier" error={errors.courierName}>
        {(aria) => <Input {...aria} name="courierName" defaultValue={echoed(state, "courierName") ?? courierName} />}
      </Field>
      <Field id="trk-code" label="Tracking code" error={errors.trackingCode}>
        {(aria) => <Input {...aria} name="trackingCode" defaultValue={echoed(state, "trackingCode") ?? trackingCode} />}
      </Field>
      <div className="flex gap-2 sm:col-span-2">
        <SubmitButton size="sm" pendingLabel="Saving…">Save tracking</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
      <div className="sm:col-span-2"><FormAlert state={state} /></div>
    </form>
  );
}

const OP_LABEL: Record<PaymentOperation, string> = { collect: "Record cash collected", remit: "Mark remitted to us", fail: "Cash not collected", reopen: "Retry collection" };

export function PaymentForm({ orderId, operations }: { orderId: string; operations: PaymentOperation[] }) {
  const [state, formAction] = useActionState(paymentOperationAction, null);
  if (operations.length === 0) return null;
  return (
    <div className="space-y-2">
      <form action={formAction} className="space-y-2">
        <input type="hidden" name="orderId" value={orderId} />
        <Field id="pay-ref" label="Reference (optional)" hint="Courier statement or receipt number.">
          {(aria) => <Input {...aria} name="reference" maxLength={120} />}
        </Field>
        <div className="flex flex-wrap gap-2">
          {operations.map((op) => (
            <SubmitButton key={op} size="sm" name="op" value={op} variant={op === "fail" ? "outline" : "primary"}>{OP_LABEL[op]}</SubmitButton>
          ))}
        </div>
      </form>
      <FormAlert state={state} />
    </div>
  );
}

export function ReReserveStockForm({ orderId }: { orderId: string }) {
  const [state, formAction] = useActionState(reReserveStockAction, null);
  return (
    <form action={formAction} className="mt-2 space-y-2">
      <input type="hidden" name="orderId" value={orderId} />
      <SubmitButton size="sm" variant="outline" pendingLabel="Reserving…">Re-reserve stock</SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}

export function IssueInvoiceForm({ orderId }: { orderId: string }) {
  const [state, formAction] = useActionState(issueInvoiceAction, null);
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="orderId" value={orderId} />
      <SubmitButton size="sm" variant="outline" pendingLabel="Issuing…">Issue invoice</SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}

/** Form id the order list's row checkboxes point at (`form="bulk-status"`), so no forms are nested. */
export const BULK_FORM_ID = "bulk-status";

/** Bulk status change for the selected rows of the order list. */
export function BulkStatusControls({ statuses }: { statuses: string[] }) {
  const [state, formAction, pending] = useActionState(bulkOrderStatusAction, null);
  const [to, setTo] = useState("");
  return (
    <>
      <form id={BULK_FORM_ID} action={formAction} />
      <label htmlFor="bulk-to" className="sr-only">New status for selected orders</label>
      <Select id="bulk-to" name="to" form={BULK_FORM_ID} value={to} onChange={(e) => setTo(e.target.value)} className="h-8 w-44">
        <option value="">Change status to…</option>
        {statuses.map((s) => <option key={s} value={s}>{ORDER_STATUS_LABEL[s]}</option>)}
      </Select>
      {to === "CANCELLED" ? <Input name="cancelReason" form={BULK_FORM_ID} placeholder="Reason for cancelling" aria-label="Reason for cancelling" className="h-8 w-52" /> : null}
      <Button type="submit" form={BULK_FORM_ID} size="sm" variant="outline" className="h-8" disabled={!to || pending} aria-busy={pending}>
        {pending ? "Updating…" : "Apply"}
      </Button>
      {state ? <div className="basis-full"><FormAlert state={state} /></div> : null}
    </>
  );
}
