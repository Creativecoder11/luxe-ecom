"use server";

import { refresh } from "next/cache";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { requireStaff } from "@/modules/identity/session";
import { checkMessagingProvider, retryDispatch, retryOutboxEvent, runQueueNow, saveTemplate, setMessageLocale, setMessagingProviderStatus } from "@/modules/messaging/admin.service";

const field = (form: FormData, key: string) => String(form.get(key) ?? "");

/** Permissions (messaging.manage) and rate limits are enforced in the service. */
export async function retryDispatchAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => retryDispatch(actor, field(form, "dispatchId")));
  if (!result.ok) return result;
  refresh();
  return { ok: true, message: result.data === "UNCONFIGURED" ? "Still no provider configured: nothing was sent." : `Retried: ${result.data}.` };
}

export async function retryOutboxEventAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await retryOutboxEvent(actor, field(form, "eventId"))), { message: "Event queued again." });
  if (result.ok) refresh();
  return result;
}

export async function runQueueNowAction(): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => runQueueNow(actor));
  if (!result.ok) return result;
  refresh();
  const r = result.data!;
  return { ok: true, message: r.claimed ? `Processed ${r.claimed} event(s): ${r.succeeded} done, ${r.failed} will retry, ${r.dead} dead-lettered.` : "The queue is empty." };
}

export async function checkProviderAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => checkMessagingProvider(actor, form.get("channel")), { message: "The provider answered: connection verified. Nothing was sent." });
  refresh(); // a failed check is recorded too
  return result;
}

export async function setProviderStatusAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => setMessagingProviderStatus(actor, formToObject(form)), { message: "Provider updated." });
  if (result.ok) refresh();
  return result;
}

export async function setMessageLocaleAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => setMessageLocale(actor, formToObject(form)), { message: "Language saved. New messages use it." });
  if (result.ok) refresh();
  return result;
}

export async function saveTemplateAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const restore = form.get("intent") === "restore";
  const result = await runAction(
    async () => void (await saveTemplate(actor, { ...formToObject(form), active: form.get("active") === "on", restoreDefault: restore })),
    { message: restore ? "Default restored." : "Template saved." },
  );
  if (result.ok) refresh();
  return keepValues(result, form, ["subject", "body"]);
}
