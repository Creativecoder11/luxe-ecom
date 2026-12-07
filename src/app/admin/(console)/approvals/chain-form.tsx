"use client";

import { Plus, X } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/display";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input, Select } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { MAX_STEPS } from "@/modules/approvals/rules";
import { saveChainAction } from "./actions";

interface StepDraft {
  kind: "ROLE" | "USER";
  id: string;
}

interface Option {
  id: string;
  name: string;
}

export function ChainForm({ chain, roles, users }: { chain?: { id: string; name: string; steps: StepDraft[] }; roles: Option[]; users: Option[] }) {
  const [state, formAction] = useActionState(saveChainAction, null);
  const errors = state && !state.ok ? (state.fieldErrors ?? {}) : {};
  const [name, setName] = useState(chain?.name ?? "");
  const [steps, setSteps] = useState<StepDraft[]>(chain?.steps ?? [{ kind: "ROLE", id: "" }]);
  const update = (i: number, patch: Partial<StepDraft>) => setSteps((list) => list.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <FormAlert state={state} />
      {chain ? <input type="hidden" name="chainId" value={chain.id} /> : null}
      <input type="hidden" name="payload" value={JSON.stringify({ name, steps })} />
      <Card className="p-5">
        <Field id="chain-name" label="Name" error={errors.name} required>
          {(aria) => <Input {...aria} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
      </Card>
      <Card className="space-y-3 p-5">
        <h2 className="font-semibold">Steps, in order</h2>
        {errors.steps ? <p className="text-sm text-danger">{errors.steps}</p> : null}
        {steps.map((step, i) => (
          <div key={i} className="grid grid-cols-[1fr_auto] items-end gap-2 sm:grid-cols-[10rem_1fr_auto]">
            <Field id={`step-kind-${i}`} label={`Step ${i + 1}`} className="col-span-2 sm:col-span-1">
              {(aria) => (
                <Select {...aria} value={step.kind} onChange={(e) => update(i, { kind: e.target.value === "USER" ? "USER" : "ROLE", id: "" })}>
                  <option value="ROLE">Any holder of a role</option>
                  <option value="USER">One person</option>
                </Select>
              )}
            </Field>
            <Field id={`step-id-${i}`} label={step.kind === "ROLE" ? "Role" : "Person"} error={errors[`steps.${i}.id`]}>
              {(aria) => (
                <Select {...aria} value={step.id} onChange={(e) => update(i, { id: e.target.value })}>
                  <option value="">Choose…</option>
                  {(step.kind === "ROLE" ? roles : users).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                </Select>
              )}
            </Field>
            <Button variant="ghost" size="icon" aria-label={`Remove step ${i + 1}`} disabled={steps.length === 1} onClick={() => setSteps((l) => l.filter((_, j) => j !== i))}><X /></Button>
          </div>
        ))}
        {steps.length < MAX_STEPS ? <Button variant="outline" size="sm" onClick={() => setSteps((l) => [...l, { kind: "ROLE", id: "" }])}><Plus /> Add step</Button> : null}
        <p className="text-xs text-muted-foreground">Only roles and staff with the permission to decide approvals are listed.</p>
      </Card>
      <SubmitButton pendingLabel="Saving…">{chain ? "Save chain" : "Create chain"}</SubmitButton>
    </form>
  );
}
