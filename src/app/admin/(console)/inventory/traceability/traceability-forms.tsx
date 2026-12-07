"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { echoed } from "@/lib/action-result";
import { assignTraceabilityAction, recordTraceabilityAction, traceabilityRecordAction } from "./actions";

interface VariantOption {
  id: string;
  label: string;
  sku: string;
  mode: "SERIAL" | "BATCH_EXPIRY";
  onHand: number;
  recorded: number;
}

interface RecordFormProps {
  variants: VariantOption[];
  warehouses: { id: string; name: string; isDefault: boolean }[];
  receipts: { variantId: string; id: string; label: string }[];
}

export function RecordForm({ variants, warehouses, receipts }: RecordFormProps) {
  const defaultWarehouse = warehouses.find((w) => w.isDefault);
  const [warehouseId, setWarehouseId] = useState(defaultWarehouse?.id ?? "");
  const [state, formAction] = useActionState(recordTraceabilityAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [variantId, setVariantId] = useState("");
  const variant = variants.find((v) => v.id === variantId);
  const options = receipts.filter((r) => r.variantId === variantId);
  const left = variant ? Math.max(0, variant.onHand - variant.recorded) : 0;
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <input type="hidden" name="variantId" value={variantId} />
      <FormAlert state={state} />
      <Field id="tr-variant" label="Product" error={errors.variantId} hint={variant ? `${variant.onHand} on hand${warehouses.length > 1 ? ` in ${defaultWarehouse?.name ?? "the default warehouse"}` : ""}, ${left} not recorded yet` : undefined} required>
        {(aria) => (
          <Select {...aria} value={variantId} onChange={(e) => setVariantId(e.target.value)}>
            <option value="">Choose a product</option>
            {variants.map((v) => <option key={v.id} value={v.id}>{v.label} ({v.sku})</option>)}
          </Select>
        )}
      </Field>
      {variant ? (
        <>
          {options.length ? (
            <Field id="tr-receipt" label="Goods receipt" error={errors.goodsReceiptId} hint="Optional">
              {(aria) => (
                <Select {...aria} key={`${variantId}-${echoed(state, "goodsReceiptId") ?? ""}`} name="goodsReceiptId" defaultValue={echoed(state, "goodsReceiptId") ?? ""}>
                  <option value="">Not linked</option>
                  {options.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                </Select>
              )}
            </Field>
          ) : null}
          {warehouses.length > 1 ? (
            <Field id="tr-warehouse" label="Warehouse" error={errors.warehouseId} hint="A chosen goods receipt decides the warehouse.">
              {(aria) => (
                <Select {...aria} name="warehouseId" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
                  {defaultWarehouse ? null : <option value="">Default warehouse</option>}
                  {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </Select>
              )}
            </Field>
          ) : null}
          {variant.mode === "SERIAL" ? (
            <Field id="tr-serials" label="Serial / IMEI numbers" error={errors.serials} hint="One per line." required>
              {(aria) => <Textarea {...aria} name="serials" rows={5} className="font-mono" defaultValue={echoed(state, "serials") ?? ""} />}
            </Field>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="tr-batch" label="Batch number" error={errors.batchNo} required={variant.mode === "BATCH_EXPIRY"}>
              {(aria) => <Input {...aria} name="batchNo" maxLength={60} defaultValue={echoed(state, "batchNo") ?? ""} />}
            </Field>
            <Field id="tr-lot" label="Lot number" error={errors.lotNo}>
              {(aria) => <Input {...aria} name="lotNo" maxLength={60} defaultValue={echoed(state, "lotNo") ?? ""} />}
            </Field>
            <Field id="tr-expiry" label="Expiry date" error={errors.expiryDate} required={variant.mode === "BATCH_EXPIRY"}>
              {(aria) => <Input {...aria} type="date" name="expiryDate" defaultValue={echoed(state, "expiryDate") ?? ""} />}
            </Field>
            {variant.mode === "BATCH_EXPIRY" ? (
              <Field id="tr-qty" label="Units" error={errors.quantity} required>
                {(aria) => <Input {...aria} name="quantity" inputMode="numeric" defaultValue={echoed(state, "quantity") ?? ""} />}
              </Field>
            ) : null}
            <Field id="tr-warranty" label="Warranty (months)" error={errors.warrantyMonths}>
              {(aria) => <Input {...aria} name="warrantyMonths" inputMode="numeric" defaultValue={echoed(state, "warrantyMonths") ?? ""} />}
            </Field>
          </div>
          <SubmitButton size="sm" pendingLabel="Recording…">Record units</SubmitButton>
        </>
      ) : null}
    </form>
  );
}

export function AssignForm({ recordId, quantity }: { recordId: string; quantity: number }) {
  const [state, formAction] = useActionState(assignTraceabilityAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  if (state?.ok) return <FormAlert state={state} />;
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <input type="hidden" name="recordId" value={recordId} />
      <FormAlert state={state} />
      <Field id="as-order" label="Order number" error={errors.orderNumber} required>
        {(aria) => <Input {...aria} name="orderNumber" maxLength={40} placeholder="ORD-261129-0001" defaultValue={echoed(state, "orderNumber") ?? ""} />}
      </Field>
      {quantity === 1 ? (
        <input type="hidden" name="quantity" value="1" />
      ) : (
        <Field id="as-qty" label={`Units (of ${quantity})`} error={errors.quantity} required>
          {(aria) => <Input {...aria} name="quantity" inputMode="numeric" defaultValue={echoed(state, "quantity") ?? "1"} />}
        </Field>
      )}
      {quantity === 1 && errors.quantity ? <p className="text-xs font-medium text-danger">{errors.quantity}</p> : null}
      <SubmitButton size="sm" pendingLabel="Linking…">Link to order</SubmitButton>
    </form>
  );
}

export function UnassignButton({ recordId, orderNumber }: { recordId: string; orderNumber: string }) {
  const [state, formAction] = useActionState(traceabilityRecordAction, null);
  const [confirming, setConfirming] = useState(false);
  if (!confirming) return <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>Unlink…</Button>;
  return (
    <form action={formAction} className="max-w-72 space-y-2 rounded-lg border border-border p-3 whitespace-normal">
      <input type="hidden" name="recordId" value={recordId} />
      <input type="hidden" name="op" value="unassign" />
      <p className="text-sm">Unlink from {orderNumber}? The units are then recorded as in stock. Stock levels do not change.</p>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Unlinking…">Unlink record</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>
      </div>
    </form>
  );
}

export function RemoveRecordForm({ recordId }: { recordId: string }) {
  const [state, formAction] = useActionState(traceabilityRecordAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [confirming, setConfirming] = useState(false);
  if (!confirming) return <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirming(true)}>Remove…</Button>;
  return (
    <form action={formAction} className="max-w-72 space-y-2 rounded-lg border border-border p-3 whitespace-normal" noValidate>
      <input type="hidden" name="recordId" value={recordId} />
      <input type="hidden" name="op" value="remove" />
      <Field id={`rm-${recordId}`} label="Reason" error={errors.reason} hint="The record is deleted. Stock levels do not change." required>
        {(aria) => <Input {...aria} name="reason" maxLength={200} defaultValue={echoed(state, "reason") ?? ""} />}
      </Field>
      {state && !state.ok && !errors.reason ? <FormAlert state={state} /> : null}
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="danger" pendingLabel="Removing…">Remove record</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>
      </div>
    </form>
  );
}
