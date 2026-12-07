"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { echoed } from "@/lib/action-result";
import { submitReviewAction } from "./review-actions";

const RATINGS = [
  ["5", "5: Excellent"],
  ["4", "4: Good"],
  ["3", "3: Average"],
  ["2", "2: Poor"],
  ["1", "1: Very poor"],
] as const;

export function ReviewForm({ orderNumber, productId }: { orderNumber: string; productId: string }) {
  const [state, formAction] = useActionState(submitReviewAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (state?.ok) return <FormAlert state={state} />;
  if (!open) return <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Write a review</Button>;
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <input type="hidden" name="orderNumber" value={orderNumber} />
      <input type="hidden" name="productId" value={productId} />
      <FormAlert state={state} />
      <Field id={`rv-rating-${productId}`} label="Rating" error={errors.rating} required>
        {(aria) => (
          <Select {...aria} key={echoed(state, "rating") ?? ""} name="rating" defaultValue={echoed(state, "rating") ?? ""}>
            <option value="">Choose a rating</option>
            {RATINGS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        )}
      </Field>
      <Field id={`rv-title-${productId}`} label="Title (optional)" error={errors.title}>
        {(aria) => <Input {...aria} name="title" maxLength={100} defaultValue={echoed(state, "title") ?? ""} />}
      </Field>
      <Field id={`rv-body-${productId}`} label="Your review" error={errors.body} hint="Shown with your first name after we approve it. Do not include phone numbers or addresses." required>
        {(aria) => <Textarea {...aria} name="body" rows={4} maxLength={2000} defaultValue={echoed(state, "body") ?? ""} />}
      </Field>
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Sending…">Send review</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
    </form>
  );
}
