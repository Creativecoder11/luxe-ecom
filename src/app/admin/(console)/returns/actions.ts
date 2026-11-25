"use server";

import { refresh } from "next/cache";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { requireStaff } from "@/modules/identity/session";
import { approveReturn, completeReturn, markReturnReceived, rejectReturn } from "@/modules/returns/return.service";

export async function returnDecisionAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = String(form.get("returnId") ?? "");
  const op = String(form.get("op") ?? "");
  const note = { note: form.get("note") ?? "" };
  const result = await runAction(async () => {
    if (op === "approve") return void (await approveReturn(actor, id, note));
    if (op === "reject") return void (await rejectReturn(actor, id, note));
    if (op === "receive") return void (await markReturnReceived(actor, id));
    throw new ValidationError("Unknown action.");
  }, { message: op === "approve" ? "Return approved." : op === "reject" ? "Return rejected." : "Parcel marked as received." });
  if (result.ok) refresh();
  return keepValues(result, form, ["note"]);
}

export async function completeReturnAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = String(form.get("returnId") ?? "");
  const raw = formToObject(form);
  const conditions: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) if (key.startsWith("condition.") && typeof value === "string" && value) conditions[key.slice("condition.".length)] = value;
  const result = await runAction(async () => {
    const r = await completeReturn(actor, id, { conditions, resolution: raw.resolution ?? "", refund: raw.refund ?? "", note: raw.note ?? "" });
    return void r;
  }, { message: "Return completed." });
  if (result.ok) refresh();
  return keepValues(result, form, ["resolution", "refund", "note"]);
}
