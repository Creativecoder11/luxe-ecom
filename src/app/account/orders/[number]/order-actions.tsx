"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { cancelOwnOrderAction, requestReturnAction } from "../../actions";

export function CancelOrderForm({ number }: { number: string }) {
  const [state, formAction] = useActionState(cancelOwnOrderAction, null);
  const [open, setOpen] = useState(false);
  if (state?.ok) return <FormAlert state={state} />;
  if (!open) return <Button size="sm" variant="outline" className="text-danger" onClick={() => setOpen(true)}>Cancel order</Button>;
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="number" value={number} />
      <Field id="cancel-reason" label="Why are you cancelling? (optional)">
        {(aria) => <Input {...aria} name="reason" maxLength={300} />}
      </Field>
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="danger" pendingLabel="Cancelling…">Yes, cancel this order</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Keep order</Button>
      </div>
      <FormAlert state={state} />
    </form>
  );
}

export function RequestReturnForm({ number, reasons, lines, windowEnds }: { number: string; reasons: readonly string[]; lines: { id: string; label: string; returnable: number }[]; windowEnds: string }) {
  const [state, formAction] = useActionState(requestReturnAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (state?.ok) return <FormAlert state={state} />;
  if (!open) {
    return (
      <div className="space-y-1">
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Request a return</Button>
        <p className="text-xs text-muted-foreground">Possible until {windowEnds}.</p>
      </div>
    );
  }
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="number" value={number} />
      <FormAlert state={state} />
      {errors.lines ? <p className="text-sm text-danger">{errors.lines}</p> : null}
      {lines.map((l) => (
        <div key={l.id} className="flex items-end justify-between gap-3">
          <input type="hidden" name="orderItemId" value={l.id} />
          <p className="text-sm">{l.label}</p>
          <Field id={`rq-${l.id}`} label="Qty" error={errors[`qty.${l.id}`]}>
            {(aria) => (
              <Select {...aria} name="quantity" defaultValue="0" disabled={l.returnable === 0} className="h-9 w-20">
                {Array.from({ length: l.returnable + 1 }, (_, n) => <option key={n} value={n}>{n}</option>)}
              </Select>
            )}
          </Field>
        </div>
      ))}
      <Field id="rq-reason" label="Reason" error={errors.reason} required>
        {(aria) => (
          <Select {...aria} name="reason" defaultValue={echoed(state, "reason") ?? ""}>
            <option value="">Choose a reason</option>
            {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
        )}
      </Field>
      <Field id="rq-note" label="Anything else we should know?">
        {(aria) => <Input {...aria} name="note" maxLength={1000} defaultValue={echoed(state, "note") ?? ""} />}
      </Field>
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Sending…">Send return request</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
    </form>
  );
}
