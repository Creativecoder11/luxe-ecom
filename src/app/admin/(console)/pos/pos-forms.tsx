"use client";

import { useActionState, useState } from "react";
import { echoed, type ActionResult } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { formatMoney, parseMajorToMinor } from "@/lib/money";
import { closeShiftAction, openShiftAction, returnSaleAction } from "./actions";

export function OpenShiftForm({ registers }: { registers: { id: string; label: string }[] }) {
  const [state, formAction] = useActionState(openShiftAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const registerId = echoed(state, "registerId") ?? (registers.length === 1 ? registers[0]!.id : "");
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormAlert state={state} />
      <Field id="shift-register" label="Register" error={errors.registerId} required>
        {(aria) => (
          <Select {...aria} key={registerId} name="registerId" defaultValue={registerId}>
            <option value="">Choose a register</option>
            {registers.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </Select>
        )}
      </Field>
      <Field id="shift-float" label="Opening cash (৳)" error={errors.openingFloat} hint="Cash in the drawer before the first sale. Enter 0 if empty." required>
        {(aria) => <Input {...aria} name="openingFloat" inputMode="decimal" defaultValue={echoed(state, "openingFloat") ?? ""} />}
      </Field>
      <SubmitButton pendingLabel="Opening…">Open shift</SubmitButton>
    </form>
  );
}

export function CloseShiftForm({ shiftId, expectedMinor }: { shiftId: string; expectedMinor: number }) {
  const [state, formAction] = useActionState(closeShiftAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const [confirming, setConfirming] = useState(false);
  const countedMinor = parseMajorToMinor(counted);
  const difference = countedMinor === null || countedMinor < 0 ? null : countedMinor - expectedMinor;
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <input type="hidden" name="shiftId" value={shiftId} />
      <input type="hidden" name="countedCash" value={counted} />
      <input type="hidden" name="note" value={note} />
      <FormAlert state={state} />
      <Field id="shift-counted" label="Counted cash (৳)" error={errors.countedCash} hint="All cash in the drawer, including the opening cash." required>
        {(aria) => <Input {...aria} inputMode="decimal" autoComplete="off" value={counted} onChange={(e) => { setCounted(e.target.value); setConfirming(false); }} />}
      </Field>
      <p className="flex justify-between text-sm"><span className="text-muted-foreground">Expected</span><span className="tabular-nums">{formatMoney(expectedMinor)}</span></p>
      <p className="flex justify-between text-sm"><span className="text-muted-foreground">Difference</span><span className={difference ? "font-semibold tabular-nums text-danger" : "font-semibold tabular-nums"}>{difference === null ? "—" : formatMoney(difference)}</span></p>
      <Field id="shift-note" label="Note" error={errors.note} hint="Needed when the cash differs." required={!!difference}>
        {(aria) => <Input {...aria} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
      </Field>
      {confirming ? (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="text-sm">Closing is final. No sale or return can be added to this shift afterwards.</p>
          <div className="flex gap-2">
            <SubmitButton size="sm" pendingLabel="Closing…">Close shift</SubmitButton>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>
          </div>
        </div>
      ) : (
        <Button size="sm" onClick={() => setConfirming(true)}>Close shift…</Button>
      )}
    </form>
  );
}

interface ReturnableItem {
  id: string;
  label: string;
  sku: string;
  returnable: number;
}

/** `enabled` is false once nothing is left to return; the last result (how much cash to give) stays visible. */
export function ReturnSaleForm({ orderId, items, idempotencyKey, enabled }: { orderId: string; items: ReturnableItem[]; idempotencyKey: string; enabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<Record<string, { quantity: string; condition: string }>>({});
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [state, formAction] = useActionState(async (prev: ActionResult | null, form: FormData) => {
    const result = await returnSaleAction(prev, form);
    setConfirming(false);
    if (result.ok) {
      setLines({});
      setReason("");
      setOpen(false);
    }
    return result;
  }, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const line = (id: string) => lines[id] ?? { quantity: "0", condition: "RESALEABLE" };
  const set = (id: string, patch: Partial<{ quantity: string; condition: string }>) => {
    setLines((l) => ({ ...l, [id]: { ...(l[id] ?? { quantity: "0", condition: "RESALEABLE" }), ...patch } }));
    setConfirming(false);
  };
  const payload = JSON.stringify({ reason, idempotencyKey, lines: items.map((i) => ({ orderItemId: i.id, quantity: line(i.id).quantity || "0", condition: line(i.id).condition })) });

  if (!open || !enabled) {
    return (
      <div className="space-y-3">
        <FormAlert state={state} />
        {enabled ? <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Return items…</Button> : null}
      </div>
    );
  }
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="payload" value={payload} />
      <FormAlert state={state} />
      {errors.lines ? <p className="text-sm text-danger">{errors.lines}</p> : null}
      {items.map((i, index) => (
        <div key={i.id} className="grid gap-2 sm:grid-cols-[1fr_10rem]">
          <Field id={`ret-qty-${i.id}`} label={`${i.label} (${i.sku})`} hint={`Up to ${i.returnable}`} error={errors[`qty.${i.id}`] ?? errors[`lines.${index}.quantity`]}>
            {(aria) => <Input {...aria} inputMode="numeric" className="w-24" value={line(i.id).quantity} onChange={(e) => set(i.id, { quantity: e.target.value })} />}
          </Field>
          <Field id={`ret-cond-${i.id}`} label="Condition">
            {(aria) => (
              <Select {...aria} value={line(i.id).condition} onChange={(e) => set(i.id, { condition: e.target.value })}>
                <option value="RESALEABLE">Resaleable</option>
                <option value="DAMAGED">Damaged</option>
              </Select>
            )}
          </Field>
        </div>
      ))}
      <Field id="ret-reason" label="Reason" error={errors.reason} required>
        {(aria) => <Input {...aria} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
      {confirming ? (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="text-sm">The refund is paid in cash from this shift&apos;s drawer. Resaleable units go back into stock. This cannot be undone.</p>
          <div className="flex gap-2">
            <SubmitButton size="sm" variant="danger" pendingLabel="Recording…">Record return and refund</SubmitButton>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" onClick={() => setConfirming(true)}>Return items…</Button>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
        </div>
      )}
    </form>
  );
}
