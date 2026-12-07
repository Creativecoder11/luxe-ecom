"use client";

import { useActionState } from "react";
import { Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { echoed } from "@/lib/action-result";
import { publishPageAction, savePageAction } from "./actions";

export interface PageValue {
  id?: string;
  updatedAt?: string;
  title: string;
  slug: string;
  body: string;
  showInFooter: boolean;
  sortOrder: string;
  seoTitle: string;
  seoDescription: string;
}

export function PageEditor({ value }: { value: PageValue }) {
  const [state, formAction] = useActionState(savePageAction, null);
  const failed = state && !state.ok ? state : null;
  const errors = failed?.fieldErrors ?? {};
  const footerChecked = failed?.values ? failed.values.showInFooter === "on" : value.showInFooter;
  return (
    <form action={formAction} className="space-y-6" noValidate>
      {value.id ? <input type="hidden" name="pageId" value={value.id} /> : null}
      <input type="hidden" name="updatedAt" value={value.updatedAt ?? ""} />
      <FormAlert state={state} />
      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        <Field id="page-title" label="Title" error={errors.title} required>
          {(aria) => <Input {...aria} name="title" maxLength={120} defaultValue={echoed(state, "title") ?? value.title} />}
        </Field>
        <Field id="page-slug" label="URL slug" hint={value.id ? "Changing it breaks links already shared." : "Leave empty to generate it from the title."} error={errors.slug}>
          {(aria) => <Input {...aria} name="slug" maxLength={80} defaultValue={echoed(state, "slug") ?? value.slug} />}
        </Field>
        <Field
          id="page-body"
          label="Text"
          hint="## Heading, ### Subheading, - list item, 1. numbered item, **bold**, [link text](/shop) or [link text](https://example.com). Leave a blank line between paragraphs."
          error={errors.body}
          required
          className="sm:col-span-2"
        >
          {(aria) => <Textarea {...aria} name="body" rows={20} maxLength={40000} className="font-mono" defaultValue={echoed(state, "body") ?? value.body} />}
        </Field>
      </Card>
      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        <label className="flex items-center gap-2 text-sm sm:col-span-2">
          <Checkbox key={String(footerChecked)} name="showInFooter" defaultChecked={footerChecked} /> Link this page in the store footer
        </label>
        <Field id="page-sort" label="Position" hint="Lower numbers come first in the footer." error={errors.sortOrder}>
          {(aria) => <Input {...aria} name="sortOrder" inputMode="numeric" defaultValue={echoed(state, "sortOrder") ?? value.sortOrder} />}
        </Field>
        <Field id="page-seo-title" label="SEO title" hint="Empty: the title." error={errors.seoTitle}>
          {(aria) => <Input {...aria} name="seoTitle" maxLength={70} defaultValue={echoed(state, "seoTitle") ?? value.seoTitle} />}
        </Field>
        <Field id="page-seo-description" label="SEO description" hint="Empty: the first paragraph." error={errors.seoDescription} className="sm:col-span-2">
          {(aria) => <Textarea {...aria} name="seoDescription" rows={2} maxLength={160} defaultValue={echoed(state, "seoDescription") ?? value.seoDescription} />}
        </Field>
      </Card>
      <SubmitButton pendingLabel="Saving…">{value.id ? "Save page" : "Create draft"}</SubmitButton>
    </form>
  );
}

export function PublishPageForm({ id, title, published }: { id: string; title: string; published: boolean }) {
  const [state, formAction] = useActionState(publishPageAction, null);
  return (
    <form
      action={formAction}
      className="space-y-3"
      onSubmit={(e) => {
        if (published && !window.confirm(`Unpublish “${title}”? It disappears from the store.`)) e.preventDefault();
      }}
    >
      <FormAlert state={state} />
      <input type="hidden" name="pageId" value={id} />
      <input type="hidden" name="op" value={published ? "unpublish" : "publish"} />
      <SubmitButton size="sm" variant={published ? "outline" : "primary"} pendingLabel="Saving…">{published ? "Unpublish page" : "Publish page"}</SubmitButton>
    </form>
  );
}
