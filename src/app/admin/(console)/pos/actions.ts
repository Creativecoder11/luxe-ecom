"use server";

import { refresh } from "next/cache";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { requireStaff } from "@/modules/identity/session";
import type { PosItem } from "@/modules/pos/rules";
import { completeSale, returnSale, searchPosItems, type PosSaleResult } from "@/modules/pos/sale.service";
import { saveLocation, saveRegister } from "@/modules/pos/setup.service";
import { closeShift, openShift } from "@/modules/pos/shift.service";

const field = (form: FormData, key: string) => String(form.get(key) ?? "");

function payload(form: FormData): unknown {
  try {
    return JSON.parse(field(form, "payload"));
  } catch {
    throw new ValidationError("The form data was incomplete. Reload the page and try again.");
  }
}

/** Lookup for the sell screen (scan or search). Reads only. */
export async function searchPosItemsAction(query: string): Promise<ActionResult<{ exact: PosItem | null; items: PosItem[] }>> {
  const actor = await requireStaff();
  return runAction(() => searchPosItems(actor, query));
}

export async function completeSaleAction(_prev: ActionResult<PosSaleResult> | null, form: FormData): Promise<ActionResult<PosSaleResult>> {
  const actor = await requireStaff();
  return runAction(() => completeSale(actor, payload(form)));
}

export async function openShiftAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await openShift(actor, formToObject(form))), { message: "Shift opened." });
  if (result.ok) refresh();
  return keepValues(result, form, ["registerId", "openingFloat"]);
}

export async function closeShiftAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await closeShift(actor, field(form, "shiftId"), formToObject(form))), { message: "Shift closed." });
  if (result.ok) refresh();
  return keepValues(result, form, ["countedCash", "note"]);
}

export async function returnSaleAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => returnSale(actor, field(form, "orderId"), payload(form)));
  if (!result.ok) return result;
  refresh();
  const r = result.data!;
  return { ok: true, message: r.existing ? `Return ${r.number} was already recorded.` : `Return ${r.number} recorded. ${r.refundMinor > 0 ? `Give the customer ${formatMoney(r.refundMinor)} in cash.` : "Nothing is left to refund."}` };
}

export async function saveLocationAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await saveLocation(actor, field(form, "locationId") || null, { ...formToObject(form), isActive: form.get("isActive") === "on" })), { message: "Location saved." });
  if (result.ok) refresh();
  return keepValues(result, form, ["code", "name", "address", "phone"]);
}

export async function saveRegisterAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await saveRegister(actor, field(form, "registerId") || null, { ...formToObject(form), isActive: form.get("isActive") === "on" })), { message: "Register saved." });
  if (result.ok) refresh();
  return keepValues(result, form, ["code", "name"]);
}
