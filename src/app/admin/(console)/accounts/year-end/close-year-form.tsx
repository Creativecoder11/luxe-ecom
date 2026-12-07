"use client";

import { useActionState, useState } from "react";
import { FormAlert } from "@/components/ui/form-alert";
import { Checkbox } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { closeYearAction } from "../actions";

/** Posting the closing entry is final for the year; unposted documents must be confirmed first. */
export function CloseYearForm({ startsOn, endsOn, unposted, unpostedDigest }: { startsOn: string; endsOn: string; unposted: number; unpostedDigest: string }) {
  const [state, formAction] = useActionState(closeYearAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [confirmed, setConfirmed] = useState(false);
  return (
    <form action={formAction} className="space-y-3" noValidate onSubmit={(e) => { if (!window.confirm(`Close the year ${startsOn} to ${endsOn}? The closing entry is posted and the open periods of the year are closed.`)) e.preventDefault(); }}>
      <input type="hidden" name="startsOn" value={startsOn} />
      <input type="hidden" name="endsOn" value={endsOn} />
      <input type="hidden" name="unpostedDigest" value={unpostedDigest} />
      {unposted ? (
        <>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox name="acknowledge" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
            <span>I checked the {unposted} unposted {unposted === 1 ? "document" : "documents"} listed here. {unposted === 1 ? "It stays" : "They stay"} out of this year.</span>
          </label>
          {errors.acknowledge ? <p className="text-sm text-danger">{errors.acknowledge}</p> : null}
        </>
      ) : null}
      <FormAlert state={state} />
      <SubmitButton pendingLabel="Closing…">Close the year</SubmitButton>
    </form>
  );
}
