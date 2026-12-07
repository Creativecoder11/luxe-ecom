"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { CHARGE_KIND_LABEL } from "@/modules/shipments/remittance-rules";
import {
  addRemittanceLineAction,
  createRemittanceAction,
  reconcileRemittanceAction,
  recordCourierChargeAction,
  removeRemittanceLineAction,
  updateRemittanceReceivedAction,
  voidCourierChargeAction,
  voidRemittanceAction,
} from "./actions";

export function NewRemittanceForm({ providers, today }: { providers: { id: string; name: string }[]; today: string }) {
  const [state, formAction] = useActionState(createRemittanceAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5 xl:items-end">
      <Field id="rem-provider" label="Courier" error={errors.providerId} required>
        {(aria) => (
          <Select {...aria} name="providerId" defaultValue={echoed(state, "providerId") ?? ""}>
            <option value="">Choose…</option>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        )}
      </Field>
      <Field id="rem-ref" label="Statement number" error={errors.statementRef} required>
        {(aria) => <Input {...aria} name="statementRef" maxLength={80} defaultValue={echoed(state, "statementRef") ?? ""} />}
      </Field>
      <Field id="rem-date" label="Statement date" error={errors.statementDate} required>
        {(aria) => <Input {...aria} type="date" name="statementDate" max={today} defaultValue={echoed(state, "statementDate") ?? today} />}
      </Field>
      <Field id="rem-received" label="Amount received (৳)" error={errors.received} hint="Cash or bank transfer from the courier.">
        {(aria) => <Input {...aria} name="received" inputMode="decimal" defaultValue={echoed(state, "received") ?? ""} />}
      </Field>
      <SubmitButton size="sm" pendingLabel="Creating…">Start reconciliation</SubmitButton>
      <div className="sm:col-span-2 xl:col-span-5"><FormAlert state={state} /></div>
    </form>
  );
}

export function RemittanceLineForm({ remittanceId }: { remittanceId: string }) {
  const [state, formAction] = useActionState(addRemittanceLineAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5 xl:items-end">
      <input type="hidden" name="remittanceId" value={remittanceId} />
      <Field id="line-code" label="Tracking code" error={errors.trackingCode} required>
        {(aria) => <Input {...aria} name="trackingCode" maxLength={80} defaultValue={echoed(state, "trackingCode") ?? ""} />}
      </Field>
      <Field id="line-order" label="Order number (if asked)" error={errors.orderNumber}>
        {(aria) => <Input {...aria} name="orderNumber" maxLength={40} defaultValue={echoed(state, "orderNumber") ?? ""} />}
      </Field>
      <Field id="line-collected" label="COD collected (৳)" error={errors.collected} required>
        {(aria) => <Input {...aria} name="collected" inputMode="decimal" defaultValue={echoed(state, "collected") ?? ""} />}
      </Field>
      <Field id="line-charge" label="Charge deducted (৳)" error={errors.charge}>
        {(aria) => <Input {...aria} name="charge" inputMode="decimal" defaultValue={echoed(state, "charge") ?? ""} />}
      </Field>
      <SubmitButton size="sm" pendingLabel="Adding…">Add line</SubmitButton>
      <div className="sm:col-span-2 xl:col-span-5"><FormAlert state={state} /></div>
    </form>
  );
}

export function RemoveLineButton({ lineId }: { lineId: string }) {
  const [state, formAction] = useActionState(removeRemittanceLineAction, null);
  return (
    <form action={formAction}>
      <input type="hidden" name="lineId" value={lineId} />
      <SubmitButton size="sm" variant="ghost" pendingLabel="Removing…">Remove</SubmitButton>
      {state && !state.ok ? <FormAlert state={state} /> : null}
    </form>
  );
}

export function ReceivedForm({ remittanceId, received }: { remittanceId: string; received: string }) {
  const [state, formAction] = useActionState(updateRemittanceReceivedAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="remittanceId" value={remittanceId} />
      <Field id="recv-amount" label="Amount received (৳)" error={errors.received} hint="What the courier actually paid for this statement." required>
        {(aria) => <Input {...aria} name="received" inputMode="decimal" defaultValue={echoed(state, "received") ?? received} />}
      </Field>
      <FormAlert state={state} />
      <SubmitButton size="sm" variant="outline" pendingLabel="Saving…">Save amount</SubmitButton>
    </form>
  );
}

export function ReconcileForm({ remittanceId, summary }: { remittanceId: string; summary: string }) {
  const [state, formAction] = useActionState(reconcileRemittanceAction, null);
  const [confirming, setConfirming] = useState(false);
  if (!confirming) return <Button size="sm" onClick={() => setConfirming(true)}>Reconcile statement…</Button>;
  return (
    <form action={formAction} className="space-y-2 rounded-lg border border-border p-3">
      <input type="hidden" name="remittanceId" value={remittanceId} />
      <p className="text-sm">{summary}</p>
      <p className="text-sm text-muted-foreground">This is final: matched parcels are marked remitted, charges are recorded, and the statement can no longer be edited.</p>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Reconciling…">Reconcile</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>
      </div>
    </form>
  );
}

export function VoidRemittanceForm({ remittanceId }: { remittanceId: string }) {
  const [state, formAction] = useActionState(voidRemittanceAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" className="text-danger" onClick={() => setOpen(true)}>Void draft</Button>;
  return (
    <form action={formAction} className="space-y-2 rounded-lg border border-danger/40 p-3">
      <input type="hidden" name="remittanceId" value={remittanceId} />
      <Field id="void-reason" label="Reason" error={errors.reason} hint="The draft is kept for history; no payment changes." required>
        {(aria) => <Input {...aria} name="reason" maxLength={300} defaultValue={echoed(state, "reason") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="outline" className="text-danger" pendingLabel="Voiding…">Void draft</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Keep</Button>
      </div>
    </form>
  );
}

export function CourierChargeForm({ shipmentId, initialKey }: { shipmentId: string; initialKey: string }) {
  const [state, formAction] = useActionState(recordCourierChargeAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const key = state?.ok && state.data ? state.data.nextKey : initialKey;
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Record a charge</Button>;
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="shipmentId" value={shipmentId} />
      <input type="hidden" name="idempotencyKey" value={key} />
      <Field id="chg-kind" label="Kind" error={errors.kind} required>
        {(aria) => (
          <Select {...aria} name="kind" defaultValue={echoed(state, "kind") ?? "DELIVERY"}>
            {Object.entries(CHARGE_KIND_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </Select>
        )}
      </Field>
      <Field id="chg-amount" label="Amount (৳)" error={errors.amount} required>
        {(aria) => <Input {...aria} name="amount" inputMode="decimal" defaultValue={echoed(state, "amount") ?? ""} />}
      </Field>
      <Field id="chg-note" label="Note (optional)" error={errors.note}>
        {(aria) => <Input {...aria} name="note" maxLength={300} defaultValue={echoed(state, "note") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Saving…">Record charge</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
    </form>
  );
}

export function VoidChargeForm({ chargeId }: { chargeId: string }) {
  const [state, formAction] = useActionState(voidCourierChargeAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Void</Button>;
  return (
    <form action={formAction} className="mt-1 space-y-2">
      <input type="hidden" name="chargeId" value={chargeId} />
      <Field id={`vc-${chargeId}`} label="Reason" error={errors.reason} required>
        {(aria) => <Input {...aria} name="reason" maxLength={300} defaultValue={echoed(state, "reason") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="outline" pendingLabel="Voiding…">Void charge</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Keep</Button>
      </div>
    </form>
  );
}
