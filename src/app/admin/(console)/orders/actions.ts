"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { requireStaff } from "@/modules/identity/session";
import { issueInvoice } from "@/modules/invoices/invoice.service";
import { createManualOrder } from "@/modules/orders/manual-order";
import { addOrderNote, bulkChangeOrderStatus, changeOrderStatus, updateTracking } from "@/modules/orders/order-workflow";
import { reReserveOrderStock } from "@/modules/orders/reservation-expiry";
import { recordPaymentOperation } from "@/modules/payments/payment.service";
import { createReturn } from "@/modules/returns/return.service";

const id = (form: FormData) => String(form.get("orderId") ?? "");

export async function changeOrderStatusAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => {
    const r = await changeOrderStatus(actor, id(form), formToObject(form));
    return void r;
  }, { message: "Order status updated." });
  if (result.ok) refresh();
  return keepValues(result, form, ["note", "courierName", "trackingCode", "cancelReason"]);
}

export async function bulkOrderStatusAction(_prev: ActionResult<{ changed: string[]; failed: { number: string; reason: string }[] }> | null, form: FormData) {
  const actor = await requireStaff();
  const ids = form.getAll("orderIds").map(String);
  const result = await runAction(() => bulkChangeOrderStatus(actor, ids, { to: form.get("to") ?? "", note: "Bulk status change", cancelReason: form.get("cancelReason") ?? "" }));
  if (result.ok) {
    refresh();
    const { changed, failed } = result.data!;
    return { ...result, message: `${changed.length} order(s) updated${failed.length ? `; ${failed.length} skipped: ${failed.map((f) => `${f.number} (${f.reason})`).join("; ")}` : "."}` };
  }
  return result;
}

export async function addOrderNoteAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await addOrderNote(actor, id(form), { body: form.get("body") ?? "" })), { message: "Note added." });
  if (result.ok) refresh();
  return keepValues(result, form, ["body"]);
}

export async function updateTrackingAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await updateTracking(actor, id(form), formToObject(form))), { message: "Tracking updated." });
  if (result.ok) refresh();
  return keepValues(result, form, ["courierName", "trackingCode"]);
}

/** Staff review after reservation expiry (D-050): reserve the stock again, all lines or nothing. */
export async function reReserveStockAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await reReserveOrderStock(actor, id(form))), { message: "Stock reserved again. The order can now be confirmed." });
  if (result.ok) refresh();
  return result;
}

export async function paymentOperationAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await recordPaymentOperation(actor, id(form), formToObject(form))), { message: "Payment updated." });
  if (result.ok) refresh();
  return result;
}

export async function issueInvoiceAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => issueInvoice(actor, id(form)));
  if (!result.ok) return result;
  redirect(`/admin/invoices/${result.data!.invoice.id}`);
}

export async function createManualOrderAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => {
    const raw = form.get("payload");
    if (typeof raw !== "string") throw new ValidationError("The form data was incomplete.");
    return createManualOrder(actor, JSON.parse(raw));
  });
  if (!result.ok) return result;
  redirect(`/admin/orders/${result.data!.id}?created=1`);
}

export async function createReturnAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const lines = form.getAll("orderItemId").map((orderItemId, i) => ({ orderItemId: String(orderItemId), quantity: form.getAll("quantity")[i] ?? "0" }));
  const result = await runAction(() => createReturn(actor, id(form), { reason: form.get("reason") ?? "", note: form.get("note") ?? "", lines }));
  if (!result.ok) return keepValues(result, form, ["reason", "note"]);
  redirect(`/admin/returns/${result.data!.id}`);
}
