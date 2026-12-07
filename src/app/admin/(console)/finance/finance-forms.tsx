"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { EXPENSE_METHOD_LABEL, EXPENSE_METHODS } from "@/modules/finance/rules";
import { recordExpenseAction, saveExpenseCategoryAction, setExpenseCategoryActiveAction, voidExpenseAction } from "./actions";

export function ExpenseForm({ categories, locations, locationRequired, today }: { categories: { id: string; name: string }[]; locations: { id: string; name: string }[]; locationRequired: boolean; today: string }) {
  const [state, formAction] = useActionState(recordExpenseAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" noValidate>
      <Field id="exp-category" label="Category" error={errors.categoryId} required>
        {(aria) => (
          <Select {...aria} key={echoed(state, "categoryId") ?? "none"} name="categoryId" defaultValue={echoed(state, "categoryId") ?? ""}>
            <option value="">Choose…</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        )}
      </Field>
      <Field id="exp-amount" label="Amount (৳)" error={errors.amount} required>
        {(aria) => <Input {...aria} name="amount" inputMode="decimal" maxLength={20} defaultValue={echoed(state, "amount") ?? ""} />}
      </Field>
      <Field id="exp-method" label="Paid by" error={errors.method} required>
        {(aria) => (
          <Select {...aria} key={echoed(state, "method") ?? "none"} name="method" defaultValue={echoed(state, "method") ?? "CASH"}>
            {EXPENSE_METHODS.map((m) => <option key={m} value={m}>{EXPENSE_METHOD_LABEL[m]}</option>)}
          </Select>
        )}
      </Field>
      <Field id="exp-date" label="Date spent" error={errors.spentOn} required>
        {(aria) => <Input {...aria} type="date" name="spentOn" max={today} defaultValue={echoed(state, "spentOn") ?? today} />}
      </Field>
      {locations.length > 0 ? (
        <Field id="exp-location" label={locationRequired ? "Branch" : "Branch (optional)"} error={errors.locationId} required={locationRequired}>
          {(aria) => (
            <Select {...aria} key={echoed(state, "locationId") ?? "none"} name="locationId" defaultValue={echoed(state, "locationId") ?? ""}>
              <option value="">{locationRequired ? "Choose…" : "No branch"}</option>
              {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </Select>
          )}
        </Field>
      ) : null}
      <Field id="exp-payee" label="Paid to (optional)" error={errors.payee}>
        {(aria) => <Input {...aria} name="payee" maxLength={120} defaultValue={echoed(state, "payee") ?? ""} />}
      </Field>
      <Field id="exp-reference" label="Receipt or reference (optional)" error={errors.reference}>
        {(aria) => <Input {...aria} name="reference" maxLength={120} defaultValue={echoed(state, "reference") ?? ""} />}
      </Field>
      <Field id="exp-note" label="Note (optional)" error={errors.note} className="sm:col-span-2">
        {(aria) => <Input {...aria} name="note" maxLength={500} defaultValue={echoed(state, "note") ?? ""} />}
      </Field>
      <div className="space-y-3 sm:col-span-2 xl:col-span-4">
        <FormAlert state={state} />
        <SubmitButton size="sm" pendingLabel="Recording…">Record expense</SubmitButton>
      </div>
    </form>
  );
}

export function VoidExpenseForm({ expenseId, number }: { expenseId: string; number: string }) {
  const [state, formAction] = useActionState(voidExpenseAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" className="text-danger" onClick={() => setOpen(true)}>Void<span className="sr-only"> {number}</span></Button>;
  return (
    <form action={formAction} className="min-w-56 space-y-2 rounded-lg border border-danger/40 p-3 text-left" noValidate>
      <input type="hidden" name="expenseId" value={expenseId} />
      <p className="text-sm">Void {number}? This is final. The entry stays in the register and leaves every total.</p>
      <Field id={`void-${expenseId}`} label="Reason" error={errors.reason} required>
        {(aria) => <Input {...aria} name="reason" maxLength={300} defaultValue={echoed(state, "reason") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="danger" pendingLabel="Voiding…">Void expense</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Keep</Button>
      </div>
    </form>
  );
}

export function CategoryForm({ category }: { category?: { id: string; name: string } }) {
  const [state, formAction] = useActionState(saveExpenseCategoryAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const id = category ? `cat-${category.id}` : "cat-new";
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-2" noValidate>
      {category ? <input type="hidden" name="categoryId" value={category.id} /> : null}
      <Field id={id} label={category ? "Category name" : "New category"} error={errors.name} required className="min-w-48">
        {(aria) => <Input {...aria} name="name" maxLength={60} defaultValue={echoed(state, "name") ?? category?.name ?? ""} />}
      </Field>
      <SubmitButton variant={category ? "outline" : "primary"} pendingLabel="Saving…">{category ? "Rename" : "Add category"}</SubmitButton>
      <div className="w-full"><FormAlert state={state} /></div>
    </form>
  );
}

export function CategoryActiveForm({ categoryId, name, isActive }: { categoryId: string; name: string; isActive: boolean }) {
  const [state, formAction] = useActionState(setExpenseCategoryActiveAction, null);
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="categoryId" value={categoryId} />
      <input type="hidden" name="active" value={isActive ? "0" : "1"} />
      <SubmitButton size="sm" variant="ghost" pendingLabel="Saving…">{isActive ? "Deactivate" : "Activate"}<span className="sr-only"> {name}</span></SubmitButton>
      {state && !state.ok ? <FormAlert state={state} /> : null}
    </form>
  );
}
