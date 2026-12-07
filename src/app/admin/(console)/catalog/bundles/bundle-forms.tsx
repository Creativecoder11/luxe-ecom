"use client";

import { Plus, X } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { removeBundleAction, saveBundleAction } from "./actions";

interface Option {
  id: string;
  label: string;
  sku: string;
}

interface Line {
  componentVariantId: string;
  quantity: string;
}

const EMPTY: Line = { componentVariantId: "", quantity: "1" };

export function BundleForm({ bundles, components, editing }: { bundles: Option[]; components: Option[]; editing: { variantId: string; label: string; sku: string; items: Line[] } | null }) {
  const [state, formAction] = useActionState(saveBundleAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [variantId, setVariantId] = useState(editing?.variantId ?? "");
  const [items, setItems] = useState<Line[]>(editing?.items.length ? editing.items : [EMPTY]);
  const update = (i: number, patch: Partial<Line>) => setItems((list) => list.map((item, j) => (j === i ? { ...item, ...patch } : item)));

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <input type="hidden" name="payload" value={JSON.stringify({ variantId, items })} />
      <FormAlert state={state} />
      {editing ? (
        <p className="text-sm"><span className="font-medium">{editing.label}</span> <span className="font-mono text-xs text-muted-foreground">{editing.sku}</span></p>
      ) : (
        <Field id="bundle-variant" label="Product sold as a bundle" hint="It must have no stock of its own." error={errors.variantId} required>
          {(aria) => (
            <Select {...aria} value={variantId} onChange={(e) => setVariantId(e.target.value)}>
              <option value="">Choose a product</option>
              {bundles.map((v) => <option key={v.id} value={v.id}>{v.label} ({v.sku})</option>)}
            </Select>
          )}
        </Field>
      )}
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Contents of one bundle</legend>
        {errors.items ? <p className="text-sm text-danger">{errors.items}</p> : null}
        {items.map((item, i) => (
          <div key={i} className="grid grid-cols-[1fr_4.5rem_auto] items-end gap-2">
            <Field id={`bundle-item-${i}`} label="Product" error={errors[`items.${i}.componentVariantId`]}>
              {(aria) => (
                <Select {...aria} value={item.componentVariantId} onChange={(e) => update(i, { componentVariantId: e.target.value })}>
                  <option value="">Choose a product</option>
                  {components.filter((c) => c.id !== variantId).map((c) => <option key={c.id} value={c.id}>{c.label} ({c.sku})</option>)}
                </Select>
              )}
            </Field>
            <Field id={`bundle-qty-${i}`} label="Quantity" error={errors[`items.${i}.quantity`]}>
              {(aria) => <Input {...aria} inputMode="numeric" value={item.quantity} onChange={(e) => update(i, { quantity: e.target.value })} />}
            </Field>
            <Button variant="ghost" size="icon" aria-label="Remove product" disabled={items.length === 1} onClick={() => setItems((l) => l.filter((_, j) => j !== i))}><X /></Button>
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={() => setItems((l) => [...l, EMPTY])}><Plus /> Add product</Button>
      </fieldset>
      <SubmitButton pendingLabel="Saving…">Save bundle</SubmitButton>
    </form>
  );
}

export function RemoveBundleButton({ variantId, label }: { variantId: string; label: string }) {
  const [state, formAction] = useActionState(removeBundleAction, null);
  const [confirming, setConfirming] = useState(false);
  if (!confirming) return <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirming(true)}>Remove…</Button>;
  return (
    <form action={formAction} className="max-w-72 space-y-2 rounded-lg border border-border p-3 whitespace-normal">
      <input type="hidden" name="variantId" value={variantId} />
      <p className="text-sm">Remove the contents of {label}? It can then not be sold as a bundle.</p>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="danger" pendingLabel="Removing…">Remove bundle</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>
      </div>
    </form>
  );
}
