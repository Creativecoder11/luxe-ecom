"use client";

import { useActionState, useState } from "react";
import { echoed } from "@/lib/action-result";
import { Button } from "@/components/ui/button";
import { FormAlert } from "@/components/ui/form-alert";
import { Field, Input } from "@/components/ui/form-controls";
import { SubmitButton } from "@/components/ui/submit-button";
import { answerQuoteAction } from "./actions";

/** Accept or reject a sent quote, each with a confirmation. `version` is the quote as it is shown here. */
export function QuoteAnswerForm({ quoteId, version, total }: { quoteId: string; version: string; total: string }) {
  const [state, formAction] = useActionState(answerQuoteAction, null);
  const [answer, setAnswer] = useState<"ACCEPTED" | "REJECTED" | null>(null);
  if (!answer) {
    return (
      <div className="space-y-2">
        <FormAlert state={state} />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setAnswer("ACCEPTED")}>Accept quote…</Button>
          <Button size="sm" variant="outline" onClick={() => setAnswer("REJECTED")}>Reject quote…</Button>
        </div>
      </div>
    );
  }
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <input type="hidden" name="quoteId" value={quoteId} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="to" value={answer} />
      <FormAlert state={state} />
      {answer === "ACCEPTED" ? (
        <p className="text-sm">You accept this quote for {total}. We then prepare the order and confirm delivery with you.</p>
      ) : (
        <Field id={`qa-reason-${quoteId}`} label="Reason (optional)">
          {(aria) => <Input {...aria} name="reason" maxLength={300} defaultValue={echoed(state, "reason") ?? ""} />}
        </Field>
      )}
      <div className="flex flex-wrap gap-2">
        <SubmitButton size="sm" variant={answer === "ACCEPTED" ? "primary" : "danger"} pendingLabel="Sending…">{answer === "ACCEPTED" ? "Accept quote" : "Reject quote"}</SubmitButton>
        <Button size="sm" variant="ghost" onClick={() => setAnswer(null)}>Back</Button>
      </div>
    </form>
  );
}
