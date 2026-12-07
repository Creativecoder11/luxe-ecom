"use client";

import Link from "next/link";
import { useActionState } from "react";
import { Alert, Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { echoed } from "@/lib/action-result";
import { contactAction } from "./actions";

interface Props {
  defaults: { name: string; phone: string; email: string };
  categories: { value: string; label: string }[];
}

export function ContactForm({ defaults, categories }: Props) {
  const [state, formAction] = useActionState(contactAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const sent = state?.ok ? state.data : undefined;
  if (sent) {
    return (
      <Alert tone="success" title="Your message was sent">
        Your reference is <span className="font-mono font-semibold">{sent.number}</span>.{" "}
        {sent.signedIn ? (
          <>Replies appear in <Link href="/account/support" className="underline underline-offset-4">your account</Link>.</>
        ) : (
          "Our team will contact you with the details you gave."
        )}
      </Alert>
    );
  }
  return (
    <Card className="p-5">
      <form action={formAction} className="space-y-4" noValidate>
        <FormAlert state={state} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="contact-name" label="Name" error={errors.name} required className="sm:col-span-2">
            {(aria) => <Input {...aria} name="name" autoComplete="name" maxLength={100} defaultValue={echoed(state, "name") ?? defaults.name} />}
          </Field>
          <Field id="contact-phone" label="Phone" hint="Give a phone number, an email address or both." error={errors.phone}>
            {(aria) => <Input {...aria} name="phone" type="tel" autoComplete="tel" maxLength={30} defaultValue={echoed(state, "phone") ?? defaults.phone} />}
          </Field>
          <Field id="contact-email" label="Email" error={errors.email}>
            {(aria) => <Input {...aria} name="email" type="email" autoComplete="email" maxLength={254} defaultValue={echoed(state, "email") ?? defaults.email} />}
          </Field>
          <Field id="contact-category" label="About" error={errors.category}>
            {(aria) => (
              <Select key={echoed(state, "category") ?? "initial"} {...aria} name="category" defaultValue={echoed(state, "category") ?? "OTHER"}>
                {categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </Select>
            )}
          </Field>
          <Field id="contact-order" label="Order number (optional)" error={errors.orderNumber}>
            {(aria) => <Input {...aria} name="orderNumber" autoComplete="off" maxLength={40} defaultValue={echoed(state, "orderNumber") ?? ""} />}
          </Field>
          <Field id="contact-subject" label="Subject" error={errors.subject} required className="sm:col-span-2">
            {(aria) => <Input {...aria} name="subject" maxLength={160} defaultValue={echoed(state, "subject") ?? ""} />}
          </Field>
          <Field id="contact-body" label="Message" error={errors.body} required className="sm:col-span-2">
            {(aria) => <Textarea {...aria} name="body" rows={6} maxLength={4000} defaultValue={echoed(state, "body") ?? ""} />}
          </Field>
        </div>
        {/* Honeypot for bots: off screen, out of the tab order and hidden from screen readers. */}
        <div aria-hidden="true" className="absolute -left-[9999px] size-px overflow-hidden">
          <label htmlFor="contact-website">Leave this field empty</label>
          <input id="contact-website" name="website" type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
        </div>
        <SubmitButton pendingLabel="Sending…">Send message</SubmitButton>
      </form>
    </Card>
  );
}
