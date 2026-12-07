"use client";

import { Plus, X } from "lucide-react";
import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { formatMoney, parseMajorToMinor } from "@/lib/money";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { entryAction, saveDraftAction } from "./actions";

export interface AccountOption {
  id: string;
  label: string;
}

export interface DraftLine {
  accountId: string;
  debit: string;
  credit: string;
  memo: string;
}

const EMPTY: DraftLine = { accountId: "", debit: "", credit: "", memo: "" };

/** Total of the typed amounts, or null while one of them is not a valid amount. */
function total(values: string[]): number | null {
  let sum = 0;
  for (const v of values) {
    const minor = v.trim() ? parseMajorToMinor(v) : 0;
    if (minor === null || minor < 0) return null;
    sum += minor;
  }
  return Number.isSafeInteger(sum) ? sum : null;
}

export function JournalForm({ accounts, entryId, initial }: { accounts: AccountOption[]; entryId?: string; initial: { entryDate: string; memo: string; lines: DraftLine[] } }) {
  const [state, formAction] = useActionState(saveDraftAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [entryDate, setEntryDate] = useState(initial.entryDate);
  const [memo, setMemo] = useState(initial.memo);
  const [lines, setLines] = useState(initial.lines.length ? initial.lines : [EMPTY, EMPTY]);
  const update = (i: number, patch: Partial<DraftLine>) => setLines((list) => list.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const debit = total(lines.map((l) => l.debit));
  const credit = total(lines.map((l) => l.credit));
  const balanced = debit !== null && debit === credit;

  return (
    <form action={formAction} className="space-y-6" noValidate>
      <input type="hidden" name="entryId" value={entryId ?? ""} />
      <input type="hidden" name="payload" value={JSON.stringify({ entryDate, memo, lines })} />
      <FormAlert state={state} />
      <Card className="grid gap-4 p-5 sm:grid-cols-[12rem_1fr]">
        <Field id="je-date" label="Date" error={errors.entryDate} required>
          {(aria) => <Input {...aria} type="date" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} />}
        </Field>
        <Field id="je-memo" label="Description" error={errors.memo} required>
          {(aria) => <Input {...aria} maxLength={300} value={memo} onChange={(e) => setMemo(e.target.value)} />}
        </Field>
      </Card>
      <Card className="space-y-4 p-5">
        <h2 className="font-semibold">Lines</h2>
        {errors.lines ? <p className="text-sm text-danger">{errors.lines}</p> : null}
        {lines.map((line, i) => (
          <div key={i} className="grid items-start gap-2 border-b border-border pb-4 sm:grid-cols-2 xl:grid-cols-[1fr_9rem_9rem_1fr_auto] xl:border-0 xl:pb-0">
            <Field id={`je-account-${i}`} label="Account" error={errors[`lines.${i}.accountId`]}>
              {(aria) => (
                <Select {...aria} value={line.accountId} onChange={(e) => update(i, { accountId: e.target.value })}>
                  <option value="">Choose an account</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                </Select>
              )}
            </Field>
            <Field id={`je-debit-${i}`} label="Debit (৳)" error={errors[`lines.${i}.debit`]}>
              {(aria) => <Input {...aria} inputMode="decimal" className="text-right tabular-nums" value={line.debit} onChange={(e) => update(i, { debit: e.target.value, ...(e.target.value ? { credit: "" } : {}) })} />}
            </Field>
            <Field id={`je-credit-${i}`} label="Credit (৳)" error={errors[`lines.${i}.credit`]}>
              {(aria) => <Input {...aria} inputMode="decimal" className="text-right tabular-nums" value={line.credit} onChange={(e) => update(i, { credit: e.target.value, ...(e.target.value ? { debit: "" } : {}) })} />}
            </Field>
            <Field id={`je-line-memo-${i}`} label="Note (optional)" error={errors[`lines.${i}.memo`]}>
              {(aria) => <Input {...aria} maxLength={200} value={line.memo} onChange={(e) => update(i, { memo: e.target.value })} />}
            </Field>
            <Button variant="ghost" size="icon" aria-label={`Remove line ${i + 1}`} className="xl:mt-7" disabled={lines.length <= 2} onClick={() => setLines((l) => l.filter((_, j) => j !== i))}><X /></Button>
          </div>
        ))}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="outline" size="sm" onClick={() => setLines((l) => [...l, EMPTY])}><Plus /> Add line</Button>
          <p className="text-sm tabular-nums" aria-live="polite">
            Debit {debit === null ? "—" : formatMoney(debit)} · Credit {credit === null ? "—" : formatMoney(credit)}
            {" · "}
            <span className={balanced ? "text-success" : "text-danger"}>
              {balanced ? "Balanced" : debit === null || credit === null ? "Check the amounts" : `Difference ${formatMoney(Math.abs(debit - credit))}`}
            </span>
          </p>
        </div>
      </Card>
      <SubmitButton pendingLabel="Saving…">Save draft</SubmitButton>
    </form>
  );
}

export function ReverseForm({ entryId, number, today }: { entryId: string; number: string; today: string }) {
  const [state, formAction] = useActionState(entryAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button variant="outline" size="sm" onClick={() => setOpen(true)}>Reverse entry</Button>;
  return (
    <form action={formAction} className="space-y-3" noValidate onSubmit={(e) => { if (!window.confirm(`Reverse ${number}? The opposite entry is posted at once and cannot be undone.`)) e.preventDefault(); }}>
      <input type="hidden" name="entryId" value={entryId} />
      <input type="hidden" name="op" value="reverse" />
      <Field id="rev-date" label="Reversal date" error={errors.entryDate} required>
        {(aria) => <Input {...aria} type="date" name="entryDate" defaultValue={echoed(state, "entryDate") ?? today} />}
      </Field>
      <Field id="rev-reason" label="Reason" error={errors.reason} required>
        {(aria) => <Input {...aria} name="reason" maxLength={200} defaultValue={echoed(state, "reason") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="danger" pendingLabel="Reversing…">Reverse entry</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
    </form>
  );
}
