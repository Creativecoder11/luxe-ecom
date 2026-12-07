"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { SubmitButton } from "@/components/ui/submit-button";
import { checkProviderAction, setProviderStatusAction } from "./actions";

const SWITCHES = [
  { status: "SANDBOX", label: "Switch on for testing", note: "Messages are really sent, with the key you configured. Ignored in production." },
  { status: "ACTIVE", label: "Switch on", note: "Customers will receive order messages from now on." },
  { status: "DISABLED", label: "Switch off", note: "Messages will be recorded as not sent." },
] as const;

/** Checks the connection, and switches a verified provider on or off after a confirmation. */
export function ProviderForms({ channel, status, canSwitchOn }: { channel: "SMS" | "EMAIL"; status: string; canSwitchOn: boolean }) {
  const [checkState, checkAction] = useActionState(checkProviderAction, null);
  const [switchState, switchAction] = useActionState(setProviderStatusAction, null);
  const [target, setTarget] = useState<(typeof SWITCHES)[number] | null>(null);
  const on = status === "SANDBOX" || status === "ACTIVE";
  const options = SWITCHES.filter((s) => s.status !== status && (s.status === "DISABLED" ? on : canSwitchOn));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <form action={checkAction}>
          <input type="hidden" name="channel" value={channel} />
          <SubmitButton size="sm" variant="outline" pendingLabel="Checking…">Check connection</SubmitButton>
        </form>
        {options.map((s) => <Button key={s.status} size="sm" variant="ghost" onClick={() => setTarget(s)}>{s.label}…</Button>)}
      </div>
      <FormAlert state={checkState} />
      {target && target.status !== status ? (
        <form action={switchAction} className="space-y-2 rounded-lg border border-border p-3">
          <input type="hidden" name="channel" value={channel} />
          <input type="hidden" name="status" value={target.status} />
          <p className="text-sm">{target.note}</p>
          <div className="flex gap-2">
            <SubmitButton size="sm" variant={target.status === "DISABLED" ? "danger" : "primary"} pendingLabel="Saving…">{target.label}</SubmitButton>
            <Button size="sm" variant="ghost" onClick={() => setTarget(null)}>Back</Button>
          </div>
        </form>
      ) : null}
      <FormAlert state={switchState} />
    </div>
  );
}
