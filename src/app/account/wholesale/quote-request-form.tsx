"use client";

import { useActionState, useState } from "react";
import type { ActionResult } from "@/lib/action-result";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { requestQuoteAction } from "./actions";

export interface PriceRow {
  variantId: string;
  sku: string;
  label: string;
  /** Formatted for display; the server prices the request again. */
  price: string;
  breaks: string[];
}

/** The account's price list with a quantity per product, sent as a quote request. */
export function QuoteRequestForm({ prices }: { prices: PriceRow[] }) {
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [state, formAction] = useActionState(async (prev: ActionResult | null, form: FormData) => {
    const result = await requestQuoteAction(prev, form);
    if (result.ok) {
      setQuantities({});
      setNote("");
    }
    return result;
  }, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const items = prices.flatMap((p) => {
    const quantity = quantities[p.variantId]?.trim();
    return quantity && quantity !== "0" ? [{ variantId: p.variantId, quantity }] : [];
  });

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <input type="hidden" name="payload" value={JSON.stringify({ note, items })} />
      <Table>
        <THead><tr><Th>Product</Th><Th className="text-right">Your price</Th><Th>Quantity</Th></tr></THead>
        <TBody>
          {prices.map((p) => {
            const index = items.findIndex((i) => i.variantId === p.variantId);
            const error = index >= 0 ? errors[`items.${index}.quantity`] : undefined;
            return (
              <Tr key={p.variantId}>
                <Td><p>{p.label}</p><p className="font-mono text-xs text-muted-foreground">{p.sku}</p></Td>
                <Td className="text-right tabular-nums">{p.price}{p.breaks.map((b) => <p key={b} className="text-xs text-muted-foreground">{b}</p>)}</Td>
                <Td>
                  <Input aria-label={`Quantity of ${p.label}`} aria-invalid={error ? true : undefined} inputMode="numeric" className="h-9 w-24" value={quantities[p.variantId] ?? ""} onChange={(e) => setQuantities((q) => ({ ...q, [p.variantId]: e.target.value }))} />
                  {error ? <p className="text-xs font-medium text-danger">{error}</p> : null}
                </Td>
              </Tr>
            );
          })}
        </TBody>
      </Table>
      <div className="space-y-3 px-5 pb-5">
        <Field id="qr-note" label="Note (optional)" error={errors.note}>
          {(aria) => <Textarea {...aria} rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        {errors.items ? <p className="text-sm text-danger">{errors.items}</p> : null}
        <FormAlert state={state} />
        <SubmitButton pendingLabel="Sending…">Request a quote</SubmitButton>
      </div>
    </form>
  );
}
