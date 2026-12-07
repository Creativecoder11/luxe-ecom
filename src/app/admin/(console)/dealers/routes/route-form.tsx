"use client";

import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { WEEKDAYS } from "@/modules/distribution/rules";
import { saveRouteAction } from "../actions";

interface Option {
  id: string;
  label: string;
}

export interface RouteValue {
  id: string | null;
  code: string;
  name: string;
  salesRepId: string;
  weekdays: number[];
  isActive: boolean;
  dealerIds: string[];
}

/** Route with its weekdays and dealers in visiting order. */
export function RouteForm({ value, dealers, reps }: { value: RouteValue; dealers: Option[]; reps: Option[] }) {
  const [state, formAction] = useActionState(saveRouteAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [code, setCode] = useState(value.code);
  const [name, setName] = useState(value.name);
  const [salesRepId, setSalesRepId] = useState(value.salesRepId);
  const [weekdays, setWeekdays] = useState(value.weekdays);
  const [isActive, setIsActive] = useState(value.isActive);
  const [stops, setStops] = useState(value.dealerIds);
  const [adding, setAdding] = useState("");
  const label = (id: string) => dealers.find((d) => d.id === id)?.label ?? "Suspended dealer";
  const move = (from: number, to: number) =>
    setStops((list) => {
      const next = [...list];
      const [item] = next.splice(from, 1);
      if (item !== undefined) next.splice(to, 0, item);
      return next;
    });

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <input type="hidden" name="routeId" value={value.id ?? ""} />
      <input type="hidden" name="payload" value={JSON.stringify({ code, name, salesRepId, weekdays, isActive, dealerIds: stops })} />
      <FormAlert state={state} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id="rt-code" label="Code" error={errors.code} required>
          {(aria) => <Input {...aria} maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} />}
        </Field>
        <Field id="rt-name" label="Name" error={errors.name} required>
          {(aria) => <Input {...aria} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        {reps.length ? (
          <Field id="rt-rep" label="Sales rep" error={errors.salesRepId}>
            {(aria) => (
              <Select {...aria} value={salesRepId} onChange={(e) => setSalesRepId(e.target.value)}>
                <option value="">None</option>
                {salesRepId && !reps.some((r) => r.id === salesRepId) ? <option value={salesRepId}>Current rep (inactive)</option> : null}
                {reps.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
              </Select>
            )}
          </Field>
        ) : null}
        <label className="flex items-center gap-2 self-end py-2 text-sm"><Checkbox checked={isActive} onChange={(e) => setIsActive(e.target.checked)} /> Active</label>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium">Days</legend>
        <div className="flex flex-wrap gap-3">
          {WEEKDAYS.map((d) => (
            <label key={d.value} className="flex items-center gap-2 text-sm">
              <Checkbox checked={weekdays.includes(d.value)} onChange={(e) => setWeekdays((list) => (e.target.checked ? [...list, d.value] : list.filter((x) => x !== d.value)))} /> {d.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="space-y-2">
        <p className="text-sm font-medium">Dealers in visiting order</p>
        {errors.dealerIds ? <p className="text-xs font-medium text-danger">{errors.dealerIds}</p> : null}
        {stops.length === 0 ? <p className="text-sm text-muted-foreground">No dealers yet.</p> : null}
        <ol className="space-y-1">
          {stops.map((id, i) => (
            <li key={id} className="flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm">
              <span className="w-6 tabular-nums text-muted-foreground">{i + 1}.</span>
              <span className="min-w-0 flex-1 truncate">{label(id)}</span>
              <Button variant="ghost" size="icon-sm" aria-label={`Move ${label(id)} up`} disabled={i === 0} onClick={() => move(i, i - 1)}><ArrowUp /></Button>
              <Button variant="ghost" size="icon-sm" aria-label={`Move ${label(id)} down`} disabled={i === stops.length - 1} onClick={() => move(i, i + 1)}><ArrowDown /></Button>
              <Button variant="ghost" size="icon-sm" aria-label={`Remove ${label(id)}`} onClick={() => setStops((list) => list.filter((x) => x !== id))}><X /></Button>
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-end gap-2">
          <Field id="rt-add" label="Add a dealer" className="min-w-0 flex-1">
            {(aria) => (
              <Select {...aria} value={adding} onChange={(e) => setAdding(e.target.value)}>
                <option value="">Choose a dealer</option>
                {dealers.filter((d) => !stops.includes(d.id)).map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </Select>
            )}
          </Field>
          <Button variant="outline" disabled={!adding} onClick={() => { setStops((list) => [...list, adding]); setAdding(""); }}>Add dealer</Button>
        </div>
      </div>
      <SubmitButton pendingLabel="Saving…">Save route</SubmitButton>
    </form>
  );
}
