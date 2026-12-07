"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { recheckGatewayPaymentAction, refundViaGatewayAction, resolveGatewayRefundAction } from "./actions";

export function RecheckForm({ paymentId }: { paymentId: string }) {
  const [state, formAction] = useActionState(recheckGatewayPaymentAction, null);
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="paymentId" value={paymentId} />
      <SubmitButton size="sm" variant="outline" pendingLabel="Checking…">Verify again</SubmitButton>
      <FormAlert state={state} />
    </form>
  );
}

export function SendRefundForm({ refundId, summary }: { refundId: string; summary: string }) {
  const [state, formAction] = useActionState(refundViaGatewayAction, null);
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <div className="space-y-2">
        <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>Send to the gateway…</Button>
        <FormAlert state={state} />
      </div>
    );
  }
  return (
    <form action={formAction} className="space-y-2 rounded-lg border border-border p-3">
      <input type="hidden" name="refundId" value={refundId} />
      <p className="text-sm">{summary}</p>
      <p className="text-sm text-muted-foreground">This is final: the gateway pays the customer back.</p>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Sending…">Send the refund</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>
      </div>
    </form>
  );
}

/** A refund the gateway has not answered for: staff record what its panel shows. */
export function ResolveRefundForm({ refundId }: { refundId: string }) {
  const [state, formAction] = useActionState(resolveGatewayRefundAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [outcome, setOutcome] = useState<"paid" | "not_paid" | null>(null);
  if (!outcome) {
    return (
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setOutcome("paid")}>Record as paid…</Button>
        <Button size="sm" variant="ghost" onClick={() => setOutcome("not_paid")}>Record as not paid…</Button>
      </div>
    );
  }
  return (
    <form action={formAction} className="space-y-2 rounded-lg border border-border p-3">
      <input type="hidden" name="refundId" value={refundId} />
      <input type="hidden" name="outcome" value={outcome} />
      {outcome === "paid" ? (
        <Field id={`rr-ref-${refundId}`} label="Gateway refund reference" error={errors.providerRef} hint="From the gateway's panel." required>
          {(aria) => <Input {...aria} name="providerRef" maxLength={120} defaultValue={echoed(state, "providerRef") ?? ""} />}
        </Field>
      ) : (
        <Field id={`rr-reason-${refundId}`} label="How you checked" error={errors.reason} hint="The refund is closed as failed and can be requested again." required>
          {(aria) => <Input {...aria} name="reason" maxLength={200} defaultValue={echoed(state, "reason") ?? ""} />}
        </Field>
      )}
      <p className="text-sm text-muted-foreground">This is final.</p>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Saving…">{outcome === "paid" ? "Record as paid" : "Record as not paid"}</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setOutcome(null)}>Back</Button>
      </div>
    </form>
  );
}
