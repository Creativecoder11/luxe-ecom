"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { echoed } from "@/lib/action-result";
import { addressAction, saveAddressAction } from "./actions";

interface AddressValues {
  id: string;
  label: string;
  recipientName: string;
  phone: string;
  district: string;
  upazila: string;
  area: string;
  addressLine: string;
  postcode: string;
  isDefault: boolean;
}

interface FormProps {
  districts: { division: string; options: { code: string; name: string }[] }[];
  address: AddressValues | null;
  prefill: { recipientName: string; phone: string };
}

export function AddressForm({ districts, address, prefill }: FormProps) {
  const [state, formAction] = useActionState(saveAddressAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const value = (key: Exclude<keyof AddressValues, "id" | "isDefault">) =>
    echoed(state, key) ?? (address ? address[key] : key === "recipientName" || key === "phone" ? prefill[key] : "");
  return (
    <form action={formAction} className="space-y-4" noValidate>
      {address ? <input type="hidden" name="addressId" value={address.id} /> : null}
      <FormAlert state={state} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="addr-label" label="Label" hint="Optional, e.g. Home or Office" error={errors.label}>
          {(aria) => <Input {...aria} name="label" maxLength={40} defaultValue={value("label")} />}
        </Field>
        <Field id="addr-name" label="Recipient's name" error={errors.recipientName} required>
          {(aria) => <Input {...aria} name="recipientName" autoComplete="name" defaultValue={value("recipientName")} />}
        </Field>
        <Field id="addr-phone" label="Mobile number" error={errors.phone} required>
          {(aria) => <Input {...aria} name="phone" type="tel" inputMode="tel" autoComplete="tel" defaultValue={value("phone")} />}
        </Field>
        <Field id="addr-district" label="District" error={errors.district} required>
          {(aria) => (
            <Select {...aria} key={value("district")} name="district" defaultValue={value("district")}>
              <option value="">Choose a district</option>
              {districts.map((group) => (
                <optgroup key={group.division} label={`${group.division} division`}>
                  {group.options.map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}
                </optgroup>
              ))}
            </Select>
          )}
        </Field>
        <Field id="addr-upazila" label="Upazila / thana" error={errors.upazila} required>
          {(aria) => <Input {...aria} name="upazila" defaultValue={value("upazila")} />}
        </Field>
        <Field id="addr-area" label="Area" hint="Optional" error={errors.area}>
          {(aria) => <Input {...aria} name="area" defaultValue={value("area")} />}
        </Field>
        <Field id="addr-line" label="House, road and landmark" error={errors.addressLine} required>
          {(aria) => <Input {...aria} name="addressLine" autoComplete="street-address" defaultValue={value("addressLine")} />}
        </Field>
        <Field id="addr-postcode" label="Postcode" hint="Optional" error={errors.postcode}>
          {(aria) => <Input {...aria} name="postcode" inputMode="numeric" autoComplete="postal-code" defaultValue={value("postcode")} />}
        </Field>
      </div>
      {address?.isDefault ? null : (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox key={echoed(state, "isDefault") ?? "off"} name="isDefault" defaultChecked={echoed(state, "isDefault") === "on"} /> Use as my default address
        </label>
      )}
      <SubmitButton pendingLabel="Saving…">{address ? "Save address" : "Add address"}</SubmitButton>
    </form>
  );
}

export function SetDefaultButton({ addressId }: { addressId: string }) {
  const [state, formAction] = useActionState(addressAction, null);
  return (
    <form action={formAction}>
      <input type="hidden" name="addressId" value={addressId} />
      <input type="hidden" name="op" value="default" />
      <SubmitButton size="sm" variant="ghost" pendingLabel="Saving…">Make default</SubmitButton>
      {state && !state.ok ? <FormAlert state={state} /> : null}
    </form>
  );
}

export function DeleteAddressButton({ addressId }: { addressId: string }) {
  const [state, formAction] = useActionState(addressAction, null);
  const [confirming, setConfirming] = useState(false);
  if (!confirming) return <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirming(true)}>Delete…</Button>;
  return (
    <form action={formAction} className="w-full space-y-2 rounded-lg border border-border p-3">
      <input type="hidden" name="addressId" value={addressId} />
      <input type="hidden" name="op" value="delete" />
      <p className="text-sm">Delete this address? Past orders are not affected.</p>
      {state && !state.ok ? <FormAlert state={state} /> : null}
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="danger" pendingLabel="Deleting…">Delete address</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Keep address</Button>
      </div>
    </form>
  );
}
