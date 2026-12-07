"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { saveStaffScopeAction } from "./scope-actions";

interface Option {
  id: string;
  name: string;
}

interface Props {
  staffId: string;
  staffName: string;
  value: { assignedOnly: boolean; teamOnly: boolean; warehouseIds: string[]; locationIds: string[] };
  warehouses: Option[];
  locations: Option[];
  /** False until the teams migration is applied. */
  teamsAvailable: boolean;
}

function Choices({ legend, name, options, selected }: { legend: string; name: string; options: Option[]; selected: string[] }) {
  if (options.length === 0 && selected.length === 0) return null;
  // A chosen record that was switched off later stays visible, so saving does not silently widen access.
  const inactive = selected.filter((id) => !options.some((o) => o.id === id)).map((id) => ({ id, name: "Inactive" }));
  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      {[...options, ...inactive].map((o) => (
        <label key={o.id} className="flex items-center gap-2 text-sm">
          <Checkbox name={name} value={o.id} defaultChecked={selected.includes(o.id)} /> {o.name}
        </label>
      ))}
      <p className="text-xs text-muted-foreground">Leave all unticked for no limit.</p>
    </fieldset>
  );
}

export function StaffScopeForm({ staffId, staffName, value, warehouses, locations, teamsAvailable }: Props) {
  const records = value.assignedOnly ? "ASSIGNED" : value.teamOnly ? "TEAM" : "ALL";
  const [state, formAction] = useActionState(saveStaffScopeAction, null);
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="outline" onClick={() => setOpen(true)} aria-label={`Edit limits for ${staffName}`}>Edit limits</Button>;
  return (
    <form action={formAction} className="space-y-4" key={JSON.stringify(value)}>
      <FormAlert state={state} />
      <input type="hidden" name="staffId" value={staffId} />
      <Field id={`records-${staffId}`} label="Orders, leads, tasks and tickets" error={state && !state.ok ? state.fieldErrors?.records : undefined}>
        {(aria) => (
          <Select {...aria} name="records" defaultValue={records}>
            <option value="ALL">All records</option>
            {teamsAvailable || records === "TEAM" ? <option value="TEAM">Only their own and their active teams&apos; records</option> : null}
            <option value="ASSIGNED">Only records assigned to them</option>
          </Select>
        )}
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Choices legend="Warehouses" name="warehouseIds" options={warehouses} selected={value.warehouseIds} />
        <Choices legend="Retail locations" name="locationIds" options={locations} selected={value.locationIds} />
      </div>
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Saving…">Save limits</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
    </form>
  );
}
