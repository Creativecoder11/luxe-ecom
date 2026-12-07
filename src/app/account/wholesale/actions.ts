"use server";

import { refresh } from "next/cache";
import { keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { getBusinessId } from "@/modules/business/context";
import { requireCustomer } from "@/modules/identity/session";
import { answerQuote, requestQuote } from "@/modules/wholesale/portal.service";

export async function requestQuoteAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const user = await requireCustomer("/account/wholesale");
  const result = await runAction(async () => {
    const raw = form.get("payload");
    if (typeof raw !== "string") throw new ValidationError("The form data was incomplete.");
    return requestQuote(await getBusinessId(), user.id, JSON.parse(raw));
  });
  if (!result.ok) return keepValues(result, form, []);
  refresh();
  return { ok: true, message: `Request ${result.data!.number} received. We will prepare your quote.` };
}

export async function answerQuoteAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const user = await requireCustomer("/account/wholesale");
  const result = await runAction(async () => answerQuote(await getBusinessId(), user.id, String(form.get("quoteId") ?? ""), { to: form.get("to"), reason: form.get("reason") ?? "", version: form.get("version") }));
  if (!result.ok) return keepValues(result, form, ["reason"]);
  refresh();
  const { number, to } = result.data!;
  return { ok: true, message: to === "ACCEPTED" ? `Quote ${number} accepted. We will prepare your order.` : `Quote ${number} rejected.` };
}
