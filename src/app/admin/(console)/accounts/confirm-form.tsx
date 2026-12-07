"use client";

import { useActionState } from "react";
import type { ActionResult } from "@/lib/action-result";
import { FormAlert } from "@/components/ui/form-alert";
import { SubmitButton } from "@/components/ui/submit-button";

interface Props {
  action: (prev: ActionResult | null, form: FormData) => Promise<ActionResult>;
  fields: Record<string, string>;
  label: string;
  /** Asked before submitting; leave out for actions that are easy to undo. */
  confirm?: string;
  pendingLabel?: string;
  variant?: "primary" | "outline" | "ghost" | "danger";
}

/** One-button server action with an optional confirmation. */
export function ConfirmForm({ action, fields, label, confirm, pendingLabel = "Working…", variant = "outline" }: Props) {
  const [state, formAction] = useActionState(action, null);
  return (
    <form action={formAction} className="space-y-2" onSubmit={(e) => { if (confirm && !window.confirm(confirm)) e.preventDefault(); }}>
      {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <SubmitButton size="sm" variant={variant} pendingLabel={pendingLabel}>{label}</SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}
