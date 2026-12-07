"use server";

import { refresh } from "next/cache";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { requireStaff } from "@/modules/identity/session";
import { assignTraceability, recordTraceability, removeTraceability, unassignTraceability } from "@/modules/inventory/traceability.service";

export async function recordTraceabilityAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => recordTraceability(actor, formToObject(form)));
  if (!result.ok) return keepValues({ ...result }, form, ["goodsReceiptId", "batchNo", "lotNo", "expiryDate", "quantity", "serials", "warrantyMonths"]);
  refresh();
  return { ok: true, message: `Recorded ${result.data!.units} unit${result.data!.units === 1 ? "" : "s"}.` };
}

export async function assignTraceabilityAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => assignTraceability(actor, String(form.get("recordId") ?? ""), formToObject(form)));
  if (!result.ok) return keepValues({ ...result }, form, ["orderNumber", "quantity"]);
  refresh();
  return { ok: true, message: `Linked to ${result.data!.orderNumber}.` };
}

export async function traceabilityRecordAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = String(form.get("recordId") ?? "");
  const op = String(form.get("op") ?? "");
  const result = await runAction(async () => {
    if (op === "unassign") return unassignTraceability(actor, id);
    if (op === "remove") return removeTraceability(actor, id, { reason: form.get("reason") ?? "" });
    throw new ValidationError("Unknown action.");
  });
  if (result.ok) refresh();
  return keepValues(result, form, ["reason"]);
}
