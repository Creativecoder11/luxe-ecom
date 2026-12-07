"use client";

import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { collectionLifecycleAction, saveCollectionAction } from "./actions";

export interface ProductOption {
  id: string;
  title: string;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
}

export interface CollectionValue {
  id?: string;
  updatedAt?: string;
  name: string;
  slug: string;
  description: string;
  sortOrder: string;
  seoTitle: string;
  seoDescription: string;
  products: ProductOption[];
}

const MATCH_LIMIT = 20;

export function CollectionEditor({ value, options, maxProducts, readOnly = false }: { value: CollectionValue; options: ProductOption[]; maxProducts: number; readOnly?: boolean }) {
  const [state, formAction] = useActionState(saveCollectionAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [fields, setFields] = useState({
    name: value.name,
    slug: value.slug,
    description: value.description,
    sortOrder: value.sortOrder,
    seoTitle: value.seoTitle,
    seoDescription: value.seoDescription,
  });
  const [products, setProducts] = useState(value.products);
  const [query, setQuery] = useState("");
  const set = (key: keyof typeof fields) => (e: { target: { value: string } }) => setFields((f) => ({ ...f, [key]: e.target.value }));

  const chosen = new Set(products.map((p) => p.id));
  const q = query.trim().toLowerCase();
  const matches = q ? options.filter((o) => !chosen.has(o.id) && o.title.toLowerCase().includes(q)) : [];
  const full = products.length >= maxProducts;
  const move = (i: number, by: 1 | -1) =>
    setProducts((list) => {
      const next = [...list];
      const a = next[i];
      const b = next[i + by];
      if (!a || !b) return list;
      next[i] = b;
      next[i + by] = a;
      return next;
    });

  return (
    <form action={formAction} className="space-y-6" noValidate>
      {value.id ? <input type="hidden" name="collectionId" value={value.id} /> : null}
      <input
        type="hidden"
        name="payload"
        value={JSON.stringify({ ...fields, productIds: products.map((p) => p.id), ...(value.updatedAt ? { updatedAt: value.updatedAt } : {}) })}
      />
      <FormAlert state={state} />
      <fieldset disabled={readOnly} className="space-y-6">
        <Card className="grid gap-4 p-5 sm:grid-cols-2">
          <Field id="col-name" label="Name" error={errors.name} required>
            {(aria) => <Input {...aria} value={fields.name} maxLength={120} onChange={set("name")} />}
          </Field>
          <Field id="col-slug" label="URL slug" hint={value.id ? "Changing it breaks links already shared." : "Leave empty to generate it from the name."} error={errors.slug}>
            {(aria) => <Input {...aria} value={fields.slug} maxLength={80} onChange={set("slug")} />}
          </Field>
          <Field id="col-description" label="Description" hint="Shown under the title on the store." error={errors.description} className="sm:col-span-2">
            {(aria) => <Textarea {...aria} rows={3} value={fields.description} maxLength={2000} onChange={set("description")} />}
          </Field>
          <Field id="col-seo-title" label="SEO title" hint="Empty: the name." error={errors.seoTitle}>
            {(aria) => <Input {...aria} value={fields.seoTitle} maxLength={70} onChange={set("seoTitle")} />}
          </Field>
          <Field id="col-sort" label="Position" hint="Lower numbers come first in lists." error={errors.sortOrder}>
            {(aria) => <Input {...aria} inputMode="numeric" value={fields.sortOrder} onChange={set("sortOrder")} />}
          </Field>
          <Field id="col-seo-description" label="SEO description" hint="Empty: the description." error={errors.seoDescription} className="sm:col-span-2">
            {(aria) => <Textarea {...aria} rows={2} value={fields.seoDescription} maxLength={160} onChange={set("seoDescription")} />}
          </Field>
        </Card>

        <Card className="space-y-4 p-5">
          <div>
            <h2 className="font-semibold">Products</h2>
            <p className="text-sm text-muted-foreground">
              Shown in this order. Only published products appear on the store. {products.length} of {maxProducts} added.
            </p>
          </div>
          {errors.productIds ? <p className="text-sm font-medium text-danger">{errors.productIds}</p> : null}
          {products.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border-strong p-4 text-sm text-muted-foreground">No products yet. Search below to add some.</p>
          ) : (
            <ol className="divide-y divide-border rounded-lg border border-border">
              {products.map((p, i) => (
                <li key={p.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                  <span className="w-6 text-right text-muted-foreground tabular-nums">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate">{p.title}</span>
                  {p.status !== "ACTIVE" ? <Badge tone="warning">{p.status === "DRAFT" ? "Draft" : "Archived"}</Badge> : null}
                  <Button variant="ghost" size="icon-sm" aria-label={`Move ${p.title} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp /></Button>
                  <Button variant="ghost" size="icon-sm" aria-label={`Move ${p.title} down`} disabled={i === products.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove ${p.title}`} onClick={() => setProducts((l) => l.filter((x) => x.id !== p.id))}><X /></Button>
                </li>
              ))}
            </ol>
          )}
          {full ? (
            <p className="text-sm text-muted-foreground">The collection is full. Remove a product to add another.</p>
          ) : (
            <div className="space-y-2">
              <Field id="col-search" label="Find a product" hint="Type part of the product title.">
                {(aria) => (
                  <Input
                    {...aria}
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.preventDefault();
                    }}
                  />
                )}
              </Field>
              {q ? (
                matches.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No other product matches.</p>
                ) : (
                  <ul className="divide-y divide-border rounded-lg border border-border">
                    {matches.slice(0, MATCH_LIMIT).map((o) => (
                      <li key={o.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                        <span className="min-w-0 flex-1 truncate">{o.title}</span>
                        {o.status !== "ACTIVE" ? <Badge tone="warning">Draft</Badge> : null}
                        <Button variant="outline" size="sm" aria-label={`Add ${o.title}`} onClick={() => setProducts((l) => (l.length < maxProducts ? [...l, o] : l))}>Add</Button>
                      </li>
                    ))}
                    {matches.length > MATCH_LIMIT ? <li className="px-3 py-2 text-xs text-muted-foreground">{matches.length - MATCH_LIMIT} more. Type more to narrow the list.</li> : null}
                  </ul>
                )
              ) : null}
            </div>
          )}
        </Card>
        {readOnly ? null : <SubmitButton pendingLabel="Saving…">{value.id ? "Save collection" : "Create draft"}</SubmitButton>}
      </fieldset>
    </form>
  );
}

export function CollectionLifecycle({ id, name, published, canPublish, canDelete }: { id: string; name: string; published: boolean; canPublish: boolean; canDelete: boolean }) {
  const [state, formAction] = useActionState(collectionLifecycleAction, null);
  return (
    <div className="space-y-3">
      <FormAlert state={state} />
      <div className="flex flex-wrap gap-2">
        {canPublish ? (
          <form action={formAction} onSubmit={(e) => { if (published && !window.confirm(`Unpublish “${name}”? Its page disappears from the store.`)) e.preventDefault(); }}>
            <input type="hidden" name="collectionId" value={id} />
            <input type="hidden" name="op" value={published ? "unpublish" : "publish"} />
            <SubmitButton size="sm" variant={published ? "outline" : "primary"} pendingLabel="Saving…">{published ? "Unpublish collection" : "Publish collection"}</SubmitButton>
          </form>
        ) : null}
        {canDelete && !published ? (
          <form action={formAction} onSubmit={(e) => { if (!window.confirm(`Delete the draft “${name}”? This cannot be undone. Its products are kept.`)) e.preventDefault(); }}>
            <input type="hidden" name="collectionId" value={id} />
            <input type="hidden" name="op" value="delete" />
            <SubmitButton size="sm" variant="ghost" className="text-danger" pendingLabel="Deleting…">Delete draft</SubmitButton>
          </form>
        ) : null}
      </div>
    </div>
  );
}
