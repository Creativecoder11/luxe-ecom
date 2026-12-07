"use client";

import { useActionState } from "react";
import { OrderTimeline } from "@/components/storefront/order-timeline";
import { Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { echoed } from "@/lib/action-result";
import { trackOrderAction } from "./actions";

export function TrackOrderForm() {
  const [state, formAction] = useActionState(trackOrderAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const order = state?.ok ? state.data : undefined;
  return (
    <div className="space-y-6">
      <Card className="p-5">
        <form action={formAction} className="space-y-4" noValidate>
          <FormAlert state={state} />
          <Field id="track-number" label="Order number" hint="You can find it on your order confirmation." error={errors.orderNumber} required>
            {(aria) => <Input {...aria} name="orderNumber" autoComplete="off" autoCapitalize="characters" maxLength={40} defaultValue={echoed(state, "orderNumber") ?? order?.number ?? ""} />}
          </Field>
          <Field id="track-phone" label="Phone number" hint="The number given for the order." error={errors.phone} required>
            {(aria) => <Input {...aria} name="phone" type="tel" autoComplete="tel" maxLength={30} defaultValue={echoed(state, "phone") ?? ""} />}
          </Field>
          <SubmitButton pendingLabel="Checking…">Track order</SubmitButton>
        </form>
      </Card>
      <div aria-live="polite">
        {order ? (
          <Card className="space-y-4 p-5">
            <div>
              <h2 className="font-mono text-lg font-semibold">{order.number}</h2>
              <p className="text-sm text-muted-foreground">Status: {order.statusLabel}</p>
            </div>
            {order.steps.length ? <OrderTimeline steps={order.steps} /> : <p className="text-sm text-muted-foreground">No updates recorded yet.</p>}
          </Card>
        ) : null}
      </div>
    </div>
  );
}
