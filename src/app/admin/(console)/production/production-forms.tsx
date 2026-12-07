"use client";

import { Plus, X } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { cancelWorkOrderAction, consumeMaterialsAction, saveBomAction } from "./actions";

interface BomDraft {
  id: string;
  variantId: string;
  name: string;
  outputQty: number;
  note: string;
  items: { variantId: string; quantity: number }[];
}

export function BomForm({ variants, bom }: { variants: { id: string; label: string; sku: string }[]; bom?: BomDraft }) {
  const [state, formAction] = useActionState(saveBomAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [variantId, setVariantId] = useState(bom?.variantId ?? "");
  const [name, setName] = useState(bom?.name ?? "");
  const [outputQty, setOutputQty] = useState(String(bom?.outputQty ?? 1));
  const [note, setNote] = useState(bom?.note ?? "");
  const [items, setItems] = useState(() => bom?.items.map((i) => ({ variantId: i.variantId, quantity: String(i.quantity) })) ?? [{ variantId: "", quantity: "1" }]);
  const update = (i: number, patch: Partial<{ variantId: string; quantity: string }>) => setItems((list) => list.map((item, j) => (j === i ? { ...item, ...patch } : item)));

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormAlert state={state} />
      {bom ? <input type="hidden" name="bomId" value={bom.id} /> : null}
      <input type="hidden" name="payload" value={JSON.stringify({ variantId, name, outputQty, note, items })} />
      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        <Field id="bom-variant" label="Product made" error={errors.variantId} hint={bom ? "Fixed: versions are numbered per product." : undefined} required>
          {(aria) => (
            <Select {...aria} value={variantId} disabled={Boolean(bom)} onChange={(e) => setVariantId(e.target.value)}>
              <option value="">Choose a product</option>
              {variants.map((v) => <option key={v.id} value={v.id}>{v.label} ({v.sku})</option>)}
            </Select>
          )}
        </Field>
        <Field id="bom-name" label="Name" error={errors.name} required>
          {(aria) => <Input {...aria} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field id="bom-output" label="Units made per batch" error={errors.outputQty} hint="The material quantities below are for this many units." required>
          {(aria) => <Input {...aria} inputMode="numeric" value={outputQty} onChange={(e) => setOutputQty(e.target.value)} />}
        </Field>
        <Field id="bom-note" label="Note" error={errors.note}>
          {(aria) => <Textarea {...aria} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      </Card>
      <Card className="space-y-3 p-5">
        <h2 className="font-semibold">Materials per batch</h2>
        {errors.items ? <p className="text-sm text-danger">{errors.items}</p> : null}
        {items.map((item, i) => (
          <div key={i} className="grid grid-cols-[1fr_auto] items-end gap-2 sm:grid-cols-[1fr_8rem_auto]">
            <Field id={`bom-item-${i}`} label="Material" error={errors[`items.${i}.variantId`]} className="col-span-2 sm:col-span-1">
              {(aria) => (
                <Select {...aria} value={item.variantId} onChange={(e) => update(i, { variantId: e.target.value })}>
                  <option value="">Choose a material</option>
                  {variants.filter((v) => v.id !== variantId).map((v) => <option key={v.id} value={v.id}>{v.label} ({v.sku})</option>)}
                </Select>
              )}
            </Field>
            <Field id={`bom-qty-${i}`} label="Quantity" error={errors[`items.${i}.quantity`]}>
              {(aria) => <Input {...aria} inputMode="numeric" value={item.quantity} onChange={(e) => update(i, { quantity: e.target.value })} />}
            </Field>
            <Button variant="ghost" size="icon" aria-label="Remove material" disabled={items.length === 1} onClick={() => setItems((l) => l.filter((_, j) => j !== i))}><X /></Button>
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={() => setItems((l) => [...l, { variantId: "", quantity: "1" }])}><Plus /> Add material</Button>
      </Card>
      <SubmitButton pendingLabel="Saving…">{bom ? "Save draft" : "Create draft"}</SubmitButton>
    </form>
  );
}

interface Material {
  id: string;
  label: string;
  sku: string;
  plannedQty: number;
  consumedQty: number;
  available: number;
}

export function ConsumeForm({ workOrderId, materials }: { workOrderId: string; materials: Material[] }) {
  const [state, formAction] = useActionState(consumeMaterialsAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  // Quantities are tied to the consumption they were typed against, so a recorded one clears itself.
  const [typed, setTyped] = useState<Record<string, { seen: number; value: string }>>({});
  const valueOf = (m: Material) => {
    const t = typed[m.id];
    return t && t.seen === m.consumedQty ? t.value : "";
  };
  const open = materials.filter((m) => m.consumedQty < m.plannedQty);
  const payload = JSON.stringify({ lines: open.map((m) => ({ materialId: m.id, quantity: valueOf(m).trim() || "0", seen: m.consumedQty })) });
  if (open.length === 0) return <p className="text-sm text-muted-foreground">Every planned material is consumed.</p>;
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <FormAlert state={state} />
      <input type="hidden" name="workOrderId" value={workOrderId} />
      <input type="hidden" name="payload" value={payload} />
      {open.map((m) => {
        const left = m.plannedQty - m.consumedQty;
        return (
          <Field key={m.id} id={`use-${m.id}`} label={`${m.label} (${m.sku})`} hint={`${left} left of the plan · ${m.available} available`} error={errors[m.id]}>
            {(aria) => (
              <span className="flex gap-2">
                <Input {...aria} inputMode="numeric" value={valueOf(m)} placeholder="0" onChange={(e) => setTyped((t) => ({ ...t, [m.id]: { seen: m.consumedQty, value: e.target.value } }))} className="w-28" />
                <Button variant="outline" onClick={() => setTyped((t) => ({ ...t, [m.id]: { seen: m.consumedQty, value: String(left) } }))}>Use {left}</Button>
              </span>
            )}
          </Field>
        );
      })}
      <SubmitButton size="sm" pendingLabel="Recording…">Record consumption</SubmitButton>
    </form>
  );
}

export function CancelWorkOrderForm({ workOrderId, materials }: { workOrderId: string; materials: Pick<Material, "id" | "label" | "sku" | "consumedQty">[] }) {
  const [state, formAction] = useActionState(cancelWorkOrderAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [choice, setChoice] = useState("");
  const consumed = materials.filter((m) => m.consumedQty > 0);
  const [returns, setReturns] = useState<Record<string, string>>({});
  const qty = (m: { id: string; consumedQty: number }) => returns[m.id] ?? String(m.consumedQty);
  if (!open) return <Button size="sm" variant="ghost" className="text-danger" onClick={() => setOpen(true)}>Cancel work order…</Button>;
  const payload = JSON.stringify({ reason, materials: consumed.length ? choice : "", returns: choice === "RETURN" ? consumed.map((m) => ({ materialId: m.id, quantity: qty(m).trim() || "0" })) : [] });
  return (
    <form action={formAction} className="space-y-3 rounded-lg border border-danger/40 p-3" noValidate>
      <FormAlert state={state} />
      <input type="hidden" name="workOrderId" value={workOrderId} />
      <input type="hidden" name="payload" value={payload} />
      <Field id="wo-cancel-reason" label="Reason" error={errors.reason} required>
        {(aria) => <Input {...aria} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {consumed.length ? (
        <>
          <Field id="wo-cancel-materials" label="Materials already consumed" error={errors.materials} required>
            {(aria) => (
              <Select {...aria} value={choice} onChange={(e) => setChoice(e.target.value)}>
                <option value="">Choose…</option>
                <option value="RETURN">Return unused materials to stock</option>
                <option value="KEEP">Keep everything consumed</option>
              </Select>
            )}
          </Field>
          {choice === "RETURN" ? (
            <Table>
              <THead><tr><Th>Material</Th><Th className="text-right">Consumed</Th><Th>Return</Th></tr></THead>
              <TBody>
                {consumed.map((m) => (
                  <Tr key={m.id}>
                    <Td>{m.label}<p className="font-mono text-xs text-muted-foreground">{m.sku}</p>{errors[m.id] ? <p className="text-xs font-medium text-danger">{errors[m.id]}</p> : null}</Td>
                    <Td className="text-right tabular-nums">{m.consumedQty}</Td>
                    <Td><Input aria-label={`Units of ${m.sku} to return`} inputMode="numeric" value={qty(m)} onChange={(e) => setReturns((r) => ({ ...r, [m.id]: e.target.value }))} className="h-9 w-24" /></Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          ) : null}
        </>
      ) : null}
      <p className="text-sm text-muted-foreground">This is final. Returned units enter stock again at the cost they were consumed at.</p>
      <div className="flex flex-wrap gap-2">
        <SubmitButton size="sm" variant="danger" pendingLabel="Cancelling…">Cancel work order</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Keep work order</Button>
      </div>
    </form>
  );
}
