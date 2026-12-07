"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { Alert, Badge, Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { createPeriodAction, importStatementAction, periodAction, postDocumentsAction, saveMappingsAction, statementLineAction } from "./actions";

// ---------- Posting rules ----------

export interface MappingRow {
  key: string;
  label: string;
  hint: string;
  accountId: string;
  options: { id: string; label: string }[];
}

interface MappingFieldsProps {
  rows: MappingRow[];
  errors: Record<string, string>;
  readOnly: boolean;
  emptyLabel: string;
  values: Record<string, string>;
  onChange: (key: string, accountId: string) => void;
}

function MappingFields({ rows, errors, readOnly, emptyLabel, values, onChange }: MappingFieldsProps) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {rows.map((m) => (
        <Field key={m.key} id={`map-${m.key}`} label={m.label} hint={m.hint || undefined} error={errors[m.key]}>
          {(aria) => (
            <Select {...aria} name={`map:${m.key}`} value={values[m.key] ?? ""} onChange={(e) => onChange(m.key, e.target.value)} disabled={readOnly}>
              <option value="">{emptyLabel}</option>
              {m.options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </Select>
          )}
        </Field>
      ))}
    </div>
  );
}

export function MappingForm({ main, expenses, readOnly }: { main: MappingRow[]; expenses: MappingRow[]; readOnly: boolean }) {
  const [state, formAction] = useActionState(saveMappingsAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  // Controlled, so the form reset after an action does not put the old choices back.
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries([...main, ...expenses].map((m) => [m.key, m.accountId])));
  const onChange = (key: string, accountId: string) => setValues((v) => ({ ...v, [key]: accountId }));
  return (
    <form action={formAction} className="space-y-6">
      <FormAlert state={state} />
      <Card className="space-y-4 p-5">
        <h2 className="font-semibold">Accounts used by automatic posting</h2>
        <MappingFields rows={main} errors={errors} readOnly={readOnly} values={values} onChange={onChange} emptyLabel="Not set (documents are refused)" />
      </Card>
      {expenses.length ? (
        <Card className="space-y-4 p-5">
          <h2 className="font-semibold">Expense categories</h2>
          <MappingFields rows={expenses} errors={errors} readOnly={readOnly} values={values} onChange={onChange} emptyLabel="Use operating expenses" />
        </Card>
      ) : null}
      {readOnly ? null : <SubmitButton pendingLabel="Saving…">Save posting rules</SubmitButton>}
    </form>
  );
}

// ---------- Automatic posting ----------

export interface PostingRow {
  key: string;
  date: string;
  typeLabel: string;
  label: string;
  lines: { account: string; debit: string | null; credit: string | null }[];
  notes: string[];
  blocked: string | null;
}

export function PostingForm({ rows, canPost }: { rows: PostingRow[]; canPost: boolean }) {
  const [state, formAction] = useActionState(postDocumentsAction, null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const ready = rows.filter((r) => !r.blocked);
  const chosen = ready.filter((r) => selected.has(r.key));
  const toggle = (key: string, on: boolean) => setSelected((s) => {
    const next = new Set(s);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  });
  const outcome = state?.ok ? state.data : undefined;
  return (
    <form action={formAction} className="space-y-4" onSubmit={(e) => { if (!window.confirm(`Post ${chosen.length} document(s) to the ledger? Posted entries cannot be edited, only reversed.`)) e.preventDefault(); }}>
      {chosen.map((r) => <input key={r.key} type="hidden" name="key" value={r.key} />)}
      <FormAlert state={state && !state.ok ? state : null} />
      {outcome ? (
        <Alert tone={outcome.skipped.length ? "warning" : "success"} title={`${outcome.posted.length} posted, ${outcome.skipped.length} not posted`}>
          <ul className="mt-1 max-h-60 space-y-1 overflow-y-auto">
            {outcome.skipped.map((s, i) => <li key={`s${i}`}>{s.label}: {s.reason}</li>)}
            {outcome.posted.map((p) => <li key={p.number}><span className="font-mono">{p.number}</span> {p.label}</li>)}
          </ul>
        </Alert>
      ) : null}
      {canPost && ready.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setSelected(new Set(ready.map((r) => r.key)))}>Select all ready ({ready.length})</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear selection</Button>
          {chosen.length ? <SubmitButton size="sm" pendingLabel="Posting…">Post selected ({chosen.length})</SubmitButton> : <Button size="sm" disabled>Post selected (0)</Button>}
        </div>
      ) : null}
      <Card>
        <Table>
          <THead>
            <tr>
              <Th><span className="sr-only">Select</span></Th>
              <Th>Date</Th>
              <Th>Document</Th>
              <Th>Entry that would be posted</Th>
            </tr>
          </THead>
          <TBody>
            {rows.map((r) => (
              <Tr key={r.key}>
                <Td className="align-top">
                  {canPost && !r.blocked ? <Checkbox aria-label={`Select ${r.label}`} checked={selected.has(r.key)} onChange={(e) => toggle(r.key, e.target.checked)} /> : null}
                </Td>
                <Td className="align-top whitespace-nowrap">{r.date}</Td>
                <Td className="min-w-48 align-top">
                  <p>{r.label}</p>
                  <p className="text-xs text-muted-foreground">{r.typeLabel}</p>
                </Td>
                <Td className="min-w-72 align-top">
                  {r.lines.length ? (
                    <ul className="space-y-0.5 text-xs">
                      {r.lines.map((l, i) => (
                        <li key={i} className="flex justify-between gap-4">
                          <span>{l.debit ? "Dr" : "Cr"} {l.account}</span>
                          <span className="tabular-nums">{l.debit ?? l.credit}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {r.notes.map((n) => <p key={n} className="mt-1 text-xs text-muted-foreground">{n}</p>)}
                  {r.blocked ? <p className="mt-1 text-xs"><Badge tone="warning">Not ready</Badge> {r.blocked}</p> : null}
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      </Card>
    </form>
  );
}

// ---------- Periods ----------

export function NewPeriodForm() {
  const [state, formAction] = useActionState(createPeriodAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_12rem_12rem_auto] xl:items-end" noValidate>
      <Field id="fp-name" label="Name" error={errors.name} required>
        {(aria) => <Input {...aria} name="name" maxLength={60} placeholder="November 2026" defaultValue={echoed(state, "name") ?? ""} />}
      </Field>
      <Field id="fp-start" label="First day" error={errors.startsOn} required>
        {(aria) => <Input {...aria} type="date" name="startsOn" defaultValue={echoed(state, "startsOn") ?? ""} />}
      </Field>
      <Field id="fp-end" label="Last day" error={errors.endsOn} required>
        {(aria) => <Input {...aria} type="date" name="endsOn" defaultValue={echoed(state, "endsOn") ?? ""} />}
      </Field>
      <SubmitButton pendingLabel="Creating…">Create period</SubmitButton>
      <div className="sm:col-span-2 xl:col-span-4"><FormAlert state={state} /></div>
    </form>
  );
}

export function ReopenPeriodForm({ periodId, name }: { periodId: string; name: string }) {
  const [state, formAction] = useActionState(periodAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Reopen</Button>;
  return (
    <form action={formAction} className="min-w-56 space-y-2" noValidate onSubmit={(e) => { if (!window.confirm(`Reopen ${name}? Entries can be posted in it again.`)) e.preventDefault(); }}>
      <input type="hidden" name="periodId" value={periodId} />
      <input type="hidden" name="op" value="reopen" />
      <Field id={`reopen-${periodId}`} label="Reason" error={errors.reason} required>
        {(aria) => <Input {...aria} name="reason" maxLength={300} defaultValue={echoed(state, "reason") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="outline" pendingLabel="Reopening…">Reopen period</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Keep closed</Button>
      </div>
    </form>
  );
}

// ---------- Bank ----------

export function StatementImportForm({ accountId }: { accountId: string }) {
  const [state, formAction] = useActionState(importStatementAction, null);
  const report = state?.ok ? state.data : undefined;
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <div className="space-y-4">
      <form action={formAction} className="space-y-4">
        <input type="hidden" name="accountId" value={accountId} />
        <FormAlert state={state && !state.ok ? state : null} />
        <Field id="bank-csv" label="CSV file" hint="Columns: date, description, amount (negative for money out), reference (optional). Up to 2,000 rows." error={errors.file} required>
          {(aria) => <input {...aria} type="file" name="file" accept=".csv,text/csv" className="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-surface-muted file:px-3 file:py-2 file:text-sm file:font-medium" />}
        </Field>
        <div className="flex flex-wrap gap-2">
          <SubmitButton size="sm" name="mode" value="validate" variant="outline" pendingLabel="Checking…">Check file</SubmitButton>
          <SubmitButton size="sm" name="mode" value="apply" pendingLabel="Importing…">Import file</SubmitButton>
        </div>
        <p className="text-xs text-muted-foreground">Every row is validated first. If any row has an error, nothing is imported. Rows imported before are skipped.</p>
      </form>
      {report ? (
        report.issues.length ? (
          <Alert tone="danger" title={`${report.issues.length} problem${report.issues.length === 1 ? "" : "s"} found, nothing was imported`}>
            <ul className="mt-1 max-h-60 space-y-1 overflow-y-auto">
              {report.issues.map((i, n) => <li key={n}>{i.line ? `Line ${i.line}: ` : ""}{i.message}</li>)}
            </ul>
          </Alert>
        ) : report.applied ? (
          <Alert tone="success" title="Statement imported">{report.newRows} new line(s), {report.duplicates} already imported.</Alert>
        ) : (
          <Alert tone="info" title="The file is valid">{report.newRows} new line(s), {report.duplicates} already imported. Choose the file again and import it.</Alert>
        )
      ) : null}
    </div>
  );
}

export function MatchForm({ statementLineId, candidates }: { statementLineId: string; candidates: { id: string; label: string }[] }) {
  const [state, formAction] = useActionState(statementLineAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  return (
    <form action={formAction} className="flex min-w-64 flex-wrap items-end gap-2">
      <input type="hidden" name="statementLineId" value={statementLineId} />
      <input type="hidden" name="op" value="match" />
      <Field id={`match-${statementLineId}`} label="Ledger line" error={errors.journalLineId} className="min-w-0 flex-1">
        {(aria) => (
          <Select {...aria} name="journalLineId" className="h-9">
            {candidates.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </Select>
        )}
      </Field>
      <SubmitButton size="sm" variant="outline" pendingLabel="Matching…">Match</SubmitButton>
      <div className="w-full"><FormAlert state={state} /></div>
    </form>
  );
}
