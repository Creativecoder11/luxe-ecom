"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { assignDealerRep, createDealer, saveRoute, setDealerStatus } from "@/modules/distribution/dealer.service";
import { requireStaff } from "@/modules/identity/session";

export async function createDealerAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => createDealer(actor, formToObject(form)));
  if (!result.ok) return keepValues(result, form, ["accountId", "code", "salesRepId"]);
  redirect(`/admin/dealers/${result.data!.id}`);
}

export async function dealerRepAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await assignDealerRep(actor, String(form.get("dealerId") ?? ""), formToObject(form))), { message: "Sales rep saved." });
  if (result.ok) refresh();
  return keepValues(result, form, ["salesRepId"]);
}

export async function dealerStatusAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await setDealerStatus(actor, String(form.get("dealerId") ?? ""), formToObject(form))), { message: "Status changed." });
  if (result.ok) refresh();
  return keepValues(result, form, ["reason"]);
}

export async function saveRouteAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = String(form.get("routeId") ?? "") || null;
  const result = await runAction(async () => {
    const raw = form.get("payload");
    if (typeof raw !== "string") throw new ValidationError("The form data was incomplete.");
    await saveRoute(actor, id, JSON.parse(raw));
  }, { message: "Route saved." });
  if (result.ok) refresh();
  return result;
}
