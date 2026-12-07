"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { EXCEPTION_KIND_LABEL, MANUAL_EXCEPTION_KINDS, SHIPMENT_STATUS_LABEL } from "@/modules/shipments/labels";
import {
  bookShipmentAction,
  correctTrackingAction,
  openExceptionAction,
  recordShipmentEventAction,
  resolveExceptionAction,
  runStuckCheckAction,
  saveCourierProviderAction,
} from "./actions";

/** Manual booking on the order page: the courier gave a tracking code; no courier API is called. */
export function BookShipmentForm({ orderId, providers, defaultCod }: { orderId: string; providers: { id: string; name: string }[]; defaultCod: string }) {
  const [state, formAction] = useActionState(bookShipmentAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="orderId" value={orderId} />
      <Field id="book-provider" label="Courier" error={errors.providerId} required>
        {(aria) => (
          <Select {...aria} name="providerId" defaultValue={echoed(state, "providerId") ?? ""}>
            <option value="">Choose a courier…</option>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        )}
      </Field>
      <Field id="book-tracking" label="Tracking code" error={errors.trackingCode} hint="From the courier's app or receipt." required>
        {(aria) => <Input {...aria} name="trackingCode" maxLength={80} defaultValue={echoed(state, "trackingCode") ?? ""} />}
      </Field>
      <Field id="book-consignment" label="Consignment ID (optional)" error={errors.consignmentId}>
        {(aria) => <Input {...aria} name="consignmentId" maxLength={80} defaultValue={echoed(state, "consignmentId") ?? ""} />}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="book-cod" label="COD to collect (৳)" error={errors.codAmount} hint="Defaults to the unpaid amount.">
          {(aria) => <Input {...aria} name="codAmount" inputMode="decimal" defaultValue={echoed(state, "codAmount") ?? defaultCod} />}
        </Field>
        <Field id="book-charge" label="Courier charge (৳, optional)" error={errors.charge}>
          {(aria) => <Input {...aria} name="charge" inputMode="decimal" defaultValue={echoed(state, "charge") ?? ""} />}
        </Field>
      </div>
      <FormAlert state={state} />
      <SubmitButton size="sm" pendingLabel="Booking…">Book and ship</SubmitButton>
    </form>
  );
}

/** A tracking update typed from the courier's app, SMS or call. Only valid next statuses are offered. */
export function ShipmentEventForm({ shipmentId, next, initialKey }: { shipmentId: string; next: string[]; initialKey: string }) {
  const [state, formAction] = useActionState(recordShipmentEventAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [to, setTo] = useState(echoed(state, "to") ?? "");
  // A new key after each recorded update; a failed or repeated submit reuses the same key (no duplicate).
  const key = state?.ok && state.data ? state.data.nextKey : initialKey;
  if (next.length === 0) return <p className="text-sm text-muted-foreground">This shipment is finished; no more updates can be recorded.</p>;
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="shipmentId" value={shipmentId} />
      <input type="hidden" name="idempotencyKey" value={key} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="ev-to" label="New status" error={errors.to} required>
          {(aria) => (
            <Select {...aria} name="to" value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose…</option>
              {next.map((s) => <option key={s} value={s}>{SHIPMENT_STATUS_LABEL[s]}</option>)}
            </Select>
          )}
        </Field>
        <Field id="ev-at" label="When (business time)" error={errors.occurredAt} hint="Leave empty for now.">
          {(aria) => <Input {...aria} type="datetime-local" name="occurredAt" defaultValue={echoed(state, "occurredAt") ?? ""} />}
        </Field>
      </div>
      {to === "EXCEPTION" ? (
        <Field id="ev-kind" label="Problem" error={errors.exceptionKind} required>
          {(aria) => (
            <Select {...aria} name="exceptionKind" defaultValue={echoed(state, "exceptionKind") ?? ""}>
              <option value="">Choose…</option>
              {MANUAL_EXCEPTION_KINDS.map((k) => <option key={k} value={k}>{EXCEPTION_KIND_LABEL[k]}</option>)}
            </Select>
          )}
        </Field>
      ) : null}
      <Field id="ev-location" label="Location (optional)" error={errors.location}>
        {(aria) => <Input {...aria} name="location" maxLength={120} defaultValue={echoed(state, "location") ?? ""} placeholder="e.g. Mirpur hub" />}
      </Field>
      <Field id="ev-note" label="Note (optional)" error={errors.note}>
        {(aria) => <Textarea {...aria} name="note" rows={2} maxLength={300} defaultValue={echoed(state, "note") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <SubmitButton size="sm" pendingLabel="Saving…">Record update</SubmitButton>
    </form>
  );
}

export function CorrectTrackingForm({ shipmentId, trackingCode, consignmentId }: { shipmentId: string; trackingCode: string; consignmentId: string }) {
  const [state, formAction] = useActionState(correctTrackingAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Correct tracking</Button>;
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="shipmentId" value={shipmentId} />
      <Field id="fix-code" label="Tracking code" error={errors.trackingCode} required>
        {(aria) => <Input {...aria} name="trackingCode" maxLength={80} defaultValue={echoed(state, "trackingCode") ?? trackingCode} />}
      </Field>
      <Field id="fix-consignment" label="Consignment ID" error={errors.consignmentId}>
        {(aria) => <Input {...aria} name="consignmentId" maxLength={80} defaultValue={echoed(state, "consignmentId") ?? consignmentId} />}
      </Field>
      <Field id="fix-reason" label="Reason" error={errors.reason} required>
        {(aria) => <Input {...aria} name="reason" maxLength={300} defaultValue={echoed(state, "reason") ?? ""} placeholder="e.g. Typo in the code" />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Saving…">Save correction</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
    </form>
  );
}

export function OpenExceptionForm({ shipmentId }: { shipmentId: string }) {
  const [state, formAction] = useActionState(openExceptionAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Flag a problem</Button>;
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="shipmentId" value={shipmentId} />
      <Field id="exc-kind" label="Problem" error={errors.kind} required>
        {(aria) => (
          <Select {...aria} name="kind" defaultValue={echoed(state, "kind") ?? ""}>
            <option value="">Choose…</option>
            {MANUAL_EXCEPTION_KINDS.map((k) => <option key={k} value={k}>{EXCEPTION_KIND_LABEL[k]}</option>)}
          </Select>
        )}
      </Field>
      <Field id="exc-note" label="What happened" error={errors.note} required>
        {(aria) => <Textarea {...aria} name="note" rows={2} maxLength={300} defaultValue={echoed(state, "note") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Saving…">Open exception</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
    </form>
  );
}

export function ResolveExceptionForm({ exceptionId }: { exceptionId: string }) {
  const [state, formAction] = useActionState(resolveExceptionAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Resolve</Button>;
  return (
    <form action={formAction} className="mt-2 space-y-2">
      <input type="hidden" name="exceptionId" value={exceptionId} />
      <Field id={`res-${exceptionId}`} label="How it was resolved" error={errors.resolution} hint="Resolving never cancels or refunds the order." required>
        {(aria) => <Input {...aria} name="resolution" maxLength={300} defaultValue={echoed(state, "resolution") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Saving…">Mark resolved</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
    </form>
  );
}

export function StuckCheckForm() {
  const [state, formAction] = useActionState(runStuckCheckAction, null);
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <SubmitButton size="sm" variant="outline" pendingLabel="Checking…">Check for stuck shipments</SubmitButton>
      {state ? <div className="basis-full"><FormAlert state={state} /></div> : null}
    </form>
  );
}

export function CourierProviderForm({ value }: { value?: { id: string; name: string; active: boolean } }) {
  const [state, formAction] = useActionState(saveCourierProviderAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const id = value?.id ?? "new";
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-3">
      {value ? <input type="hidden" name="providerId" value={value.id} /> : null}
      <Field id={`cp-name-${id}`} label={value ? "Name" : "New manual courier"} error={errors.name} className="w-64">
        {(aria) => <Input {...aria} name="name" maxLength={80} defaultValue={echoed(state, "name") ?? value?.name ?? ""} placeholder={value ? undefined : "e.g. Sundarban Courier"} />}
      </Field>
      {value ? (
        <label className="flex h-9 items-center gap-2 text-sm">
          <Checkbox name="active" defaultChecked={value.active} /> Available for booking
        </label>
      ) : null}
      <SubmitButton size="sm" variant={value ? "outline" : "primary"} pendingLabel="Saving…">{value ? "Save" : "Add courier"}</SubmitButton>
      {state ? <div className="basis-full"><FormAlert state={state} /></div> : null}
    </form>
  );
}
