"use server";

import { refresh } from "next/cache";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { accrueCommissions, moveCommission } from "@/modules/distribution/commission.service";
import { createSalesRep, updateSalesRep } from "@/modules/distribution/rep.service";
import { requireStaff } from "@/modules/identity/session";

export async function createSalesRepAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await createSalesRep(actor, formToObject(form))), { message: "Sales rep added." });
  if (result.ok) refresh();
  return keepValues(result, form, ["userId", "code", "rate"]);
}

export async function updateSalesRepAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await updateSalesRep(actor, String(form.get("repId") ?? ""), { rate: form.get("rate") ?? "", isActive: form.get("isActive") === "on" })), { message: "Sales rep saved." });
  if (result.ok) refresh();
  return keepValues(result, form, ["rate", "isActive"]);
}

export async function accrueCommissionsAction(): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => accrueCommissions(actor));
  if (!result.ok) return result;
  refresh();
  const { accrued, reduced, reversed, more } = result.data!;
  return { ok: true, message: `${accrued} accrued, ${reduced} reduced for returns, ${reversed} reversed.${more ? " More orders are waiting: run it again." : ""}` };
}

export async function moveCommissionAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await moveCommission(actor, String(form.get("commissionId") ?? ""), formToObject(form))), { message: "Commission updated." });
  if (result.ok) refresh();
  return keepValues(result, form, ["reference", "reason"]);
}
