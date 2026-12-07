"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { echoed } from "@/lib/action-result";
import { assignOrderAction, checkOrderRiskAction, flagOrderAction, resolveRiskFlagAction } from "./side-actions";

export function AssignOrderForm({ orderId, assigneeId, staff }: { orderId: string; assigneeId: string; staff: { id: string; name: string; role: string }[] }) {
  const [state, formAction] = useActionState(assignOrderAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="space-y-2" key={assigneeId}>
      <input type="hidden" name="orderId" value={orderId} />
      <Field id="order-assignee" label="Assigned to" error={errors.assigneeId}>
        {(aria) => (
          <Select {...aria} name="assigneeId" defaultValue={assigneeId}>
            <option value="">Nobody</option>
            {/* Keep the current assignee selectable even after their account was suspended. */}
            {assigneeId && !staff.some((s) => s.id === assigneeId) ? <option value={assigneeId}>Current assignee (inactive)</option> : null}
            {staff.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.role}</option>)}
          </Select>
        )}
      </Field>
      <FormAlert state={state} />
      <SubmitButton size="sm" variant="outline" pendingLabel="Saving…">Save assignment</SubmitButton>
    </form>
  );
}

export function CheckRiskForm({ orderId }: { orderId: string }) {
  const [state, formAction] = useActionState(checkOrderRiskAction, null);
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="orderId" value={orderId} />
      <SubmitButton size="sm" variant="outline" pendingLabel="Checking…">Check risk</SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}

export function FlagOrderForm({ orderId }: { orderId: string }) {
  const [state, formAction] = useActionState(flagOrderAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Flag this order</Button>;
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="orderId" value={orderId} />
      <Field id="risk-flag-note" label="What looks wrong?" error={errors.note} required>
        {(aria) => <Textarea {...aria} name="note" rows={2} maxLength={500} defaultValue={echoed(state, "note") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="outline" pendingLabel="Saving…">Flag order</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
    </form>
  );
}

export function ResolveRiskFlagForm({ orderId, flagId }: { orderId: string; flagId: string }) {
  const [state, formAction] = useActionState(resolveRiskFlagAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="mt-2 space-y-2">
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="flagId" value={flagId} />
      <Field id={`risk-note-${flagId}`} label="What did you check?" error={errors.note} required>
        {(aria) => <Input {...aria} name="note" maxLength={500} defaultValue={echoed(state, "note") ?? ""} />}
      </Field>
      <FormAlert state={state && !state.ok ? state : null} />
      <div className="flex flex-wrap gap-2">
        <SubmitButton size="sm" variant="outline" name="status" value="CLEARED" pendingLabel="Saving…">Clear flag</SubmitButton>
        <SubmitButton size="sm" variant="outline" className="text-danger" name="status" value="CONFIRMED" pendingLabel="Saving…">Confirm risk</SubmitButton>
      </div>
    </form>
  );
}
