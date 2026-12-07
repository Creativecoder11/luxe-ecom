"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox, Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { bookViaApiAction, cancelViaApiAction, cancelWithCourierAction, checkCourierAction, resolveApiBookingAction, setCourierApiStatusAction } from "./actions";

/** Books through a connected courier's API. Asks first: the courier is told to come. */
export function ApiBookingForm({ orderId, providers }: { orderId: string; providers: { id: string; name: string; sandbox: boolean }[] }) {
  const [state, formAction] = useActionState(bookViaApiAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <div className="space-y-2">
        <FormAlert state={state} />
        <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>Book through the courier&apos;s API…</Button>
      </div>
    );
  }
  return (
    <form action={formAction} className="space-y-3 rounded-lg border border-border p-3">
      <input type="hidden" name="orderId" value={orderId} />
      <Field id="api-provider" label="Connected courier" error={errors.providerId} required>
        {(aria) => (
          <Select {...aria} name="providerId" defaultValue={echoed(state, "providerId") ?? (providers.length === 1 ? providers[0]!.id : "")}>
            <option value="">Choose a courier…</option>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.sandbox ? `${p.name} (sandbox)` : p.name}</option>)}
          </Select>
        )}
      </Field>
      <Field id="api-note" label="Note for the courier (optional)" error={errors.note}>
        {(aria) => <Input {...aria} name="note" maxLength={200} defaultValue={echoed(state, "note") ?? ""} />}
      </Field>
      <p className="text-sm text-muted-foreground">The name, phone, address and unpaid amount are sent to the courier, and the order becomes shipped.</p>
      <FormAlert state={state} />
      <div className="flex gap-2">
        <SubmitButton size="sm" pendingLabel="Booking…">Book now</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>Back</Button>
      </div>
    </form>
  );
}

/** An API booking whose result is unknown, or that was booked but not recorded here. */
export function ResolveBookingForm({ shipmentId, orderId, trackingCode, consignmentId }: { shipmentId: string; orderId: string; trackingCode: string; consignmentId: string }) {
  const [state, formAction] = useActionState(resolveApiBookingAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [outcome, setOutcome] = useState<"booked" | "not_booked" | null>(trackingCode ? "booked" : null);
  return (
    <div className="space-y-3">
      {/* With a tracking code the courier confirmed the booking, so "not booked" is not an answer. */}
      {trackingCode ? null : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={outcome === "booked" ? "primary" : "outline"} aria-pressed={outcome === "booked"} onClick={() => setOutcome("booked")}>The courier has it</Button>
          <Button size="sm" variant={outcome === "not_booked" ? "primary" : "outline"} aria-pressed={outcome === "not_booked"} onClick={() => setOutcome("not_booked")}>It was not booked</Button>
        </div>
      )}
      {outcome ? (
        <form action={formAction} className="space-y-3">
          <input type="hidden" name="shipmentId" value={shipmentId} />
          <input type="hidden" name="orderId" value={orderId} />
          <input type="hidden" name="outcome" value={outcome} />
          {outcome === "booked" ? (
            <>
              <Field id="rb-code" label="Tracking code" error={errors.trackingCode} hint="From the courier's panel." required>
                {(aria) => <Input {...aria} name="trackingCode" maxLength={80} defaultValue={echoed(state, "trackingCode") ?? trackingCode} />}
              </Field>
              <Field id="rb-consignment" label="Consignment ID (optional)" error={errors.consignmentId}>
                {(aria) => <Input {...aria} name="consignmentId" maxLength={80} defaultValue={echoed(state, "consignmentId") ?? consignmentId} />}
              </Field>
            </>
          ) : (
            <Field id="rb-reason" label="How you checked" error={errors.reason} hint="The order can be booked again afterwards." required>
              {(aria) => <Input {...aria} name="reason" maxLength={200} defaultValue={echoed(state, "reason") ?? ""} placeholder="e.g. Not in the courier's panel" />}
            </Field>
          )}
          <FormAlert state={state} />
          <SubmitButton size="sm" pendingLabel="Saving…">{outcome === "booked" ? "Record the booking" : "Close the attempt"}</SubmitButton>
        </form>
      ) : null}
    </div>
  );
}

interface CancelProps {
  shipmentId: string;
  courier: string;
  /** What recording does (cancellation.rules.ts). */
  path: "CLOSE_BOOKING" | "FAIL_AND_RETURN";
  /** Set only while the courier's API can be asked. */
  api: { kind: "CANCEL" | "RETURN_REQUEST"; note: string } | null;
}

/** One entry for cancelling before pick-up: ask through the API when it can, or record what staff already did. */
export function CancelWithCourierForm({ shipmentId, courier, path, api }: CancelProps) {
  const [open, setOpen] = useState(false);
  const [how, setHow] = useState<"api" | "record">("record");
  const [apiState, apiAction] = useActionState(cancelViaApiAction, null);
  const [state, formAction] = useActionState(cancelWithCourierAction, null);
  const viaApi = api !== null && how === "api";
  if (!open) {
    return (
      <div className="space-y-2">
        <Button size="sm" variant="ghost" className="text-danger" onClick={() => setOpen(true)}>Cancel with the courier…</Button>
        {apiState?.ok ? <FormAlert state={apiState} /> : null}
      </div>
    );
  }
  const current = viaApi ? apiState : state;
  const errors = current && !current.ok ? (current.fieldErrors ?? {}) : {};
  return (
    <div className="space-y-3 rounded-lg border border-danger/40 p-3">
      {api ? (
        <Field id="cancel-how" label="How">
          {(aria) => (
            <Select {...aria} value={how} onChange={(e) => setHow(e.target.value === "api" ? "api" : "record")}>
              <option value="record">Already cancelled in the panel or by phone</option>
              <option value="api">{api.kind === "RETURN_REQUEST" ? "Request the return through the API" : "Cancel through the API"}</option>
            </Select>
          )}
        </Field>
      ) : null}
      <form key={viaApi ? "api" : "record"} action={viaApi ? apiAction : formAction} className="space-y-3">
        <input type="hidden" name="shipmentId" value={shipmentId} />
        {viaApi ? (
          <p className="text-sm text-muted-foreground">{api.note} The order is not cancelled or restocked; the shipment is flagged for review.</p>
        ) : (
          <p className="text-sm text-muted-foreground">
            First cancel it in {courier}&apos;s panel or by phone; nothing is sent from here.{" "}
            {path === "CLOSE_BOOKING"
              ? "The booking is closed. The order stays packed and can be booked again or cancelled."
              : "The order was already shipped here, so it cannot be booked again: it becomes a failed delivery, and recording the return puts the stock back and closes the cash on delivery. If messages are connected, the customer gets the failed delivery message."}
          </p>
        )}
        <Field id="cancel-reason" label="Reason" error={errors.reason} required>
          {(aria) => <Input {...aria} name="reason" maxLength={160} defaultValue={echoed(current, "reason") ?? ""} />}
        </Field>
        {viaApi ? null : (
          <Field id="cancel-ref" label="Courier's reference (optional)" error={errors.reference} hint="Ticket number, or who you spoke to.">
            {(aria) => <Input {...aria} name="reference" maxLength={80} defaultValue={echoed(state, "reference") ?? ""} />}
          </Field>
        )}
        {!viaApi && path === "FAIL_AND_RETURN" ? (
          <label className="flex items-start gap-2 text-sm">
            <Checkbox name="goodsHere" className="mt-0.5" defaultChecked={echoed(state, "goodsHere") === "on"} />
            <span>The parcel is in our warehouse now. Record the return too: this is final and restocks every item.</span>
          </label>
        ) : null}
        <FormAlert state={current} />
        <div className="flex flex-wrap gap-2">
          <SubmitButton size="sm" variant="danger" pendingLabel="Saving…">{!viaApi ? "Record the cancellation" : api.kind === "RETURN_REQUEST" ? "Send the return request" : "Cancel the parcel"}</SubmitButton>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Keep it</Button>
        </div>
      </form>
    </div>
  );
}

const ENV_LABEL = { SANDBOX: "sandbox", ACTIVE: "live" } as const;

/** Connection check and status of one courier. Switching on always runs a new check first. */
export function CourierConnectionForms({ providerId, canCheck, environments, stored, canChange }: { providerId: string; canCheck: boolean; environments: readonly ("SANDBOX" | "ACTIVE")[]; stored: string; canChange: boolean }) {
  const [checkState, checkAction] = useActionState(checkCourierAction, null);
  const [statusState, statusAction] = useActionState(setCourierApiStatusAction, null);
  return (
    <div className="mt-2 space-y-2">
      {canCheck ? null : <p className="text-xs text-muted-foreground">Check and connect are not available: they need this courier&apos;s variables and INTEGRATIONS_ENABLED=true on the server.</p>}
      {canCheck && !canChange ? <p className="text-xs text-muted-foreground">Switching the connection on or off needs the settings.manage permission.</p> : null}
      <div className="flex flex-wrap gap-2">
        {canCheck
          ? environments.map((e) => (
              <form key={e} action={checkAction}>
                <input type="hidden" name="providerId" value={providerId} />
                <input type="hidden" name="environment" value={e} />
                <SubmitButton size="sm" variant="outline" pendingLabel="Checking…">Check connection ({ENV_LABEL[e]})</SubmitButton>
              </form>
            ))
          : null}
        {canChange && canCheck
          ? environments.filter((e) => e !== stored).map((e) => (
              <form key={`on-${e}`} action={statusAction}>
                <input type="hidden" name="providerId" value={providerId} />
                <input type="hidden" name="status" value={e} />
                <SubmitButton size="sm" variant="outline" pendingLabel="Checking…">Check and use {ENV_LABEL[e]}</SubmitButton>
              </form>
            ))
          : null}
        {canChange && stored !== "DISABLED" ? (
          <form action={statusAction}>
            <input type="hidden" name="providerId" value={providerId} />
            <input type="hidden" name="status" value="DISABLED" />
            <SubmitButton size="sm" variant="ghost" className="text-danger" pendingLabel="Saving…">Disable</SubmitButton>
          </form>
        ) : null}
      </div>
      <FormAlert state={checkState} />
      <FormAlert state={statusState} />
    </div>
  );
}
