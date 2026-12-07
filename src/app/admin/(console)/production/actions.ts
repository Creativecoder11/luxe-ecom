"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { requireStaff } from "@/modules/identity/session";
import { activateBom, cancelWorkOrder, completeWorkOrder, consumeMaterials, createBom, createBomVersion, createWorkOrder, recordQuality, releaseWorkOrder, retireBom, startWorkOrder, updateBomDraft } from "@/modules/production/production.service";

const text = (form: FormData, key: string) => String(form.get(key) ?? "");
const keep = (result: ActionResult, form: FormData): ActionResult => keepValues(result, form, [...form.keys()].filter((k) => !k.startsWith("$")));

function payload(form: FormData): unknown {
  const raw = form.get("payload");
  if (typeof raw !== "string") throw new ValidationError("The form data was incomplete.");
  return JSON.parse(raw);
}

export async function saveBomAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = text(form, "bomId");
  const result = await runAction(async () => {
    const input = payload(form);
    if (!id) return (await createBom(actor, input)).id;
    await updateBomDraft(actor, id, input);
    return id;
  });
  if (!result.ok) return { ok: false, error: result.error, fieldErrors: result.fieldErrors };
  if (!id) redirect(`/admin/production/boms/${result.data!}`);
  refresh();
  return { ok: true, message: "Draft saved." };
}

export async function bomStatusAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = text(form, "bomId");
  const op = text(form, "op");
  const result = await runAction(async () => {
    if (op === "activate") return void (await activateBom(actor, id));
    if (op === "retire") return void (await retireBom(actor, id));
    throw new ValidationError("Unknown action.");
  }, { message: op === "activate" ? "This version is now active." : "This version is retired." });
  if (result.ok) refresh();
  return result;
}

export async function newBomVersionAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => createBomVersion(actor, text(form, "bomId")));
  if (!result.ok) return { ok: false, error: result.error };
  redirect(`/admin/production/boms/${result.data!.id}`);
}

export async function createWorkOrderAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => createWorkOrder(actor, formToObject(form)));
  if (!result.ok) return keep({ ok: false, error: result.error, fieldErrors: result.fieldErrors }, form);
  redirect(`/admin/production/${result.data!.id}`);
}

export async function workOrderStepAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = text(form, "workOrderId");
  const op = text(form, "op");
  const result = await runAction(async () => {
    if (op === "release") return void (await releaseWorkOrder(actor, id));
    if (op === "start") return void (await startWorkOrder(actor, id));
    throw new ValidationError("Unknown action.");
  }, { message: op === "release" ? "Released: the material list is fixed now." : "Production started." });
  if (result.ok) refresh();
  return result;
}

export async function consumeMaterialsAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => consumeMaterials(actor, text(form, "workOrderId"), payload(form)), { message: "Consumption recorded: materials left stock." });
  if (result.ok) refresh();
  return result;
}

export async function recordQualityAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => recordQuality(actor, text(form, "workOrderId"), formToObject(form)), { message: "Quality result recorded." });
  if (result.ok) refresh();
  return keep(result, form);
}

export async function completeWorkOrderAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => completeWorkOrder(actor, text(form, "workOrderId"), formToObject(form)));
  if (!result.ok) return keep({ ok: false, error: result.error, fieldErrors: result.fieldErrors }, form);
  refresh();
  return { ok: true, message: `Completed: good units are in stock at ${formatMoney(result.data!.unitCostMinor)} each.` };
}

export async function cancelWorkOrderAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => cancelWorkOrder(actor, text(form, "workOrderId"), payload(form)), { message: "Work order cancelled." });
  if (result.ok) refresh();
  return result;
}
