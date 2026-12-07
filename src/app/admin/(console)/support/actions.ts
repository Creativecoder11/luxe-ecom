"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { requireStaff } from "@/modules/identity/session";
import { logCall } from "@/modules/support/call.service";
import { isAssignedOnly } from "@/modules/identity/scope";
import { saveReplyTemplate } from "@/modules/support/reply-template.service";
import { createTicketByStaff, escalateTicket, replyAsStaff, updateTicket } from "@/modules/support/ticket.service";

const str = (form: FormData, key: string) => String(form.get(key) ?? "");

export async function createTicketAction(_p: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => createTicketByStaff(actor, formToObject(form)));
  if (!result.ok) return keepValues(result, form, ["subject", "body"]);
  redirect(`/admin/support/${result.data!.id}`);
}

export async function replyTicketAction(_p: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const internal = form.get("internal") === "on";
  const result = await runAction(
    async () => void (await replyAsStaff(actor, str(form, "ticketId"), { body: form.get("body"), internal, waitForCustomer: form.get("waitForCustomer") === "on" })),
    { message: internal ? "Internal note added." : "Reply added." },
  );
  if (result.ok) refresh();
  return keepValues(result, form, ["body"]);
}

export async function updateTicketAction(_p: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const raw = formToObject(form);
  const result = await runAction(
    async () => void (await updateTicket(actor, str(form, "ticketId"), { status: raw.status || undefined, priority: raw.priority || undefined, assigneeId: raw.assigneeId === undefined ? undefined : String(raw.assigneeId) })),
    { message: "Ticket updated." },
  );
  if (result.ok) refresh();
  return result;
}

export async function escalateTicketAction(_p: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => escalateTicket(actor, str(form, "ticketId"), formToObject(form)), { message: "Ticket escalated. They have it now, with a follow-up." });
  if (!result.ok) return keepValues(result, form, ["assigneeId", "reason"]);
  // Staff limited to their own records no longer see a ticket they handed over.
  if (await isAssignedOnly(actor)) redirect("/admin/support");
  refresh();
  return result;
}

export async function saveReplyTemplateAction(_p: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => saveReplyTemplate(actor, str(form, "templateId") || null, { ...formToObject(form), active: form.get("active") === "on" }), { message: "Template saved." });
  if (result.ok) refresh();
  return keepValues(result, form, ["title", "body"]);
}

export async function logCallAction(_p: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => logCall(actor, formToObject(form)));
  if (!result.ok) return keepValues(result, form, ["phone", "summary", "durationMinutes", "callbackAt"]);
  refresh();
  const r = result.data!;
  const message = ["Call logged.", r.confirmedOrder ? "The order is now confirmed." : null, r.callbackTask ? "A callback follow-up was added to your tasks." : null, r.suggestCancel ? "Open the order to cancel it if the customer confirmed that." : null].filter(Boolean).join(" ");
  return { ok: true, message };
}
