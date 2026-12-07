"use client";

import { Plus, X } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { createQuoteAction, updateQuoteAction } from "../actions";

interface Option {
  id: string;
  label: string;
}

interface Line {
  key: number;
  variantId: string;
  quantity: string;
}

interface Props {
  accounts: (Option & { priceList: string | null })[];
  variants: Option[];
  /** Active reps; empty while the sales-reps module is off (the current rep is then kept). */
  reps: Option[];
  initial: { quoteId: string | null; accountId: string; salesRepId: string; validUntil: string; deliveryFee: string; note: string; items: { variantId: string; quantity: number }[] };
  today: string;
  /** Sales reps: no credited rep and no delivery fee (the service ignores both for them). */
  asRep?: boolean;
}

/** Products and quantities only: prices and totals are worked out by the server when the draft is saved. */
export function QuoteForm({ accounts, variants, reps, initial, today, asRep = false }: Props) {
  const editing = initial.quoteId !== null;
  const [state, formAction] = useActionState(editing ? updateQuoteAction : createQuoteAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [accountId, setAccountId] = useState(initial.accountId);
  const [salesRepId, setSalesRepId] = useState(initial.salesRepId);
  const [validUntil, setValidUntil] = useState(initial.validUntil);
  const [deliveryFee, setDeliveryFee] = useState(initial.deliveryFee);
  const [note, setNote] = useState(initial.note);
  const [lines, setLines] = useState<Line[]>(() => (initial.items.length ? initial.items.map((i, key) => ({ key, variantId: i.variantId, quantity: String(i.quantity) })) : [{ key: 0, variantId: "", quantity: "1" }]));
  const update = (key: number, patch: Partial<Line>) => setLines((list) => list.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const account = accounts.find((a) => a.id === accountId);
  const filled = lines.filter((l) => l.variantId);
  const items = filled.map(({ variantId, quantity }) => ({ variantId, quantity }));

  return (
    <form action={formAction} className="space-y-6" noValidate>
      <input type="hidden" name="quoteId" value={initial.quoteId ?? ""} />
      <input type="hidden" name="payload" value={JSON.stringify({ ...(editing ? {} : { accountId }), salesRepId, validUntil, deliveryFee, note, items })} />
      <FormAlert state={state} />
      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        {editing ? null : (
          <Field id="qt-account" label="Account" error={errors.accountId} hint={account ? `Prices from: ${account.priceList ?? "retail prices (no list assigned)"}` : undefined} required>
            {(aria) => (
              <Select {...aria} value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                <option value="">Choose an account</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
              </Select>
            )}
          </Field>
        )}
        {reps.length ? (
          <Field id="qt-rep" label="Sales rep" error={errors.salesRepId} hint={editing ? undefined : "Empty uses the dealer's own rep, if any."}>
            {(aria) => (
              <Select {...aria} value={salesRepId} onChange={(e) => setSalesRepId(e.target.value)}>
                <option value="">None</option>
                {salesRepId && !reps.some((r) => r.id === salesRepId) ? <option value={salesRepId}>Current rep (inactive)</option> : null}
                {reps.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
              </Select>
            )}
          </Field>
        ) : null}
        <Field id="qt-valid" label="Valid until" error={errors.validUntil} hint="Needed before the quote is sent.">
          {(aria) => <Input {...aria} type="date" min={today} value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />}
        </Field>
        {asRep ? (
          <p className="self-center text-sm text-muted-foreground">Prices come from the account&apos;s list. A manager sets any agreed delivery fee.</p>
        ) : (
          <Field id="qt-fee" label="Delivery fee (৳)" error={errors.deliveryFee} hint="Agreed fee, if any. The order can use the zone's fee instead.">
            {(aria) => <Input {...aria} inputMode="decimal" value={deliveryFee} onChange={(e) => setDeliveryFee(e.target.value)} />}
          </Field>
        )}
        <Field id="qt-note" label="Note" error={errors.note} className="sm:col-span-2">
          {(aria) => <Textarea {...aria} rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      </Card>
      <Card className="space-y-3 p-5">
        <h2 className="font-semibold">Products</h2>
        {errors.items ? <p className="text-sm text-danger">{errors.items}</p> : null}
        {lines.map((l) => {
          const index = filled.indexOf(l);
          return (
            <div key={l.key} className="grid items-end gap-2 sm:grid-cols-[1fr_7rem_auto]">
              <Field id={`qt-variant-${l.key}`} label="Product" error={index >= 0 ? errors[`items.${index}.variantId`] : undefined}>
                {(aria) => (
                  <Select {...aria} value={l.variantId} onChange={(e) => update(l.key, { variantId: e.target.value })}>
                    <option value="">Choose a product</option>
                    {variants.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                  </Select>
                )}
              </Field>
              <Field id={`qt-qty-${l.key}`} label="Quantity" error={index >= 0 ? errors[`items.${index}.quantity`] : undefined}>
                {(aria) => <Input {...aria} inputMode="numeric" value={l.quantity} onChange={(e) => update(l.key, { quantity: e.target.value })} />}
              </Field>
              <Button variant="ghost" size="icon" aria-label="Remove product" disabled={lines.length === 1} onClick={() => setLines((list) => list.filter((x) => x.key !== l.key))}><X /></Button>
            </div>
          );
        })}
        <Button variant="outline" size="sm" onClick={() => setLines((list) => [...list, { key: Math.max(...list.map((x) => x.key)) + 1, variantId: "", quantity: "1" }])}><Plus /> Add product</Button>
        <p className="text-xs text-muted-foreground">Prices and VAT are worked out when the draft is saved, and again when it is sent.</p>
      </Card>
      <SubmitButton pendingLabel="Saving…">{editing ? "Save draft" : "Create draft quote"}</SubmitButton>
    </form>
  );
}
