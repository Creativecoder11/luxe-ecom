"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { Alert, Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { formatMoney, parseMajorToMinor } from "@/lib/money";
import { createBillAction, recordSupplierPaymentAction, voidBillAction } from "./actions";

interface BillablePo {
  id: string;
  number: string;
  supplierId: string;
  receivedMinor: number;
  billedMinor: number;
}

export function NewBillForm({ suppliers, purchaseOrders, today }: { suppliers: { id: string; name: string }[]; purchaseOrders: BillablePo[]; today: string }) {
  const [state, formAction] = useActionState(createBillAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [f, setF] = useState({ supplierId: "", purchaseOrderId: "", supplierRef: "", billDate: today, dueDate: "", amount: "", note: "" });
  const [accept, setAccept] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [k]: e.target.value }));
  const options = purchaseOrders.filter((p) => p.supplierId === f.supplierId);
  const po = options.find((p) => p.id === f.purchaseOrderId);
  const amount = parseMajorToMinor(f.amount);
  const difference = po && amount !== null ? po.billedMinor + amount - po.receivedMinor : null;

  return (
    <form action={formAction} className="space-y-6" noValidate>
      <input type="hidden" name="payload" value={JSON.stringify({ ...f, acceptDifference: accept && difference !== null && difference > 0 })} />
      <FormAlert state={state} />
      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        <Field id="bill-supplier" label="Supplier" error={errors.supplierId} required>
          {(aria) => (
            <Select {...aria} value={f.supplierId} onChange={(e) => setF((v) => ({ ...v, supplierId: e.target.value, purchaseOrderId: "" }))}>
              <option value="">Choose a supplier</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          )}
        </Field>
        <Field id="bill-ref" label="Supplier's bill number" error={errors.supplierRef} required>
          {(aria) => <Input {...aria} maxLength={80} value={f.supplierRef} onChange={set("supplierRef")} />}
        </Field>
        <Field id="bill-date" label="Bill date" error={errors.billDate} required>
          {(aria) => <Input {...aria} type="date" max={today} value={f.billDate} onChange={set("billDate")} />}
        </Field>
        <Field id="bill-due" label="Due date" error={errors.dueDate} hint="Leave empty when it is due on the bill date.">
          {(aria) => <Input {...aria} type="date" min={f.billDate} value={f.dueDate} onChange={set("dueDate")} />}
        </Field>
        <Field id="bill-amount" label="Amount (৳)" error={errors.amount} required>
          {(aria) => <Input {...aria} inputMode="decimal" value={f.amount} onChange={set("amount")} />}
        </Field>
        <Field id="bill-po" label="Purchase order" error={errors.purchaseOrderId} hint="Only orders with goods received are listed.">
          {(aria) => (
            <Select {...aria} value={f.purchaseOrderId} onChange={set("purchaseOrderId")} disabled={!f.supplierId}>
              <option value="">Not linked to an order</option>
              {options.map((p) => <option key={p.id} value={p.id}>{p.number} · received {formatMoney(p.receivedMinor)}</option>)}
            </Select>
          )}
        </Field>
        <Field id="bill-note" label="Note" error={errors.note} className="sm:col-span-2">
          {(aria) => <Textarea {...aria} rows={2} maxLength={500} value={f.note} onChange={set("note")} />}
        </Field>
      </Card>
      {po ? (
        <Card className="p-5">
          <h2 className="font-semibold">Compare with {po.number}</h2>
          <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
            <div><dt className="text-muted-foreground">Goods received</dt><dd className="font-medium tabular-nums">{formatMoney(po.receivedMinor)}</dd></div>
            <div><dt className="text-muted-foreground">Already billed</dt><dd className="font-medium tabular-nums">{formatMoney(po.billedMinor)}</dd></div>
            <div><dt className="text-muted-foreground">Difference after this bill</dt><dd className="font-medium tabular-nums">{difference === null ? "—" : formatMoney(difference)}</dd></div>
          </dl>
          {difference !== null && difference > 0 ? (
            <div className="mt-4 space-y-3">
              <Alert tone="warning">This bill is {formatMoney(difference)} more than the goods received. Explain why in the note.</Alert>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={accept} onChange={(e) => setAccept(e.target.checked)} /> Accept the difference
              </label>
              {errors.acceptDifference ? <p className="text-xs font-medium text-danger">{errors.acceptDifference}</p> : null}
            </div>
          ) : null}
        </Card>
      ) : null}
      <SubmitButton pendingLabel="Saving…">Record bill</SubmitButton>
    </form>
  );
}

export function SupplierPaymentForm({ billId, balance, today, idempotencyKey }: { billId: string; balance: string; today: string; idempotencyKey: string }) {
  const [state, formAction] = useActionState(recordSupplierPaymentAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <input type="hidden" name="billId" value={billId} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <FormAlert state={state} />
      <Field id="pay-amount" label="Amount (৳)" error={errors.amount} hint={`Balance ${balance}`} required>
        {(aria) => <Input {...aria} name="amount" inputMode="decimal" defaultValue={echoed(state, "amount") ?? ""} />}
      </Field>
      <Field id="pay-method" label="Paid by" error={errors.method} required>
        {(aria) => (
          <Select {...aria} key={echoed(state, "method") ?? "BANK"} name="method" defaultValue={echoed(state, "method") ?? "BANK"}>
            <option value="BANK">Bank transfer</option>
            <option value="CASH">Cash</option>
          </Select>
        )}
      </Field>
      <Field id="pay-date" label="Payment date" error={errors.paidOn} required>
        {(aria) => <Input {...aria} type="date" name="paidOn" max={today} defaultValue={echoed(state, "paidOn") ?? today} />}
      </Field>
      <Field id="pay-ref" label="Reference" error={errors.reference} hint="Cheque, transfer or voucher number.">
        {(aria) => <Input {...aria} name="reference" maxLength={120} defaultValue={echoed(state, "reference") ?? ""} />}
      </Field>
      <p className="text-xs text-muted-foreground">A recorded payment cannot be changed or deleted.</p>
      <SubmitButton size="sm" pendingLabel="Saving…">Record payment</SubmitButton>
    </form>
  );
}

export function VoidBillForm({ billId }: { billId: string }) {
  const [state, formAction] = useActionState(voidBillAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" className="text-danger" onClick={() => setOpen(true)}>Void bill</Button>;
  return (
    <form action={formAction} className="space-y-2 rounded-lg border border-danger/40 p-3">
      <input type="hidden" name="billId" value={billId} />
      <Field id="void-bill-reason" label="Reason" error={errors.reason} hint="Voiding is final. The bill is kept for history." required>
        {(aria) => <Input {...aria} name="reason" maxLength={300} defaultValue={echoed(state, "reason") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="outline" className="text-danger" pendingLabel="Voiding…">Void bill</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Keep</Button>
      </div>
    </form>
  );
}
