"use client";

import { useActionState } from "react";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { echoed } from "@/lib/action-result";
import { saveBusinessIdentityAction, saveCommerceSettingsAction,saveOperationsSettingsAction, saveTaxClassAction } from "./actions";

export interface SettingsValue {
  pricesIncludeTax: boolean;
  vatRegistrationNumber: string;
  codEnabled: boolean;
  codMaxOrder: string;
  guestCheckoutEnabled: boolean;
  lowStockThreshold: string;
}

export function CommerceSettingsForm({ value, canEdit }: { value: SettingsValue; canEdit: boolean }) {
  const [state, formAction] = useActionState(saveCommerceSettingsAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="space-y-5" noValidate>
      <FormAlert state={state} />
      <fieldset disabled={!canEdit} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="pricesIncludeTax" label="Catalog prices" hint="How the prices you enter on products relate to VAT.">
            {(aria) => (
              <Select {...aria} name="pricesIncludeTax" defaultValue={value.pricesIncludeTax ? "inclusive" : "exclusive"}>
                <option value="inclusive">Include VAT (VAT shown as included)</option>
                <option value="exclusive">Exclude VAT (VAT added at checkout)</option>
              </Select>
            )}
          </Field>
          <Field id="vatRegistrationNumber" label="VAT registration number (BIN)" hint="Printed on invoices. Optional." error={errors.vatRegistrationNumber}>
            {(aria) => <Input {...aria} name="vatRegistrationNumber" defaultValue={echoed(state, "vatRegistrationNumber") ?? value.vatRegistrationNumber} />}
          </Field>
        </div>
        <div className="space-y-3 rounded-lg border border-border p-4">
          <label className="flex items-start gap-2.5 text-sm">
            <Checkbox name="codEnabled" defaultChecked={value.codEnabled} className="mt-0.5" />
            <span>
              <span className="font-medium">Cash on Delivery</span>
              <span className="block text-muted-foreground">Available across Bangladesh. Turn off or add a fee for specific delivery zones.</span>
            </span>
          </label>
          <Field id="codMaxOrder" label="Maximum COD order (৳)" hint="Optional limit per order." error={errors.codMaxOrder} className="sm:w-72">
            {(aria) => <Input {...aria} name="codMaxOrder" inputMode="decimal" defaultValue={echoed(state, "codMaxOrder") ?? value.codMaxOrder} />}
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex items-start gap-2.5 text-sm">
            <Checkbox name="guestCheckoutEnabled" defaultChecked={value.guestCheckoutEnabled} className="mt-0.5" />
            <span>
              <span className="font-medium">Guest checkout</span>
              <span className="block text-muted-foreground">Customers can order without an account (mobile number required).</span>
            </span>
          </label>
          <Field id="lowStockThreshold" label="Default low-stock level" hint="Variants at or below this many available units are flagged." error={errors.lowStockThreshold}>
            {(aria) => <Input {...aria} name="lowStockThreshold" inputMode="numeric" defaultValue={echoed(state, "lowStockThreshold") ?? value.lowStockThreshold} />}
          </Field>
        </div>
        {canEdit ? <SubmitButton pendingLabel="Saving…">Save settings</SubmitButton> : null}
      </fieldset>
    </form>
  );
}

export function BusinessIdentityForm({ value, canEdit }: { value: { storeName: string; legalName: string; supportEmail: string; supportPhone: string; returnWindowDays: string }; canEdit: boolean }) {
  const [state, formAction] = useActionState(saveBusinessIdentityAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="space-y-5" noValidate>
      <FormAlert state={state} />
      <fieldset disabled={!canEdit} className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="storeName" label="Store name" hint="Invoices, packing slips and messages." error={errors.storeName} required>
            {(aria) => <Input {...aria} name="storeName" maxLength={80} defaultValue={echoed(state, "storeName") ?? value.storeName} />}
          </Field>
          <Field id="legalName" label="Legal name" hint="Registered business name. Optional." error={errors.legalName}>
            {(aria) => <Input {...aria} name="legalName" maxLength={160} defaultValue={echoed(state, "legalName") ?? value.legalName} />}
          </Field>
          <Field id="supportEmail" label="Support email" error={errors.supportEmail}>
            {(aria) => <Input {...aria} name="supportEmail" type="email" defaultValue={echoed(state, "supportEmail") ?? value.supportEmail} />}
          </Field>
          <Field id="supportPhone" label="Support phone" error={errors.supportPhone}>
            {(aria) => <Input {...aria} name="supportPhone" inputMode="tel" maxLength={30} defaultValue={echoed(state, "supportPhone") ?? value.supportPhone} />}
          </Field>
          <Field id="returnWindowDays" label="Return window (days after delivery)" hint="How long customers can request a return. 0 switches it off." error={errors.returnWindowDays}>
            {(aria) => <Input {...aria} name="returnWindowDays" inputMode="numeric" defaultValue={echoed(state, "returnWindowDays") ?? value.returnWindowDays} />}
          </Field>
        </div>
        {canEdit ? <SubmitButton pendingLabel="Saving…">Save business details</SubmitButton> : null}
      </fieldset>
    </form>
  );
}

export function OperationsSettingsForm({ value, canEdit }: { value: { stuckShipmentDays: string; reservationExpiryEnabled: boolean; reservationExpiryHours: string }; canEdit: boolean }) {
  const [state, formAction] = useActionState(saveOperationsSettingsAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="space-y-5" noValidate>
      <FormAlert state={state} />
      <fieldset disabled={!canEdit} className="space-y-5">
        <Field id="stuckShipmentDays" label="Flag shipments without an update after (days)" hint="Opens a review item on the exceptions list. Nothing is cancelled." error={errors.stuckShipmentDays} className="sm:w-72">
          {(aria) => <Input {...aria} name="stuckShipmentDays" inputMode="numeric" defaultValue={echoed(state, "stuckShipmentDays") ?? value.stuckShipmentDays} />}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex items-start gap-2.5 text-sm">
            <Checkbox name="reservationExpiryEnabled" defaultChecked={value.reservationExpiryEnabled} className="mt-0.5" />
            <span>
              <span className="font-medium">Release stock of unconfirmed orders</span>
              <span className="block text-muted-foreground">Off by default. Reserved stock goes back to available; the order is kept and must be re-reserved before it can be confirmed.</span>
            </span>
          </label>
          <Field id="reservationExpiryHours" label="Release after (hours)" error={errors.reservationExpiryHours}>
            {(aria) => <Input {...aria} name="reservationExpiryHours" inputMode="numeric" defaultValue={echoed(state, "reservationExpiryHours") ?? value.reservationExpiryHours} />}
          </Field>
        </div>
        {canEdit ? <SubmitButton pendingLabel="Saving…">Save</SubmitButton> : null}
      </fieldset>
    </form>
  );
}

export function TaxClassForm({ value }: { value: { id?: string; name: string; code: string; ratePercent: string; isDefault: boolean } }) {
  const [state, formAction] = useActionState(saveTaxClassAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="grid items-end gap-3 sm:grid-cols-[1fr_8rem_6rem_auto_auto]" noValidate key={value.id ?? "new"}>
      {value.id ? <input type="hidden" name="taxClassId" value={value.id} /> : null}
      <Field id={`tc-name-${value.id ?? "new"}`} label="Name" error={errors.name}>
        {(aria) => <Input {...aria} name="name" defaultValue={echoed(state, "name") ?? value.name} className="h-9" />}
      </Field>
      <Field id={`tc-code-${value.id ?? "new"}`} label="Code" error={errors.code}>
        {(aria) => <Input {...aria} name="code" defaultValue={echoed(state, "code") ?? value.code} className="h-9" />}
      </Field>
      <Field id={`tc-rate-${value.id ?? "new"}`} label="Rate %" error={errors.ratePercent}>
        {(aria) => <Input {...aria} name="ratePercent" inputMode="decimal" defaultValue={echoed(state, "ratePercent") ?? value.ratePercent} className="h-9" />}
      </Field>
      <label className="flex h-9 items-center gap-2 text-sm">
        <Checkbox name="isDefault" defaultChecked={value.isDefault} /> Default
      </label>
      <SubmitButton size="sm" variant="outline">{value.id ? "Save" : "Add"}</SubmitButton>
      <div className="sm:col-span-5">
        <FormAlert state={state} />
      </div>
    </form>
  );
}
