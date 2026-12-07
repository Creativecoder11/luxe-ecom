"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { checkMetaAction, closeConversationAction, replyAction, setMetaStatusAction } from "./actions";

export function ReplyForm({ conversationId, max }: { conversationId: string; max: number }) {
  const [state, formAction] = useActionState(replyAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="conversationId" value={conversationId} />
      <Field id="inbox-reply" label="Reply" error={errors.body} required>
        {(aria) => <Textarea {...aria} name="body" rows={3} maxLength={max} defaultValue={echoed(state, "body") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <SubmitButton size="sm" pendingLabel="Sending…">Send reply</SubmitButton>
    </form>
  );
}

export function CloseConversationForm({ conversationId, closed }: { conversationId: string; closed: boolean }) {
  const [state, formAction] = useActionState(closeConversationAction, null);
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="conversationId" value={conversationId} />
      <input type="hidden" name="closed" value={String(!closed)} />
      <SubmitButton size="sm" variant="outline" pendingLabel="Saving…">{closed ? "Reopen conversation" : "Close conversation"}</SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}

const SWITCHES = [
  { status: "SANDBOX", label: "Switch on for testing", note: "Messages are received and replies are really sent. Ignored in production." },
  { status: "ACTIVE", label: "Switch on", note: "Customer messages are received and staff can reply." },
  { status: "DISABLED", label: "Switch off", note: "New messages will no longer be received here and replies stop." },
] as const;

/** Checks the Meta connection, and switches a verified one on or off after a confirmation. */
export function MetaConnectionForms({ status, canSwitchOn }: { status: string; canSwitchOn: boolean }) {
  const [checkState, checkAction] = useActionState(checkMetaAction, null);
  const [switchState, switchAction] = useActionState(setMetaStatusAction, null);
  const [target, setTarget] = useState<(typeof SWITCHES)[number] | null>(null);
  const on = status === "SANDBOX" || status === "ACTIVE";
  const options = SWITCHES.filter((s) => s.status !== status && (s.status === "DISABLED" ? on : canSwitchOn));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <form action={checkAction}><SubmitButton size="sm" variant="outline" pendingLabel="Checking…">Check connection</SubmitButton></form>
        {options.map((s) => <Button key={s.status} size="sm" variant="ghost" onClick={() => setTarget(s)}>{s.label}…</Button>)}
      </div>
      <FormAlert state={checkState} />
      {target && target.status !== status ? (
        <form action={switchAction} className="space-y-2 rounded-lg border border-border p-3">
          <input type="hidden" name="status" value={target.status} />
          <p className="text-sm">{target.note}</p>
          <div className="flex gap-2">
            <SubmitButton size="sm" variant={target.status === "DISABLED" ? "danger" : "primary"} pendingLabel="Saving…">{target.label}</SubmitButton>
            <Button size="sm" variant="ghost" onClick={() => setTarget(null)}>Back</Button>
          </div>
        </form>
      ) : null}
      <FormAlert state={switchState} />
    </div>
  );
}
