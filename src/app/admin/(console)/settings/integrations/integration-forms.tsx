"use client";

import { useActionState } from "react";
import { FormAlert } from "@/components/ui/form-alert";
import { SubmitButton } from "@/components/ui/submit-button";
import { checkIntegrationAction, setIntegrationStatusAction } from "./actions";

const ENV_LABEL = { SANDBOX: "sandbox", ACTIVE: "live" } as const;

export interface IntegrationReference {
  kind: string;
  adapter: string;
  canCheck: boolean;
  environments: readonly ("SANDBOX" | "ACTIVE")[];
  storedStatus: string;
}

/** Check, switch on (a new check runs first) and disable one integration. */
export function IntegrationForms({ reference, disabledReason }: { reference: IntegrationReference; /** Why it cannot be checked or switched on now. */ disabledReason: string | null }) {
  const [checkState, checkAction] = useActionState(checkIntegrationAction, null);
  const [statusState, statusAction] = useActionState(setIntegrationStatusAction, null);
  const target = (
    <>
      <input type="hidden" name="kind" value={reference.kind} />
      <input type="hidden" name="adapter" value={reference.adapter} />
    </>
  );
  return (
    <div className="space-y-2">
      {disabledReason ? <p className="text-xs text-muted-foreground">{disabledReason}</p> : null}
      <div className="flex flex-wrap gap-2">
        {reference.canCheck
          ? reference.environments.map((e) => (
              <form key={e} action={checkAction}>
                {target}
                <input type="hidden" name="environment" value={e} />
                <SubmitButton size="sm" variant="outline" pendingLabel="Checking…">Check connection ({ENV_LABEL[e]})</SubmitButton>
              </form>
            ))
          : null}
        {reference.canCheck
          ? reference.environments.filter((e) => e !== reference.storedStatus).map((e) => (
              <form key={`on-${e}`} action={statusAction}>
                {target}
                <input type="hidden" name="status" value={e} />
                <SubmitButton size="sm" variant="outline" pendingLabel="Checking…">Check and use {ENV_LABEL[e]}</SubmitButton>
              </form>
            ))
          : null}
        {reference.storedStatus !== "DISABLED" ? (
          <form action={statusAction}>
            {target}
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
