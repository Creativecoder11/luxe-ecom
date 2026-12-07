"use server";

import { refresh } from "next/cache";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { requireStaff } from "@/modules/identity/session";
import { assignOrder } from "@/modules/orders/assignment.service";
import { checkOrderRisk, flagOrder, resolveRiskFlag } from "@/modules/orders/risk.service";
import { recordAdvance, voidAdvance } from "@/modules/payments/advance.service";

const orderId = (form: FormData) => String(form.get("orderId") ?? "");

/** Advance on a COD order (payments.advance and the switch are checked in the service). */
export async function recordAdvanceAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => recordAdvance(actor, orderId(form), formToObject(form)));
  if (!result.ok) return keepValues({ ok: false, error: result.error, fieldErrors: result.fieldErrors }, form, ["amount", "method", "reference"]);
  refresh();
  return { ok: true, message: result.data!.existing ? "This advance was already recorded." : "Advance recorded. The courier collects the rest." };
}

export async function voidAdvanceAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => voidAdvance(actor, orderId(form), formToObject(form)), { message: "Advance taken back. The full amount is collected on delivery." });
  if (result.ok) refresh();
  return keepValues(result, form, ["reason"]);
}

export async function assignOrderAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await assignOrder(actor, orderId(form), { assigneeId: form.get("assigneeId") ?? "" })), { message: "Assignment saved." });
  if (result.ok) refresh();
  return result;
}

export async function checkOrderRiskAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => checkOrderRisk(actor, orderId(form)));
  if (!result.ok) return result;
  refresh();
  return { ok: true, message: result.data ? `${result.data} thing(s) to look at.` : "Nothing unusual found." };
}

export async function flagOrderAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => flagOrder(actor, orderId(form), { note: form.get("note") ?? "" }), { message: "Order flagged." });
  if (result.ok) refresh();
  return keepValues(result, form, ["note"]);
}

export async function resolveRiskFlagAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const status = form.get("status") === "CONFIRMED" ? "CONFIRMED" : "CLEARED";
  const result = await runAction(() => resolveRiskFlag(actor, orderId(form), String(form.get("flagId") ?? ""), { status, note: form.get("note") ?? "" }), { message: status === "CLEARED" ? "Flag cleared." : "Flag confirmed." });
  if (result.ok) refresh();
  return keepValues(result, form, ["note"]);
}
