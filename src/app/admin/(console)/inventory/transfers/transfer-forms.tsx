"use client";

import { Plus, X } from "lucide-react";
import Link from "next/link";
import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { formatDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { SHORTAGE_LABEL, SHORTAGE_ACTIONS } from "@/modules/inventory/transfer-rules";
import { cancelTransferAction, createTransferAction, dispatchTransferAction, receiveTransferAction, setWarehouseActiveAction } from "./actions";

interface StockOption {
  id: string;
  sku: string;
  label: string;
  available: number;
}

export function NewTransferForm({ from, destinations, stock }: { from: { id: string; name: string }; destinations: { id: string; name: string }[]; stock: StockOption[] }) {
  const [state, formAction] = useActionState(createTransferAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [toWarehouseId, setTo] = useState("");
  const [note, setNote] = useState("");
  const [items, setItems] = useState([{ variantId: "", quantity: "1" }]);
  const update = (i: number, patch: Partial<(typeof items)[number]>) => setItems((list) => list.map((item, j) => (j === i ? { ...item, ...patch } : item)));
  const payload = JSON.stringify({ fromWarehouseId: from.id, toWarehouseId, note, items });

  return (
    <form action={formAction} className="space-y-6" noValidate>
      <input type="hidden" name="payload" value={payload} />
      <FormAlert state={state} />
      <Card className="grid gap-4 p-5 sm:grid-cols-2">
        <Field id="trf-to" label="Destination" error={errors.toWarehouseId} required>
          {(aria) => (
            <Select {...aria} value={toWarehouseId} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose a warehouse</option>
              {destinations.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          )}
        </Field>
        <Field id="trf-note" label="Note" error={errors.note}>
          {(aria) => <Textarea {...aria} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
        </Field>
      </Card>
      <Card className="space-y-3 p-5">
        <h2 className="font-semibold">Items from {from.name}</h2>
        {errors.items ? <p className="text-sm text-danger">{errors.items}</p> : null}
        {items.map((item, i) => (
          <div key={i} className="grid items-start gap-2 sm:grid-cols-[1fr_8rem_auto]">
            <Field id={`trf-variant-${i}`} label="Product" error={errors[`items.${i}.variantId`]}>
              {(aria) => (
                <Select {...aria} value={item.variantId} onChange={(e) => update(i, { variantId: e.target.value })}>
                  <option value="">Choose a product</option>
                  {stock.map((s) => <option key={s.id} value={s.id}>{s.label} ({s.sku}) · {s.available} available</option>)}
                </Select>
              )}
            </Field>
            <Field id={`trf-qty-${i}`} label="Quantity" error={errors[`items.${i}.quantity`]}>
              {(aria) => <Input {...aria} inputMode="numeric" value={item.quantity} onChange={(e) => update(i, { quantity: e.target.value })} />}
            </Field>
            <Button variant="ghost" size="icon" className="sm:mt-6" aria-label="Remove item" disabled={items.length === 1} onClick={() => setItems((l) => l.filter((_, j) => j !== i))}><X /></Button>
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={() => setItems((l) => [...l, { variantId: "", quantity: "1" }])}><Plus /> Add item</Button>
      </Card>
      <SubmitButton pendingLabel="Saving…">Save draft transfer</SubmitButton>
    </form>
  );
}

interface RecordOption {
  id: string;
  serialNo: string | null;
  batchNo: string | null;
  lotNo: string | null;
  expiryDate: string | null;
  quantity: number;
}

interface TrackedItem {
  id: string;
  label: string;
  sku: string;
  quantity: number;
  records: RecordOption[];
}

const unitsIn = (value: string | undefined) => (value && /^\d{1,7}$/.test(value) ? Number(value) : 0);

/** Chooses units per record: a checkbox for a serial number, a quantity for a batch. */
function RecordPicker({ records, chosen, onChange, needed, error }: { records: RecordOption[]; chosen: Record<string, string>; onChange: (next: Record<string, string>) => void; needed: number; error?: string }) {
  const total = records.reduce((n, r) => n + unitsIn(chosen[r.id]), 0);
  const fill = () => {
    let left = needed;
    const next: Record<string, string> = {};
    for (const r of records) {
      const take = Math.min(left, r.quantity);
      next[r.id] = take ? String(take) : "";
      left -= take;
    }
    onChange(next);
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground tabular-nums" aria-live="polite">{total} of {needed} chosen</p>
        <Button size="sm" variant="ghost" onClick={fill}>Choose the first {needed}</Button>
      </div>
      <ul className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-border p-2">
        {records.map((r) => {
          const name = r.serialNo ?? r.batchNo ?? "";
          const detail = [r.serialNo && r.batchNo ? `Batch ${r.batchNo}` : "", r.lotNo ? `Lot ${r.lotNo}` : "", r.expiryDate ? `Expires ${formatDate(new Date(`${r.expiryDate}T00:00:00Z`))}` : ""].filter(Boolean).join(" · ");
          const text = <span className="min-w-0 flex-1 text-sm"><span className="font-mono break-all">{name}</span>{detail ? <span className="block text-xs text-muted-foreground">{detail}</span> : null}</span>;
          return (
            <li key={r.id}>
              {r.serialNo ? (
                <label className="flex min-h-8 items-center gap-2">
                  <Checkbox checked={unitsIn(chosen[r.id]) === 1} onChange={(e) => onChange({ ...chosen, [r.id]: e.target.checked ? "1" : "" })} />
                  {text}
                </label>
              ) : (
                <label className="flex min-h-8 items-center gap-2">
                  {text}
                  <Input inputMode="numeric" className="h-9 w-20 text-right" placeholder="0" value={chosen[r.id] ?? ""} onChange={(e) => onChange({ ...chosen, [r.id]: e.target.value })} />
                  <span className="text-xs text-muted-foreground tabular-nums">of {r.quantity}</span>
                </label>
              )}
            </li>
          );
        })}
      </ul>
      {error ? <p className="text-xs font-medium text-danger">{error}</p> : null}
    </div>
  );
}

/** `tracked` are the items whose batch or serial records must be chosen before the units leave. */
export function DispatchTransferForm({ transferId, summary, tracked, canRecord }: { transferId: string; summary: string; tracked: TrackedItem[]; canRecord: boolean }) {
  const [state, formAction] = useActionState(dispatchTransferAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [confirming, setConfirming] = useState(false);
  const [chosen, setChosen] = useState<Record<string, Record<string, string>>>({});
  const picks = tracked.flatMap((i) => i.records.filter((r) => unitsIn(chosen[i.id]?.[r.id]) > 0).map((r) => ({ itemId: i.id, recordId: r.id, quantity: unitsIn(chosen[i.id]?.[r.id]) })));
  const complete = tracked.every((i) => picks.filter((p) => p.itemId === i.id).reduce((n, p) => n + p.quantity, 0) === i.quantity);
  const pickers = tracked.map((i) => {
    const recorded = i.records.reduce((n, r) => n + r.quantity, 0);
    return (
      <div key={i.id} className="space-y-1 rounded-lg border border-border p-3">
        <p className="text-sm font-medium">{i.label} <span className="font-mono text-xs text-muted-foreground">{i.sku}</span></p>
        {recorded < i.quantity ? (
          <p className="text-sm text-danger">
            Only {recorded} of {i.quantity} units have a batch or serial record in the source warehouse. Record the others before dispatch.{" "}
            {canRecord ? <Link href="/admin/inventory/traceability" className="font-medium underline">Record units</Link> : null}
          </p>
        ) : (
          <RecordPicker records={i.records} chosen={chosen[i.id] ?? {}} onChange={(next) => setChosen((c) => ({ ...c, [i.id]: next }))} needed={i.quantity} error={errors[`records.${i.id}`]} />
        )}
      </div>
    );
  });
  if (!confirming) {
    return (
      <div className="space-y-3">
        {tracked.length ? <p className="text-sm text-muted-foreground">Choose the batches and serial numbers that leave.</p> : null}
        {pickers}
        <Button size="sm" disabled={!complete} onClick={() => setConfirming(true)}>Dispatch transfer…</Button>
      </div>
    );
  }
  return (
    <form action={formAction} className="space-y-2 rounded-lg border border-border p-3">
      <input type="hidden" name="transferId" value={transferId} />
      <input type="hidden" name="payload" value={JSON.stringify({ picks })} />
      <p className="text-sm">{summary}{tracked.length ? ` ${picks.length} batch or serial record${picks.length === 1 ? "" : "s"} chosen.` : ""}</p>
      <p className="text-sm text-muted-foreground">The units leave the source now. A dispatched transfer cannot be cancelled, only received.</p>
      <FormAlert state={state} />
      {[...new Set(Object.entries(errors).filter(([k]) => k.startsWith("records.") || k.startsWith("picks")).map(([, message]) => message))].map((m) => <p key={m} className="text-xs font-medium text-danger">{m}</p>)}
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Dispatching…">Dispatch</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>
      </div>
    </form>
  );
}

export function CancelTransferForm({ transferId }: { transferId: string }) {
  const [state, formAction] = useActionState(cancelTransferAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="sm" variant="ghost" className="text-danger" onClick={() => setOpen(true)}>Cancel draft</Button>;
  return (
    <form action={formAction} className="space-y-2 rounded-lg border border-danger/40 p-3">
      <input type="hidden" name="transferId" value={transferId} />
      <Field id="trf-cancel-reason" label="Reason" error={errors.reason} hint="The draft is kept for history; no stock moves." required>
        {(aria) => <Input {...aria} name="reason" maxLength={300} defaultValue={echoed(state, "reason") ?? ""} />}
      </Field>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" variant="outline" className="text-danger" pendingLabel="Cancelling…">Cancel draft</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Keep</Button>
      </div>
    </form>
  );
}

export function ReceiveTransferForm({ transferId, sourceName, canReturn, items }: { transferId: string; sourceName: string; canReturn: boolean; items: TrackedItem[] }) {
  const [state, formAction] = useActionState(receiveTransferAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [lines, setLines] = useState<Record<string, { qty: string; shortage: string }>>(() => Object.fromEntries(items.map((i) => [i.id, { qty: String(i.quantity), shortage: "" }])));
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const set = (id: string, patch: Partial<{ qty: string; shortage: string }>) => setLines((l) => ({ ...l, [id]: { ...(l[id] ?? { qty: "", shortage: "" }), ...patch } }));
  const missing = (i: (typeof items)[number]) => {
    const n = Number(lines[i.id]?.qty);
    return Number.isInteger(n) && n >= 0 ? Math.max(0, i.quantity - n) : 0;
  };
  const anyShort = items.some((i) => missing(i) > 0);
  const [arrived, setArrived] = useState<Record<string, Record<string, string>>>({});
  // Only a partly arrived item with several records leaves a choice of what arrived.
  const choosing = items.filter((i) => i.records.length > 1 && missing(i) > 0 && missing(i) < i.quantity);
  const arrivals = choosing.flatMap((i) => i.records.map((r) => ({ recordId: r.id, quantity: unitsIn(arrived[i.id]?.[r.id]) })));
  const payload = JSON.stringify({ reason: anyShort ? reason : "", arrivals, lines: items.map((i) => ({ itemId: i.id, receivedQty: lines[i.id]?.qty ?? "", shortage: missing(i) > 0 ? (lines[i.id]?.shortage ?? "") : "" })) });

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="transferId" value={transferId} />
      <input type="hidden" name="payload" value={payload} />
      <FormAlert state={state} />
      {items.map((i, index) => (
        <div key={i.id} className="space-y-2 border-b border-border pb-3 last:border-0">
          <Field id={`rcv-${i.id}`} label={`${i.label} (${i.sku})`} hint={`${i.quantity} sent`} error={errors[`qty.${i.id}`] ?? errors[`lines.${index}.receivedQty`]}>
            {(aria) => <Input {...aria} inputMode="numeric" className="w-28" value={lines[i.id]?.qty ?? ""} onChange={(e) => { set(i.id, { qty: e.target.value }); setConfirming(false); }} />}
          </Field>
          {missing(i) > 0 ? (
            <Field id={`short-${i.id}`} label={`${missing(i)} missing`} error={errors[`shortage.${i.id}`]} required>
              {(aria) => (
                <Select {...aria} value={lines[i.id]?.shortage ?? ""} onChange={(e) => set(i.id, { shortage: e.target.value })}>
                  <option value="">Choose what happened</option>
                  {SHORTAGE_ACTIONS.filter((a) => a !== "RETURN" || canReturn).map((a) => <option key={a} value={a}>{a === "RETURN" ? `Return to ${sourceName}` : SHORTAGE_LABEL[a]}</option>)}
                </Select>
              )}
            </Field>
          ) : null}
          {choosing.includes(i) ? (
            <div className="space-y-1">
              <p className="text-sm">Choose the units that arrived.</p>
              <RecordPicker records={i.records} chosen={arrived[i.id] ?? {}} onChange={(next) => { setArrived((a) => ({ ...a, [i.id]: next })); setConfirming(false); }} needed={i.quantity - missing(i)} error={errors[`records.${i.id}`]} />
            </div>
          ) : i.records.length ? (
            <p className="text-xs break-all text-muted-foreground">Records: <span className="font-mono">{i.records.map((r) => r.serialNo ?? `${r.batchNo ?? ""} (${r.quantity})`).join(", ")}</span></p>
          ) : null}
        </div>
      ))}
      {anyShort ? (
        <Field id="rcv-reason" label="Reason for the shortage" error={errors.reason} required>
          {(aria) => <Input {...aria} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}
        </Field>
      ) : null}
      {confirming ? (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="text-sm">A transfer is received once. The quantities above cannot be changed afterwards.</p>
          <div className="flex gap-2">
            <SubmitButton size="sm" pendingLabel="Receiving…">Receive transfer</SubmitButton>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>
          </div>
        </div>
      ) : (
        <Button size="sm" onClick={() => setConfirming(true)}>Receive transfer…</Button>
      )}
    </form>
  );
}

export function WarehouseActiveForm({ warehouseId, name, active }: { warehouseId: string; name: string; active: boolean }) {
  const [state, formAction] = useActionState(setWarehouseActiveAction, null);
  return (
    <form
      action={formAction}
      className="space-y-2"
      onSubmit={(e) => {
        if (active && !window.confirm(`Deactivate ${name}? It can no longer send or receive stock.`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="warehouseId" value={warehouseId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <SubmitButton size="sm" variant="outline" className={active ? "text-danger" : undefined} pendingLabel="Saving…">{active ? "Deactivate warehouse" : "Activate warehouse"}</SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}
