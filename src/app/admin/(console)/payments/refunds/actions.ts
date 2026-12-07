"use server";

import { refresh } from "next/cache";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { requireStaff } from "@/modules/identity/session";
import { closeRefund, markRefundPaidOut, requestRefund } from "@/modules/payments/refund.service";

const refundId = (form: FormData) => String(form.get("refundId") ?? "");

export async function requestRefundAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await requestRefund(actor, String(form.get("orderId") ?? ""), formToObject(form))), { message: "Refund requested. Record the payout when the money is sent." });
  if (result.ok) refresh();
  return keepValues(result, form, ["amount", "reason", "method", "paymentId", "returnId"]);
}

export async function markRefundPaidOutAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => markRefundPaidOut(actor, refundId(form), { reference: form.get("reference") ?? "" }), { message: "Payout recorded." });
  if (result.ok) refresh();
  return keepValues(result, form, ["reference"]);
}

export async function closeRefundAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const to = form.get("to") === "FAILED" ? "FAILED" : "CANCELLED";
  const result = await runAction(() => closeRefund(actor, refundId(form), to, { reason: form.get("reason") ?? "" }), { message: to === "FAILED" ? "Refund marked as failed." : "Refund cancelled." });
  if (result.ok) refresh();
  return keepValues(result, form, ["reason"]);
}
