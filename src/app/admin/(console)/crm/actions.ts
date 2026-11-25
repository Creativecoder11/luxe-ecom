"use server";

import { refresh } from "next/cache";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { addCustomerIdentity, addCustomerNote, recordConsentByStaff, removeCustomerIdentity, setCustomerTags, updateCustomerProfileByStaff } from "@/modules/crm/customer-360";
import { assignLead, createLead, createTask, moveLead, moveTask } from "@/modules/crm/work.service";
import { requireStaff } from "@/modules/identity/session";

const str = (form: FormData, key: string) => String(form.get(key) ?? "");

async function run(form: FormData, fn: () => Promise<unknown>, message: string, keep: string[] = []): Promise<ActionResult> {
  const result = await runAction(async () => void (await fn()), { message });
  if (result.ok) refresh();
  return keepValues(result, form, keep);
}

export async function updateCustomerAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => updateCustomerProfileByStaff(actor, str(form, "customerId"), formToObject(form)), "Customer saved.", ["name", "email"]);
}

export async function addCustomerNoteAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => addCustomerNote(actor, str(form, "customerId"), { body: form.get("body") }), "Note added.", ["body"]);
}

export async function setCustomerTagsAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  const tags = str(form, "tags").split(",").map((t) => t.trim()).filter(Boolean);
  return run(form, () => setCustomerTags(actor, str(form, "customerId"), { tags }), "Tags saved.", ["tags"]);
}

export async function addIdentityAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => addCustomerIdentity(actor, str(form, "customerId"), { type: form.get("type"), value: form.get("value"), verified: form.get("verified") === "on" }), "Contact added.", ["value"]);
}

export async function removeIdentityAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => removeCustomerIdentity(actor, str(form, "customerId"), str(form, "identityId")), "Contact removed.");
}

export async function recordConsentAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  const [channel, purpose] = str(form, "consent").split(":");
  return run(form, () => recordConsentByStaff(actor, str(form, "customerId"), { channel, purpose, granted: str(form, "granted") === "yes", source: form.get("source") }), "Consent recorded.", ["source"]);
}

export async function createLeadAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => createLead(actor, formToObject(form)), "Lead added.", ["name", "phone", "email", "interest"]);
}

export async function moveLeadAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => moveLead(actor, str(form, "leadId"), { stage: form.get("stage"), lostReason: form.get("lostReason") ?? "" }), "Lead updated.", ["lostReason"]);
}

export async function assignLeadAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => assignLead(actor, str(form, "leadId"), str(form, "assigneeId")), "Lead assigned.");
}

export async function createTaskAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => createTask(actor, formToObject(form)), "Follow-up assigned.", ["title", "notes", "dueAt"]);
}

export async function moveTaskAction(_p: ActionResult | null, form: FormData) {
  const actor = await requireStaff();
  return run(form, () => moveTask(actor, str(form, "taskId"), { status: form.get("status") }), "Task updated.");
}
