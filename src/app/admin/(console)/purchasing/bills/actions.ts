"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { requireStaff } from "@/modules/identity/session";
import { createBill, recordSupplierPayment, voidBill } from "@/modules/purchasing/bill.service";

const field = (form: FormData, key: string) => String(form.get(key) ?? "");

export async function createBillAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => {
    const raw = form.get("payload");
    if (typeof raw !== "string") throw new ValidationError("The form data was incomplete.");
    return createBill(actor, JSON.parse(raw));
  });
  if (!result.ok) return result;
  redirect(`/admin/purchasing/bills/${result.data!.id}?created=1`);
}

export async function recordSupplierPaymentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => recordSupplierPayment(actor, field(form, "billId"), formToObject(form)));
  if (!result.ok) return keepValues<void>(result, form, ["amount", "method", "paidOn", "reference"]);
  refresh();
  return { ok: true, message: result.data!.duplicate ? "That payment was already recorded." : "Payment recorded." };
}

export async function voidBillAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await voidBill(actor, field(form, "billId"), formToObject(form))), { message: "Bill voided." });
  if (result.ok) refresh();
  return keepValues(result, form, ["reason"]);
}
