"use client";

import { useActionState } from "react";
import { echoed } from "@/lib/action-result";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { setCourierSlaTargetAction } from "./actions";

/** Delivery target in days; empty means none. */
export function SlaTargetForm({ providerId, courier, targetDays }: { providerId: string; courier: string; targetDays: number | null }) {
  const [state, formAction] = useActionState(setCourierSlaTargetAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-2" aria-label={`Delivery target for ${courier}`}>
      <input type="hidden" name="providerId" value={providerId} />
      {/* Remounted when the saved target changes, so the field shows the value in force. */}
      <Field key={targetDays ?? "none"} id={`sla-${providerId}`} label="Target (days)" error={errors.targetDays} hint="1 to 60. Empty clears it." className="w-32">
        {(aria) => <Input {...aria} name="targetDays" inputMode="numeric" maxLength={2} defaultValue={echoed(state, "targetDays") ?? (targetDays === null ? "" : String(targetDays))} />}
      </Field>
      <SubmitButton size="sm" variant="outline" pendingLabel="Saving…">Save target</SubmitButton>
      {state ? <div className="basis-full"><FormAlert state={state} /></div> : null}
    </form>
  );
}
