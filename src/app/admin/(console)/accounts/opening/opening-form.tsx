"use client";

import { useActionState, useState } from "react";
import { Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Input } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatMoney, parseMajorToMinor } from "@/lib/money";
import { postOpeningAction } from "../actions";

export interface OpeningRow {
  accountId: string;
  label: string;
  typeLabel: string;
  debitNormal: boolean;
  /** Plain decimal from the records, or "". */
  proposed: string;
  source: string;
}

/** Total debit less credit of the typed balances, or null while one of them is not a valid amount. */
function balancing(rows: OpeningRow[], values: Record<string, string>): number | null {
  let sum = 0;
  for (const r of rows) {
    const value = (values[r.accountId] ?? "").trim();
    const minor = value ? parseMajorToMinor(value) : 0;
    if (minor === null) return null;
    sum += r.debitNormal ? minor : -minor;
  }
  return Number.isSafeInteger(sum) ? sum : null;
}

export function OpeningForm({ date, rows, equityAccount, needsOwnFigures, canPost }: { date: string; rows: OpeningRow[]; equityAccount: string; needsOwnFigures: boolean; canPost: boolean }) {
  const [state, formAction] = useActionState(postOpeningAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((r) => [r.accountId, r.proposed])));
  const [ownFigures, setOwnFigures] = useState(false);
  const difference = balancing(rows, values);
  const payload = JSON.stringify({ date, ownFigures, lines: rows.map((r) => ({ accountId: r.accountId, amount: values[r.accountId] ?? "" })).filter((l) => l.amount.trim()) });
  return (
    <form action={formAction} className="space-y-4" noValidate onSubmit={(e) => { if (!window.confirm(`Post the opening balances for ${date}? They are posted once. Documents dated before this day are never posted automatically.`)) e.preventDefault(); }}>
      <input type="hidden" name="payload" value={payload} />
      <FormAlert state={state} />
      <Card>
        <Table>
          <THead><tr><Th>Account</Th><Th>Source</Th><Th className="text-right">From records</Th><Th className="text-right">Opening balance (৳)</Th></tr></THead>
          <TBody>
            {rows.map((r) => {
              const changed = r.proposed !== "" && (values[r.accountId] ?? "").trim() !== r.proposed;
              return (
                <Tr key={r.accountId}>
                  <Td className="min-w-40">{r.label}<p className="text-xs text-muted-foreground">{r.typeLabel}</p></Td>
                  <Td className="min-w-40 text-sm text-muted-foreground">{r.source}{changed ? <p className="text-xs text-warning">Adjusted by staff</p> : null}</Td>
                  <Td className="text-right tabular-nums">{r.proposed || "—"}</Td>
                  <Td className="text-right">
                    <Input aria-label={`Opening balance of ${r.label}`} aria-invalid={errors[r.accountId] ? true : undefined} inputMode="decimal" className="ml-auto h-9 w-36 text-right tabular-nums" value={values[r.accountId] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [r.accountId]: e.target.value }))} />
                    {errors[r.accountId] ? <p className="mt-1 text-xs text-danger">{errors[r.accountId]}</p> : null}
                  </Td>
                </Tr>
              );
            })}
            <Tr>
              <Td className="font-semibold">{equityAccount}<p className="text-xs font-normal text-muted-foreground">Balancing amount</p></Td>
              <Td className="text-sm text-muted-foreground">Calculated</Td>
              <Td />
              <Td className="text-right font-semibold tabular-nums" aria-live="polite">{difference === null ? "Check the amounts" : formatMoney(difference)}</Td>
            </Tr>
          </TBody>
        </Table>
      </Card>
      <p className="text-xs text-muted-foreground">Enter what the business owns for assets and what it owes for liabilities, as positive amounts. A negative amount is the opposite. Leave an account empty for zero.</p>
      {needsOwnFigures ? (
        <div>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox checked={ownFigures} onChange={(e) => setOwnFigures(e.target.checked)} className="mt-0.5" />
            <span>The inventory and COD figures are our own count for {date}, not today&apos;s records.</span>
          </label>
          {errors.ownFigures ? <p className="mt-1 text-sm text-danger">{errors.ownFigures}</p> : null}
        </div>
      ) : null}
      {canPost ? <SubmitButton pendingLabel="Posting…">Post opening balances</SubmitButton> : null}
    </form>
  );
}
