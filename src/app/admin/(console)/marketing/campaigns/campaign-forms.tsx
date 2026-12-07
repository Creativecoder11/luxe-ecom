"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { renderCampaign, SMS_BODY_MAX, type CampaignChannel, type Segment } from "@/modules/campaigns/rules";
import { smsSegments } from "@/modules/messaging/templates";
import { cancelCampaignAction, saveCampaignAction, scheduleCampaignAction, unscheduleCampaignAction } from "./actions";

export interface CampaignValue {
  id: string;
  name: string;
  channel: CampaignChannel;
  subject: string;
  body: string;
  segment: Segment;
}

interface Props {
  value?: CampaignValue;
  tags: string[];
  districtGroups: { division: string; options: { code: string; name: string }[] }[];
  storeName: string;
}

const toggle = (list: string[], item: string) => (list.includes(item) ? list.filter((v) => v !== item) : [...list, item]);

export function CampaignForm({ value, tags, districtGroups, storeName }: Props) {
  const [state, formAction] = useActionState(saveCampaignAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [name, setName] = useState(value?.name ?? "");
  const [channel, setChannel] = useState<CampaignChannel>(value?.channel ?? "SMS");
  const [subject, setSubject] = useState(value?.subject ?? "");
  const [body, setBody] = useState(value?.body ?? "");
  const [type, setType] = useState<string>(value?.segment.customerType ?? "");
  const [chosenTags, setChosenTags] = useState<string[]>(value?.segment.tags ?? []);
  const [districts, setDistricts] = useState<string[]>(value?.segment.districts ?? []);
  const [orderedSince, setOrderedSince] = useState(value?.segment.orderedSince ?? "");
  const [notOrderedSince, setNotOrderedSince] = useState(value?.segment.notOrderedSince ?? "");
  const [minOrders, setMinOrders] = useState(value?.segment.minOrders?.toString() ?? "");
  const [maxOrders, setMaxOrders] = useState(value?.segment.maxOrders?.toString() ?? "");

  const payload = JSON.stringify({
    name,
    channel,
    subject: channel === "EMAIL" ? subject : "",
    body,
    segment: {
      ...(type ? { customerType: type } : {}),
      ...(chosenTags.length ? { tags: chosenTags } : {}),
      ...(districts.length ? { districts } : {}),
      ...(orderedSince ? { orderedSince } : {}),
      ...(notOrderedSince ? { notOrderedSince } : {}),
      ...(minOrders ? { minOrders } : {}),
      ...(maxOrders ? { maxOrders } : {}),
    },
  });
  const preview = renderCampaign({ channel, subject, body }, { customerName: "Rahima Khatun", storeName }, "https://…/unsubscribe/…");
  // A tag that was removed since the campaign was saved stays visible, so it can be unticked.
  const allTags = [...new Set([...tags, ...chosenTags])];

  return (
    <form action={formAction} className="space-y-6" noValidate>
      {value ? <input type="hidden" name="campaignId" value={value.id} /> : null}
      <input type="hidden" name="payload" value={payload} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="cmp-name" label="Campaign name" error={errors.name} hint="For staff only." required>
          {(aria) => <Input {...aria} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field id="cmp-channel" label="Channel" error={errors.channel} hint="Automatic calls are not offered: no voice provider is connected.">
          {(aria) => (
            <Select {...aria} value={channel} onChange={(e) => setChannel(e.target.value === "EMAIL" ? "EMAIL" : "SMS")}>
              <option value="SMS">SMS</option>
              <option value="EMAIL">Email</option>
            </Select>
          )}
        </Field>
        {channel === "EMAIL" ? (
          <Field id="cmp-subject" label="Subject" error={errors.subject} required className="sm:col-span-2">
            {(aria) => <Input {...aria} value={subject} maxLength={150} onChange={(e) => setSubject(e.target.value)} />}
          </Field>
        ) : null}
        <Field id="cmp-body" label="Message" error={errors.body} hint={`Placeholders: {{customerName}} {{storeName}}.${channel === "SMS" ? ` Up to ${SMS_BODY_MAX} characters.` : ""} The opt-out line is added for you.`} required className="sm:col-span-2">
          {(aria) => <Textarea {...aria} rows={channel === "SMS" ? 4 : 10} value={body} onChange={(e) => setBody(e.target.value)} />}
        </Field>
      </div>
      <div className="rounded-lg bg-surface-muted p-3 text-sm">
        <p className="mb-1 text-xs font-medium text-muted-foreground">Preview with sample data{channel === "SMS" ? ` · about ${smsSegments(preview.body) + 1} SMS segment(s) with the full opt-out link` : ""}</p>
        {preview.subject ? <p className="font-medium">{preview.subject}</p> : null}
        <p className="break-words whitespace-pre-line">{preview.body}</p>
      </div>

      <fieldset className="space-y-4">
        <legend className="text-base font-semibold">Audience</legend>
        <p className="text-sm text-muted-foreground">Customers must match everything you set. Only those who gave marketing consent for this channel are messaged.</p>
        {errors.segment ? <p className="text-sm text-danger">{errors.segment}</p> : null}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="cmp-type" label="Customer type" error={errors["segment.customerType"]}>
            {(aria) => (
              <Select {...aria} value={type} onChange={(e) => setType(e.target.value)}>
                <option value="">Any</option>
                <option value="RETAIL">Retail</option>
                <option value="WHOLESALE">Wholesale</option>
              </Select>
            )}
          </Field>
          <div className="hidden sm:block" />
          <Field id="cmp-since" label="Ordered on or after" error={errors["segment.orderedSince"]}>
            {(aria) => <Input {...aria} type="date" value={orderedSince} onChange={(e) => setOrderedSince(e.target.value)} />}
          </Field>
          <Field id="cmp-not-since" label="No order on or after" error={errors["segment.notOrderedSince"]}>
            {(aria) => <Input {...aria} type="date" value={notOrderedSince} onChange={(e) => setNotOrderedSince(e.target.value)} />}
          </Field>
          <Field id="cmp-min" label="At least this many orders" error={errors["segment.minOrders"]}>
            {(aria) => <Input {...aria} inputMode="numeric" value={minOrders} onChange={(e) => setMinOrders(e.target.value)} />}
          </Field>
          <Field id="cmp-max" label="At most this many orders" error={errors["segment.maxOrders"]}>
            {(aria) => <Input {...aria} inputMode="numeric" value={maxOrders} onChange={(e) => setMaxOrders(e.target.value)} />}
          </Field>
        </div>
        {allTags.length ? (
          <div>
            <p className="mb-2 text-sm font-medium">Tags (any of)</p>
            <div className="flex flex-wrap gap-3">
              {allTags.map((t) => (
                <label key={t} className="flex items-center gap-2 text-sm"><Checkbox checked={chosenTags.includes(t)} onChange={() => setChosenTags(toggle(chosenTags, t))} /> {t}</label>
              ))}
            </div>
          </div>
        ) : null}
        <details className="rounded-lg border border-border p-3" open={districts.length > 0}>
          <summary className="cursor-pointer text-sm font-medium">Districts (any of) · {districts.length || "none"} chosen</summary>
          <div className="mt-3 space-y-3">
            {districtGroups.map((g) => (
              <div key={g.division}>
                <p className="mb-1 text-xs font-semibold text-muted-foreground">{g.division}</p>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {g.options.map((d) => (
                    <label key={d.code} className="flex items-center gap-2 text-sm"><Checkbox checked={districts.includes(d.code)} onChange={() => setDistricts(toggle(districts, d.code))} /> {d.name}</label>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </details>
      </fieldset>
      <FormAlert state={state} />
      <SubmitButton pendingLabel="Saving…">{value ? "Save draft" : "Create draft"}</SubmitButton>
      <p className="text-xs text-muted-foreground">Saving sends nothing. You see the audience count next.</p>
    </form>
  );
}

export function ScheduleCampaignForm({ campaignId, ready, channelLabel }: { campaignId: string; ready: number; channelLabel: string }) {
  const [state, formAction] = useActionState(scheduleCampaignAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [when, setWhen] = useState("");
  const [confirming, setConfirming] = useState(false);
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="campaignId" value={campaignId} />
      <Field id="cmp-when" label="Send at (Dhaka time)" error={errors.scheduledAt} hint="Leave empty to send as soon as the worker runs.">
        {(aria) => <Input {...aria} type="datetime-local" name="scheduledAt" value={when} onChange={(e) => setWhen(e.target.value)} />}
      </Field>
      <FormAlert state={state} />
      {confirming ? (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="text-sm">Send this {channelLabel} to about {ready} consented customer(s){when ? ` on ${when.replace("T", " at ")}` : " now"}? Sent messages cannot be recalled.</p>
          <div className="flex gap-2">
            <SubmitButton size="sm" pendingLabel="Scheduling…">{when ? "Schedule campaign" : "Send campaign"}</SubmitButton>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>
          </div>
        </div>
      ) : (
        <Button size="sm" onClick={() => setConfirming(true)}>{when ? "Schedule campaign…" : "Send campaign…"}</Button>
      )}
    </form>
  );
}

export function UnscheduleCampaignForm({ campaignId }: { campaignId: string }) {
  const [state, formAction] = useActionState(unscheduleCampaignAction, null);
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="campaignId" value={campaignId} />
      <SubmitButton size="sm" variant="outline" pendingLabel="Moving…">Move back to draft</SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}

export function CancelCampaignForm({ campaignId }: { campaignId: string }) {
  const [state, formAction] = useActionState(cancelCampaignAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" className="text-danger" onClick={() => setOpen(true)}>Cancel campaign…</Button>;
  return (
    <form action={formAction} className="space-y-2 rounded-lg border border-danger/40 p-3">
      <input type="hidden" name="campaignId" value={campaignId} />
      <Field id="cmp-cancel" label="Reason" error={errors.reason} hint="Final. No further messages are sent; sent ones cannot be recalled." required>
        {(aria) => <Input {...aria} name="reason" maxLength={300} defaultValue={echoed(state, "reason") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="outline" className="text-danger" pendingLabel="Cancelling…">Cancel campaign</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Keep</Button>
      </div>
    </form>
  );
}
