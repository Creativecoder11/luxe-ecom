"use server";

import { refresh } from "next/cache";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { requireStaff } from "@/modules/identity/session";
import { recheckGatewayPayment, refundViaGateway, resolveGatewayRefund } from "@/modules/payments/gateway-admin.service";

const field = (form: FormData, key: string) => String(form.get(key) ?? "");

export async function recheckGatewayPaymentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => recheckGatewayPayment(actor, field(form, "paymentId")));
  if (!result.ok) return { ok: false, error: result.error };
  refresh();
  const { outcome, message } = result.data!;
  return outcome === "paid" || outcome === "already_paid" ? { ok: true, message } : { ok: false, error: message };
}

export async function refundViaGatewayAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => refundViaGateway(actor, field(form, "refundId")));
  refresh();
  return result.ok ? { ok: true, message: result.data!.message } : { ok: false, error: result.error };
}

export async function resolveGatewayRefundAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await resolveGatewayRefund(actor, field(form, "refundId"), formToObject(form))), { message: "Refund result recorded." });
  if (result.ok) refresh();
  return keepValues(result, form, ["providerRef", "reason"]);
}
