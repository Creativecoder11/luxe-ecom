"use client";

import { useActionState, useState } from "react";
import type { ActionResult } from "@/lib/action-result";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { replyTicketAction } from "./actions";

/** Reply or internal note. A template is copied into the message, where it can be changed before sending. */
export function ReplyForm({ ticketId, hint, templates }: { ticketId: string; hint: string; templates: { id: string; title: string; text: string }[] }) {
  const [body, setBody] = useState("");
  const [state, formAction] = useActionState(async (prev: ActionResult | null, form: FormData) => {
    const result = await replyTicketAction(prev, form);
    if (result.ok) setBody("");
    return result;
  }, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <FormAlert state={state} />
      <input type="hidden" name="ticketId" value={ticketId} />
      {templates.length ? (
        <Field id="reply-template" label="Insert a template" hint="Added to the message below.">
          {(aria) => (
            <Select
              {...aria}
              value=""
              onChange={(e) => {
                const chosen = templates.find((t) => t.id === e.target.value);
                if (chosen) setBody((current) => (current.trim() ? `${current.trimEnd()}\n\n${chosen.text}` : chosen.text));
              }}
            >
              <option value="">Choose a template…</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
            </Select>
          )}
        </Field>
      ) : null}
      <Field id="reply-body" label="Message" hint={hint} error={errors.body}>
        {(aria) => <Textarea {...aria} name="body" rows={5} maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} />}
      </Field>
      <label className="flex items-center gap-2 text-sm"><Checkbox name="internal" /> Internal note (staff only)</label>
      <label className="flex items-center gap-2 text-sm"><Checkbox name="waitForCustomer" /> Wait for the customer&apos;s answer</label>
      <SubmitButton size="sm" pendingLabel="Sending…">Send reply</SubmitButton>
    </form>
  );
}
