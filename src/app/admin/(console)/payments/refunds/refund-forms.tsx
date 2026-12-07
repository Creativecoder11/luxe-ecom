"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { echoed } from "@/lib/action-result";
import { closeRefundAction, markRefundPaidOutAction, requestRefundAction } from "./actions";

const METHOD_LABEL: Record<string, string> = { CASH: "Cash", BANK: "Bank or mobile transfer", GATEWAY: "Online payment gateway" };

export interface RefundablePayment {
  id: string;
  label: string;
  /** Major units, ready for the input. */
  refundable: string;
  gateway: boolean;
}

/** Requests a refund. Nothing is paid out by this form. */
export function RequestRefundForm({ orderId, idempotencyKey, payments, returns }: { orderId: string; idempotencyKey: string; payments: RefundablePayment[]; returns: { id: string; label: string }[] }) {
  const [state, formAction] = useActionState(requestRefundAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [open, setOpen] = useState(false);
  const [paymentId, setPaymentId] = useState(payments[0]?.id ?? "");
  const payment = payments.find((p) => p.id === paymentId) ?? payments[0];
  if (!payment) return null;
  if (!open) {
    return (
      <div className="space-y-2">
        {state?.ok ? <FormAlert state={state} /> : null}
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Request refund</Button>
      </div>
    );
  }
  return (
    <form action={formAction} className="space-y-3 rounded-lg border border-border p-3" noValidate key={idempotencyKey}>
      <FormAlert state={state} />
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      {payments.length > 1 ? (
        <Field id="rf-payment" label="Payment" error={errors.paymentId} required>
          {(aria) => (
            <Select {...aria} name="paymentId" value={payment.id} onChange={(e) => setPaymentId(e.target.value)}>
              {payments.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </Select>
          )}
        </Field>
      ) : (
        <input type="hidden" name="paymentId" value={payment.id} />
      )}
      <Field id="rf-amount" label="Amount (৳)" hint={`At most ${payment.refundable}.`} error={errors.amount} required>
        {(aria) => <Input {...aria} name="amount" inputMode="decimal" key={payment.id} defaultValue={echoed(state, "amount") ?? payment.refundable} />}
      </Field>
      <Field id="rf-method" label="Pay back by" error={errors.method} required>
        {(aria) => (
          <Select {...aria} name="method" defaultValue={echoed(state, "method") ?? (payment.gateway ? "GATEWAY" : "CASH")}>
            {["CASH", "BANK", ...(payment.gateway ? ["GATEWAY"] : [])].map((m) => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
          </Select>
        )}
      </Field>
      {returns.length ? (
        <Field id="rf-return" label="For return (optional)" error={errors.returnId}>
          {(aria) => (
            <Select {...aria} name="returnId" defaultValue={echoed(state, "returnId") ?? ""}>
              <option value="">Not for a return</option>
              {returns.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </Select>
          )}
        </Field>
      ) : null}
      <Field id="rf-reason" label="Reason" error={errors.reason} required>
        {(aria) => <Input {...aria} name="reason" maxLength={300} defaultValue={echoed(state, "reason") ?? ""} />}
      </Field>
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Requesting…">Request refund</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
    </form>
  );
}

/** Record the payout, or fail/cancel a pending refund. Every change asks for confirmation. */
export function RefundActions({ refundId, number, amount, method }: { refundId: string; number: string; amount: string; method: string }) {
  const [paid, payAction] = useActionState(markRefundPaidOutAction, null);
  const [closed, closeAction] = useActionState(closeRefundAction, null);
  const [mode, setMode] = useState<"idle" | "pay" | "close">("idle");
  const payErrors = paid && !paid.ok ? (paid.fieldErrors ?? {}) : {};
  const closeErrors = closed && !closed.ok ? (closed.fieldErrors ?? {}) : {};
  const gateway = method === "GATEWAY";
  if (mode === "idle") {
    return (
      <div className="flex flex-wrap gap-2">
        {gateway ? null : <Button size="sm" variant="outline" onClick={() => setMode("pay")}>Record payout</Button>}
        <Button size="sm" variant="ghost" onClick={() => setMode("close")}>{gateway ? "Cancel refund" : "Fail or cancel"}</Button>
      </div>
    );
  }
  if (mode === "pay") {
    return (
      <form
        action={payAction}
        className="space-y-2"
        noValidate
        onSubmit={(e) => {
          if (!window.confirm(`Record that ${amount} was paid out for ${number}? This cannot be undone.`)) e.preventDefault();
        }}
      >
        <FormAlert state={paid} />
        <input type="hidden" name="refundId" value={refundId} />
        <Field id={`rfp-${refundId}`} label={method === "BANK" ? "Transfer reference" : "Receipt number (optional)"} error={payErrors.reference} required={method === "BANK"}>
          {(aria) => <Input {...aria} name="reference" maxLength={120} defaultValue={echoed(paid, "reference") ?? ""} />}
        </Field>
        <div className="flex flex-wrap gap-2">
          <SubmitButton size="sm" pendingLabel="Saving…">Record payout</SubmitButton>
          <Button size="sm" variant="ghost" onClick={() => setMode("idle")}>Close</Button>
        </div>
      </form>
    );
  }
  return (
    <form
      action={closeAction}
      className="space-y-2"
      noValidate
      onSubmit={(e) => {
        if (!window.confirm(`Close ${number} without paying it out?`)) e.preventDefault();
      }}
    >
      <FormAlert state={closed} />
      <input type="hidden" name="refundId" value={refundId} />
      <Field id={`rfc-${refundId}`} label="Reason" error={closeErrors.reason} required>
        {(aria) => <Input {...aria} name="reason" maxLength={300} defaultValue={echoed(closed, "reason") ?? ""} />}
      </Field>
      <div className="flex flex-wrap gap-2">
        {gateway ? null : <SubmitButton size="sm" variant="outline" name="to" value="FAILED" pendingLabel="Saving…">Mark failed</SubmitButton>}
        <SubmitButton size="sm" variant="outline" className="text-danger" name="to" value="CANCELLED" pendingLabel="Saving…">Cancel refund</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setMode("idle")}>Close</Button>
      </div>
    </form>
  );
}
