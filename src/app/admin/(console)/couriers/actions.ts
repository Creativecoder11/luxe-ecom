"use server";

import { randomUUID } from "node:crypto";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { requireStaff } from "@/modules/identity/session";
import { bookShipmentViaApi, cancelShipmentViaApi, resolveApiBooking } from "@/modules/shipments/api-booking.service";
import { recordCourierCancellation } from "@/modules/shipments/cancellation.service";
import { checkCourierConnection, setCourierApiStatus } from "@/modules/shipments/provider-connection.service";
import { saveCourierProvider } from "@/modules/shipments/providers";
import { setCourierSlaTarget } from "@/modules/shipments/sla-target.service";
import {
  addRemittanceLine,
  createRemittance,
  reconcileRemittance,
  recordCourierCharge,
  removeRemittanceLine,
  updateRemittanceReceived,
  voidCourierCharge,
  voidRemittance,
} from "@/modules/shipments/remittance.service";
import {
  bookShipment,
  correctShipmentTracking,
  openShipmentException,
  recordShipmentEvent,
  resolveShipmentException,
  runStuckCheck,
} from "@/modules/shipments/shipment.service";

const field = (form: FormData, key: string) => String(form.get(key) ?? "");

/** Manual booking from the order page. Permission (couriers.manage) is checked in the service. */
export async function bookShipmentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await bookShipment(actor, field(form, "orderId"), formToObject(form))), { message: "Shipment booked. The order is now shipped." });
  if (result.ok) refresh();
  return keepValues(result, form, ["providerId", "trackingCode", "consignmentId", "codAmount", "charge", "note"]);
}

// ---------- Courier APIs (connected couriers only; permissions are checked in the services) ----------

export async function bookViaApiAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => bookShipmentViaApi(actor, field(form, "orderId"), formToObject(form)));
  // Also after a failure: an unclear answer leaves a shipment the page must show.
  refresh();
  if (!result.ok) return keepValues({ ...result }, form, ["providerId", "note"]);
  const { trackingCode, finishedEarlier } = result.data!;
  return { ok: true, message: finishedEarlier ? `The earlier booking ${trackingCode} is now recorded.` : `Booked with the courier. Tracking code ${trackingCode}.` };
}

export async function resolveApiBookingAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => resolveApiBooking(actor, field(form, "shipmentId"), formToObject(form)));
  if (!result.ok) return keepValues({ ...result }, form, ["trackingCode", "consignmentId", "reason"]);
  const { shipmentId } = result.data!;
  redirect(shipmentId ? `/admin/couriers/${shipmentId}` : `/admin/orders/${field(form, "orderId")}`);
}

export async function cancelViaApiAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => cancelShipmentViaApi(actor, field(form, "shipmentId"), formToObject(form)));
  if (!result.ok) return keepValues({ ...result }, form, ["reason"]);
  refresh();
  const { courier, kind } = result.data!;
  return { ok: true, message: kind === "RETURN_REQUEST" ? `${courier} has the return request. Record the cancellation here once it is approved.` : `${courier} cancelled the parcel. Record the cancellation here to close it.` };
}

/** Records what staff already cancelled in the courier's panel or by phone. Calls no courier. */
export async function cancelWithCourierAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => recordCourierCancellation(actor, field(form, "shipmentId"), formToObject(form)));
  if (!result.ok) return keepValues({ ...result }, form, ["reason", "reference", "goodsHere"]);
  const { path, orderId, returned } = result.data!;
  if (path === "CLOSE_BOOKING") redirect(`/admin/orders/${orderId}`);
  refresh();
  return { ok: true, message: returned ? "Cancellation and return recorded. The stock is back." : "Cancellation recorded. Record the return when the parcel is in hand." };
}

export async function checkCourierAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await checkCourierConnection(actor, field(form, "providerId"), field(form, "environment"))), { message: "The courier accepted the credentials." });
  refresh();
  return result;
}

export async function setCourierApiStatusAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await setCourierApiStatus(actor, field(form, "providerId"), field(form, "status"))), { message: "Connection status changed." });
  refresh();
  return result;
}

/** A tracking update. On success a fresh idempotency key is handed back for the next update. */
export async function recordShipmentEventAction(_prev: ActionResult<{ nextKey: string }> | null, form: FormData): Promise<ActionResult<{ nextKey: string }>> {
  const actor = await requireStaff();
  const result = await runAction(async () => {
    const r = await recordShipmentEvent(actor, field(form, "shipmentId"), formToObject(form));
    return { nextKey: randomUUID(), duplicate: r.duplicate };
  });
  if (result.ok) {
    refresh();
    return { ok: true, data: { nextKey: result.data!.nextKey }, message: result.data!.duplicate ? "That update was already recorded." : "Update recorded." };
  }
  return keepValues(result, form, ["to", "occurredAt", "location", "note", "exceptionKind"]);
}

export async function correctTrackingAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await correctShipmentTracking(actor, field(form, "shipmentId"), formToObject(form))), { message: "Tracking corrected." });
  if (result.ok) refresh();
  return keepValues(result, form, ["trackingCode", "consignmentId", "reason"]);
}

export async function openExceptionAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await openShipmentException(actor, field(form, "shipmentId"), formToObject(form))), { message: "Exception opened for review." });
  if (result.ok) refresh();
  return keepValues(result, form, ["kind", "note"]);
}

export async function resolveExceptionAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await resolveShipmentException(actor, field(form, "exceptionId"), formToObject(form))), { message: "Exception resolved." });
  if (result.ok) refresh();
  return keepValues(result, form, ["resolution"]);
}

export async function runStuckCheckAction(): Promise<ActionResult<{ opened: number }>> {
  const actor = await requireStaff();
  const result = await runAction(() => runStuckCheck(actor));
  if (!result.ok) return result;
  refresh();
  const { opened, checked, days } = result.data!;
  return { ok: true, data: { opened }, message: opened ? `${opened} shipment(s) flagged: no update for ${days}+ days.` : `Checked ${checked} shipment(s): none newly stuck (threshold ${days} days).` };
}

// ---------- COD remittances and courier charges (couriers.reconcile, checked in the service) ----------

export async function createRemittanceAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => createRemittance(actor, formToObject(form)));
  if (!result.ok) return keepValues(result, form, ["providerId", "statementRef", "statementDate", "received", "note"]);
  redirect(`/admin/couriers/remittances/${result.data!.id}`);
}

export async function addRemittanceLineAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await addRemittanceLine(actor, field(form, "remittanceId"), formToObject(form))), { message: "Line added." });
  if (result.ok) refresh();
  return keepValues(result, form, ["trackingCode", "orderNumber", "collected", "charge", "note"]);
}

export async function removeRemittanceLineAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await removeRemittanceLine(actor, field(form, "lineId"))), { message: "Line removed." });
  if (result.ok) refresh();
  return result;
}

export async function updateRemittanceReceivedAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await updateRemittanceReceived(actor, field(form, "remittanceId"), formToObject(form))), { message: "Amount received saved." });
  if (result.ok) refresh();
  return keepValues(result, form, ["received", "note"]);
}

export async function reconcileRemittanceAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => {
    const r = await reconcileRemittance(actor, field(form, "remittanceId"));
    return void r;
  }, { message: "Statement reconciled. Matched parcels are now remitted." });
  if (result.ok) refresh();
  return result;
}

export async function voidRemittanceAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await voidRemittance(actor, field(form, "remittanceId"), formToObject(form))), { message: "Draft voided." });
  if (result.ok) refresh();
  return keepValues(result, form, ["reason"]);
}

export async function recordCourierChargeAction(_prev: ActionResult<{ nextKey: string }> | null, form: FormData): Promise<ActionResult<{ nextKey: string }>> {
  const actor = await requireStaff();
  const result = await runAction(() => recordCourierCharge(actor, field(form, "shipmentId"), formToObject(form)));
  if (!result.ok) return keepValues(result, form, ["kind", "amount", "note"]);
  refresh();
  return { ok: true, data: { nextKey: randomUUID() }, message: result.data!.duplicate ? "That charge was already recorded." : "Charge recorded." };
}

export async function voidCourierChargeAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await voidCourierCharge(actor, field(form, "chargeId"), formToObject(form))), { message: "Charge voided." });
  if (result.ok) refresh();
  return keepValues(result, form, ["reason"]);
}

/** Delivery target of one courier; an empty value clears it (couriers.manage, checked in the service). */
export async function setCourierSlaTargetAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => setCourierSlaTarget(actor, field(form, "providerId"), { targetDays: field(form, "targetDays") }));
  if (!result.ok) return keepValues({ ...result }, form, ["targetDays"]);
  refresh();
  const days = result.data ?? null;
  return { ok: true, message: days === null ? "Target cleared." : `Target saved: ${days} day${days === 1 ? "" : "s"}.` };
}

export async function saveCourierProviderAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = field(form, "providerId") || null;
  const result = await runAction(
    async () => void (await saveCourierProvider(actor, id, { name: form.get("name") ?? "", active: id ? form.get("active") === "on" : true })),
    { message: id ? "Courier updated." : "Courier added." },
  );
  if (result.ok) refresh();
  return keepValues(result, form, ["name"]);
}
