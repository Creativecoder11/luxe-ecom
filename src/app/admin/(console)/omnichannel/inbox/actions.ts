"use server";

import { refresh } from "next/cache";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { assignConversation, checkMeta, createLeadFromConversation, linkConversationCustomer, linkConversationLead, replyToConversation, sendTemplateReply, setConversationClosed, setMetaStatus } from "@/modules/channels/inbox.service";
import { requireStaff } from "@/modules/identity/session";

const str = (form: FormData, key: string) => String(form.get(key) ?? "");

async function run(form: FormData, fn: () => Promise<unknown>, message: string, keep: string[] = []): Promise<ActionResult> {
  const result = await runAction(async () => void (await fn()), { message });
  if (result.ok) refresh();
  return keepValues(result, form, keep);
}

/** Permissions, the module switch and the connection are enforced in the service. */
export async function replyAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => replyToConversation(actor, str(form, "conversationId"), { body: form.get("body") }), "Reply sent.", ["body"]);
}

export async function sendTemplateAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => sendTemplateReply(actor, str(form, "conversationId"), formToObject(form)), "Template sent.", ["template", "values"]);
}

export async function assignConversationAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => assignConversation(actor, str(form, "conversationId"), str(form, "assigneeId")), "Assigned.");
}

export async function closeConversationAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  const closed = str(form, "closed") === "true";
  return run(form, () => setConversationClosed(actor, str(form, "conversationId"), closed), closed ? "Conversation closed." : "Conversation reopened.");
}

export async function linkCustomerAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => linkConversationCustomer(actor, str(form, "conversationId"), formToObject(form)), "Customer link saved.", ["phone"]);
}

export async function linkLeadAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => linkConversationLead(actor, str(form, "conversationId"), formToObject(form)), "Lead link saved.", ["number"]);
}

export async function createLeadFromConversationAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => createLeadFromConversation(actor, str(form, "conversationId"), formToObject(form)), "Lead created and linked.", ["name", "phone", "email", "interest"]);
}

export async function checkMetaAction(): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => checkMeta(actor), { message: "Meta answered: connection verified. Nothing was sent." });
  refresh(); // a failed check is recorded too
  return result;
}

export async function setMetaStatusAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => setMetaStatus(actor, formToObject(form)), "Connection updated.");
}
