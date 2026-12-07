"use client";

import { useActionState, useState } from "react";
import type { ActionResult, FormValues } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { cn } from "@/lib/utils/cn";

/** Serializable field description, so server components can declare forms with dates and a confirmation. */
export type RecordField =
  | { kind: "hidden"; name: string; value: string }
  | { kind: "text" | "email" | "tel" | "date" | "time"; name: string; label: string; defaultValue?: string; hint?: string; required?: boolean; wide?: boolean; placeholder?: string; min?: string; max?: string; maxLength?: number; inputMode?: "numeric" | "decimal" }
  | { kind: "textarea"; name: string; label: string; defaultValue?: string; hint?: string; required?: boolean; wide?: boolean; rows?: number; maxLength?: number }
  | { kind: "select"; name: string; label: string; options: { value: string; label: string }[]; defaultValue?: string; hint?: string; required?: boolean; wide?: boolean }
  | { kind: "checkbox"; name: string; label: string; defaultChecked?: boolean; wide?: boolean };

type ServerAction = (prev: ActionResult | null, form: FormData) => Promise<ActionResult>;

interface Props {
  action: ServerAction;
  fields: RecordField[];
  submitLabel: string;
  pendingLabel?: string;
  /** Makes control ids unique on the page. */
  idPrefix: string;
  columns?: 1 | 2 | 3;
  /** Collapsed behind a button until opened; closes again after success. */
  collapsedLabel?: string;
  /** Asks before submitting: the text says what will happen. */
  confirm?: string;
  variant?: "primary" | "outline" | "danger";
  className?: string;
}

interface State {
  result: ActionResult;
  attempt: number;
  successes: number;
}

function echo(values: FormValues | undefined, name: string): string | undefined {
  const value = values?.[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Server-action form with dates, unique ids, echoed values and an optional confirmation step. */
export function RecordForm({ action, fields, submitLabel, pendingLabel = "Saving…", idPrefix, columns = 1, collapsedLabel, confirm, variant = "primary", className }: Props) {
  const [state, formAction] = useActionState(async (prev: State | null, form: FormData): Promise<State> => {
    const result = await action(prev?.result ?? null, form);
    return { result, attempt: (prev?.attempt ?? 0) + 1, successes: (prev?.successes ?? 0) + (result.ok ? 1 : 0) };
  }, null);
  const attempt = state?.attempt ?? 0;
  const successes = state?.successes ?? 0;
  const result = state?.result ?? null;
  const errors = result && !result.ok ? (result.fieldErrors ?? {}) : {};
  const values = result && !result.ok ? result.values : undefined;
  const [openAt, setOpenAt] = useState<number | null>(null);
  const [confirmAt, setConfirmAt] = useState<number | null>(null);

  if (collapsedLabel && openAt !== successes) {
    return (
      <div className={cn("space-y-2", className)}>
        {result?.ok ? <FormAlert state={result} /> : null}
        <Button size="sm" variant={variant === "danger" ? "ghost" : "outline"} className={variant === "danger" ? "text-danger" : undefined} onClick={() => setOpenAt(successes)}>{collapsedLabel}</Button>
      </div>
    );
  }

  const confirming = Boolean(confirm) && confirmAt === attempt;
  return (
    <form action={formAction} className={cn("space-y-3", className)} noValidate>
      <FormAlert state={result} />
      <div key={attempt} className={cn("grid gap-3", columns === 2 && "sm:grid-cols-2", columns === 3 && "sm:grid-cols-2 xl:grid-cols-3")}>
        {fields.map((f) => {
          if (f.kind === "hidden") return <input key={f.name} type="hidden" name={f.name} value={f.value} />;
          const wide = f.wide ? "sm:col-span-full" : undefined;
          const id = `${idPrefix}-${f.name}`;
          if (f.kind === "checkbox") {
            return (
              <label key={f.name} className={cn("flex items-center gap-2 self-center text-sm", wide)}>
                <Checkbox name={f.name} defaultChecked={values ? values[f.name] !== undefined : f.defaultChecked} /> {f.label}
              </label>
            );
          }
          const value = echo(values, f.name) ?? f.defaultValue ?? "";
          return (
            <Field key={f.name} id={id} label={f.label} hint={f.hint} error={errors[f.name]} required={f.required} className={wide}>
              {(aria) =>
                f.kind === "select" ? (
                  <Select {...aria} name={f.name} defaultValue={value}>
                    {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </Select>
                ) : f.kind === "textarea" ? (
                  <Textarea {...aria} name={f.name} rows={f.rows ?? 2} maxLength={f.maxLength} defaultValue={value} />
                ) : (
                  <Input {...aria} type={f.kind} name={f.name} defaultValue={value} placeholder={f.placeholder} min={f.min} max={f.max} maxLength={f.maxLength} inputMode={f.inputMode} />
                )
              }
            </Field>
          );
        })}
      </div>
      {confirming ? <p className="rounded-lg border border-border p-3 text-sm">{confirm}</p> : null}
      <div className="flex flex-wrap gap-2">
        {confirm && !confirming ? (
          <Button size="sm" variant={variant} onClick={() => setConfirmAt(attempt)}>{submitLabel}…</Button>
        ) : (
          <SubmitButton size="sm" variant={variant} pendingLabel={pendingLabel}>{submitLabel}</SubmitButton>
        )}
        {confirming ? <Button size="sm" variant="ghost" onClick={() => setConfirmAt(null)}>Back</Button> : null}
        {collapsedLabel && !confirming ? <Button size="sm" variant="ghost" onClick={() => setOpenAt(null)}>Close</Button> : null}
      </div>
    </form>
  );
}
