"use client";

import { useActionState } from "react";
import { FormAlert } from "@/components/ui/form-alert";
import { SubmitButton } from "@/components/ui/submit-button";
import { unsubscribeAction } from "./actions";

export function UnsubscribeForm({ token, label }: { token: string; label: string }) {
  const [state, formAction] = useActionState(unsubscribeAction, null);
  if (state?.ok) return <FormAlert state={state} />;
  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="token" value={token} />
      <p className="text-sm">You will no longer receive {label} from us.</p>
      <FormAlert state={state} />
      <SubmitButton pendingLabel="Stopping…">Stop {label}</SubmitButton>
    </form>
  );
}
