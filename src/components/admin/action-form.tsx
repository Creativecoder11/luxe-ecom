"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import type { ActionResult } from "@/lib/action-result";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { cn } from "@/lib/utils/cn";

/** Serializable field description, so server components can declare small forms. */
export type ActionField =
  | { kind: "hidden"; name: string; value: string }
  | { kind: "text" | "email" | "tel" | "number" | "datetime-local"; name: string; label: string; defaultValue?: string; placeholder?: string; hint?: string; required?: boolean; wide?: boolean }
  | { kind: "textarea"; name: string; label: string; defaultValue?: string; placeholder?: string; hint?: string; required?: boolean; rows?: number; wide?: boolean }
  | { kind: "select"; name: string; label: string; options: { value: string; label: string }[]; defaultValue?: string; hint?: string; required?: boolean; wide?: boolean; showWhen?: { field: string; values: string[] } }
  | { kind: "checkbox"; name: string; label: string; defaultChecked?: boolean; wide?: boolean };

type ServerAction = (prev: ActionResult | null, form: FormData) => Promise<ActionResult>;

interface Props {
  action: ServerAction;
  fields: ActionField[];
  submitLabel: string;
  pendingLabel?: string;
  /** Lay fields out in two columns from the sm breakpoint. */
  columns?: 1 | 2;
  /** Collapsed behind a button until opened. */
  collapsedLabel?: string;
  /** Extra submit buttons that send `name=value` (e.g. op=approve). */
  submitName?: string;
  submitValue?: string;
  variant?: "primary" | "outline" | "danger";
  className?: string;
}

/** Small server-action form with field errors, echoed values and a reset after success. */
export function ActionForm({ action, fields, submitLabel, pendingLabel, columns = 1, collapsedLabel, submitName, submitValue, variant = "primary", className }: Props) {
  const [state, formAction] = useActionState(action, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(!collapsedLabel);
  const formRef = useRef<HTMLFormElement>(null);
  // Several of these forms can be on one page: ids must not collide, or labels point at the wrong form.
  const uid = useId();
  const [selects, setSelects] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.filter((f) => f.kind === "select").map((f) => [f.name, (f as { defaultValue?: string }).defaultValue ?? ""])),
  );

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  if (!open) {
    return (
      <div className={className}>
        {state?.ok ? <FormAlert state={state} /> : null}
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{collapsedLabel}</Button>
      </div>
    );
  }

  return (
    <form ref={formRef} action={formAction} className={cn("space-y-3", className)} noValidate>
      <FormAlert state={state} />
      <div className={cn("grid gap-3", columns === 2 && "sm:grid-cols-2")}>
        {fields.map((f) => {
          if (f.kind === "hidden") return <input key={f.name} type="hidden" name={f.name} value={f.value} />;
          const wide = "wide" in f && f.wide ? "sm:col-span-2" : undefined;
          const id = `af-${uid}-${f.name}`;
          if (f.kind === "checkbox") {
            return (
              <label key={f.name} className={cn("flex items-center gap-2 text-sm", wide)}>
                <Checkbox name={f.name} defaultChecked={f.defaultChecked} /> {f.label}
              </label>
            );
          }
          if (f.kind === "select") {
            if (f.showWhen && !f.showWhen.values.includes(selects[f.showWhen.field] ?? "")) return null;
            return (
              <Field key={f.name} id={id} label={f.label} hint={f.hint} error={errors[f.name]} required={f.required} className={wide}>
                {(aria) => (
                  <Select {...aria} name={f.name} value={selects[f.name] ?? ""} onChange={(e) => setSelects((s) => ({ ...s, [f.name]: e.target.value }))}>
                    {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </Select>
                )}
              </Field>
            );
          }
          const value = echoed(state, f.name) ?? f.defaultValue ?? "";
          return (
            <Field key={`${f.name}-${state?.ok ? "ok" : "x"}`} id={id} label={f.label} hint={f.hint} error={errors[f.name]} required={f.required} className={wide}>
              {(aria) =>
                f.kind === "textarea" ? (
                  <Textarea {...aria} name={f.name} rows={f.rows ?? 3} defaultValue={value} placeholder={f.placeholder} />
                ) : (
                  <Input {...aria} name={f.name} type={f.kind} defaultValue={value} placeholder={f.placeholder} />
                )
              }
            </Field>
          );
        })}
      </div>
      <div className="flex gap-2">
        <SubmitButton size="sm" variant={variant} name={submitName} value={submitValue} pendingLabel={pendingLabel ?? "Saving…"}>{submitLabel}</SubmitButton>
        {collapsedLabel ? <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button> : null}
      </div>
    </form>
  );
}
