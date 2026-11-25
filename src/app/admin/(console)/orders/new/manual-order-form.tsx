"use client";

import { Plus, X } from "lucide-react";
import { useActionState, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { formatMoney } from "@/lib/money";
import { createManualOrderAction } from "../actions";

export interface OrderableVariant {
  id: string;
  sku: string;
  label: string;
  priceMinor: number;
  available: number | null;
}

interface Props {
  variants: OrderableVariant[];
  districtGroups: { division: string; options: { code: string; name: string }[] }[];
  idempotencyKey: string;
}

export function ManualOrderForm({ variants, districtGroups, idempotencyKey }: Props) {
  const [state, formAction] = useActionState(createManualOrderAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [f, setF] = useState({ source: "FACEBOOK_MANUAL", name: "", phone: "", email: "", district: "", upazila: "", area: "", addressLine: "", note: "" });
  const [items, setItems] = useState([{ variantId: "", quantity: "1" }]);
  const [confirmNow, setConfirmNow] = useState(true);
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const byId = useMemo(() => new Map(variants.map((v) => [v.id, v])), [variants]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));
  const update = (i: number, patch: Partial<(typeof items)[number]>) => setItems((list) => list.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  const itemsTotal = items.reduce((n, it) => n + (byId.get(it.variantId)?.priceMinor ?? 0) * (Number(it.quantity) || 0), 0);

  const payload = JSON.stringify({
    ...f,
    items: items.filter((i) => i.variantId).map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
    confirmNow,
    confirmDuplicate,
    idempotencyKey,
  });

  return (
    <form action={formAction} className="space-y-6" noValidate>
      <input type="hidden" name="payload" value={payload} />
      <FormAlert state={state} />
      {errors.confirmDuplicate ? (
        <label className="flex items-center gap-2 rounded-lg border border-warning bg-warning-soft p-3 text-sm">
          <Checkbox checked={confirmDuplicate} onChange={(e) => setConfirmDuplicate(e.target.checked)} />
          This is a new order, not a duplicate.
        </label>
      ) : null}

      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        <Field id="mo-source" label="Channel" error={errors.source} required>
          {(aria) => (
            <Select {...aria} value={f.source} onChange={set("source")}>
              <option value="FACEBOOK_MANUAL">Facebook (page / Messenger)</option>
              <option value="PHONE">Phone call</option>
              <option value="OTHER">Other</option>
            </Select>
          )}
        </Field>
        <div className="flex items-end">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={confirmNow} onChange={(e) => setConfirmNow(e.target.checked)} />
            Customer already confirmed (skip the confirmation call)
          </label>
        </div>
        <Field id="mo-name" label="Customer name" error={errors.name} required>
          {(aria) => <Input {...aria} value={f.name} onChange={set("name")} autoComplete="off" />}
        </Field>
        <Field id="mo-phone" label="Mobile number" hint="Existing customers are matched by this number." error={errors.phone} required>
          {(aria) => <Input {...aria} value={f.phone} onChange={set("phone")} inputMode="tel" placeholder="01712345678" />}
        </Field>
        <Field id="mo-email" label="Email" error={errors.email}>
          {(aria) => <Input {...aria} type="email" value={f.email} onChange={set("email")} />}
        </Field>
        <Field id="mo-district" label="District" error={errors.district} required>
          {(aria) => (
            <Select {...aria} value={f.district} onChange={set("district")}>
              <option value="">Choose a district</option>
              {districtGroups.map((g) => (
                <optgroup key={g.division} label={g.division}>
                  {g.options.map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}
                </optgroup>
              ))}
            </Select>
          )}
        </Field>
        <Field id="mo-upazila" label="Upazila / thana" error={errors.upazila} required>
          {(aria) => <Input {...aria} value={f.upazila} onChange={set("upazila")} />}
        </Field>
        <Field id="mo-area" label="Area" error={errors.area}>
          {(aria) => <Input {...aria} value={f.area} onChange={set("area")} />}
        </Field>
        <Field id="mo-address" label="House, road, area" error={errors.addressLine} className="sm:col-span-2" required>
          {(aria) => <Input {...aria} value={f.addressLine} onChange={set("addressLine")} />}
        </Field>
        <Field id="mo-note" label="Delivery note" error={errors.note} className="sm:col-span-2">
          {(aria) => <Textarea {...aria} rows={2} value={f.note} onChange={set("note")} />}
        </Field>
      </Card>

      <Card className="space-y-3 p-5">
        <h2 className="font-semibold">Products</h2>
        {errors.items ? <p className="text-sm text-danger">{errors.items}</p> : null}
        {items.map((item, i) => {
          const v = byId.get(item.variantId);
          return (
            <div key={i} className="grid items-end gap-2 sm:grid-cols-[1fr_6rem_8rem_auto]">
              <Field id={`mo-variant-${i}`} label="Product">
                {(aria) => (
                  <Select {...aria} value={item.variantId} onChange={(e) => update(i, { variantId: e.target.value })}>
                    <option value="">Choose a product</option>
                    {variants.map((o) => (
                      <option key={o.id} value={o.id} disabled={o.available === 0}>
                        {o.label} ({o.sku}) · {formatMoney(o.priceMinor)}{o.available === null ? "" : o.available === 0 ? " · out of stock" : ` · ${o.available} left`}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field id={`mo-qty-${i}`} label="Qty">
                {(aria) => <Input {...aria} inputMode="numeric" value={item.quantity} onChange={(e) => update(i, { quantity: e.target.value })} />}
              </Field>
              <p className="pb-2 text-sm tabular-nums">{v ? formatMoney(v.priceMinor * (Number(item.quantity) || 0)) : "—"}</p>
              <Button variant="ghost" size="icon" aria-label="Remove product" disabled={items.length === 1} onClick={() => setItems((l) => l.filter((_, j) => j !== i))}><X /></Button>
            </div>
          );
        })}
        <div className="flex items-center justify-between">
          <Button variant="outline" size="sm" onClick={() => setItems((l) => [...l, { variantId: "", quantity: "1" }])}><Plus /> Add product</Button>
          <p className="text-sm">Items: <span className="font-semibold tabular-nums">{formatMoney(itemsTotal)}</span> <span className="text-muted-foreground">+ delivery and COD fee for the district, calculated on save</span></p>
        </div>
      </Card>

      <SubmitButton pendingLabel="Creating order…">Create order</SubmitButton>
    </form>
  );
}
