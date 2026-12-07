"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { renderTemplate, smsSegments } from "@/modules/messaging/templates";
import { retryDispatchAction, retryOutboxEventAction, runQueueNowAction, saveTemplateAction } from "./actions";

export function RetryDispatchButton({ dispatchId }: { dispatchId: string }) {
  const [state, formAction] = useActionState(retryDispatchAction, null);
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="dispatchId" value={dispatchId} />
      <SubmitButton size="sm" variant="outline" pendingLabel="Retrying…">Retry</SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}

export function RetryEventButton({ eventId }: { eventId: string }) {
  const [state, formAction] = useActionState(retryOutboxEventAction, null);
  return (
    <form action={formAction}>
      <input type="hidden" name="eventId" value={eventId} />
      <SubmitButton size="sm" variant="ghost" pendingLabel="Queuing…">Retry</SubmitButton>
      {state && !state.ok ? <FormAlert state={state} /> : null}
    </form>
  );
}

export function RunQueueNowButton() {
  const [state, formAction] = useActionState(runQueueNowAction, null);
  return (
    <form action={formAction} className="space-y-2">
      <SubmitButton size="sm" variant="outline" pendingLabel="Processing…">Process queue now</SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}

const SAMPLE: Record<string, string> = {
  storeName: "Luxe",
  customerName: "Rahima Khatun",
  orderNumber: "ORD-261126-0001",
  orderTotal: "৳2,450.00",
  courierName: "Pathao Courier",
  trackingCode: "PTH-123456",
  codAmount: "৳2,450.00",
  shipmentStatus: "Delivery attempt failed: we will contact you",
  returnNumber: "RET-000006",
  paymentAmount: "৳500.00",
  returnStatus: "approved: please hand the item to the courier or bring it to us",
};

export function TemplateForm({ value, canEdit }: { value: { locale: string; event: string; label: string; channel: "SMS" | "EMAIL"; placeholders: readonly string[]; isCustom: boolean; active: boolean; version: number; subject: string | null; body: string }; canEdit: boolean }) {
  const [state, formAction] = useActionState(saveTemplateAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [body, setBody] = useState(echoed(state, "body") ?? value.body);
  const [subject, setSubject] = useState(echoed(state, "subject") ?? value.subject ?? "");
  const id = `${value.event}-${value.channel}`.replace(/\./g, "-");
  const preview = renderTemplate(body, SAMPLE);
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="event" value={value.event} />
      <input type="hidden" name="channel" value={value.channel} />
      <input type="hidden" name="locale" value={value.locale} />
      <fieldset disabled={!canEdit} className="space-y-3">
        {value.channel === "EMAIL" ? (
          <Field id={`tpl-subject-${id}`} label="Subject" error={errors.subject} required>
            {(aria) => <Input {...aria} name="subject" maxLength={150} value={subject} onChange={(e) => setSubject(e.target.value)} />}
          </Field>
        ) : null}
        <Field id={`tpl-body-${id}`} label="Message" error={errors.body} hint={`Placeholders: ${value.placeholders.map((p) => `{{${p}}}`).join(" ")}`} required>
          {(aria) => <Textarea {...aria} name="body" rows={value.channel === "SMS" ? 3 : 6} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} />}
        </Field>
        <div className="rounded-lg bg-surface-muted p-3 text-sm">
          <p className="mb-1 text-xs font-medium text-muted-foreground">Preview with sample data{value.channel === "SMS" ? ` · ${preview.length} characters, ${smsSegments(preview)} SMS segment(s)` : ""}</p>
          {value.channel === "EMAIL" ? <p className="font-medium">{renderTemplate(subject, SAMPLE)}</p> : null}
          <p className="whitespace-pre-line">{preview}</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox name="active" defaultChecked={value.active} /> Send this message
        </label>
        <FormAlert state={state} />
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <SubmitButton size="sm" pendingLabel="Saving…">Save template</SubmitButton>
            {value.isCustom ? <Button type="submit" size="sm" variant="ghost" name="intent" value="restore">{value.locale === "en" ? "Restore default" : "Use the English text"}</Button> : null}
          </div>
        ) : null}
      </fieldset>
    </form>
  );
}
