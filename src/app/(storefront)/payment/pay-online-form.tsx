"use client";

import { useActionState } from "react";
import { FormAlert } from "@/components/ui/form-alert";
import { SubmitButton } from "@/components/ui/submit-button";
import { payOnlineAction } from "./actions";

/** One gateway button. The key makes a double click the same payment. */
export function PayOnlineForm({ publicToken, provider, label, idempotencyKey }: { publicToken: string; provider: string; label: string; idempotencyKey: string }) {
  const [state, formAction] = useActionState(payOnlineAction, null);
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="publicToken" value={publicToken} />
      <input type="hidden" name="provider" value={provider} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <SubmitButton size="sm" pendingLabel="Opening…">{label}</SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}
