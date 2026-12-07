"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { requireStaff } from "@/modules/identity/session";
import { addLandedCost, addTradeDocument, applyLandedCost, createShipment, moveLc, moveShipment, moveTradeDocument, removeLandedCost, saveLc, updateShipment } from "@/modules/trade/trade.service";

const text = (form: FormData, key: string) => String(form.get(key) ?? "");
const keep = (result: ActionResult, form: FormData): ActionResult => keepValues(result, form, [...form.keys()].filter((k) => !k.startsWith("$")));

async function change(form: FormData, message: string, fn: () => Promise<void>): Promise<ActionResult> {
  const result = await runAction(fn, { message });
  if (result.ok) refresh();
  return keep(result, form);
}

export async function createShipmentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => createShipment(actor, formToObject(form)));
  if (!result.ok) return keep({ ok: false, error: result.error, fieldErrors: result.fieldErrors }, form);
  redirect(`/admin/import-export/${result.data!.id}`);
}

export async function updateShipmentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Shipment saved.", () => updateShipment(actor, text(form, "shipmentId"), formToObject(form)));
}

export async function moveShipmentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Status changed.", () => moveShipment(actor, text(form, "shipmentId"), formToObject(form)));
}

export async function addDocumentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Document added.", () => addTradeDocument(actor, text(form, "shipmentId"), formToObject(form)));
}

export async function moveDocumentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Document updated.", () => moveTradeDocument(actor, text(form, "documentId"), formToObject(form)));
}

export async function saveLcAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "LC reference saved.", () => saveLc(actor, text(form, "lcId") || null, formToObject(form)));
}

export async function moveLcAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "LC status changed.", () => moveLc(actor, text(form, "lcId"), formToObject(form)));
}

export async function addLandedCostAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Cost added.", () => addLandedCost(actor, text(form, "shipmentId"), formToObject(form)));
}

export async function removeLandedCostAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Cost removed.", () => removeLandedCost(actor, text(form, "shipmentId"), text(form, "itemId")));
}

export async function applyLandedCostAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Landed cost applied to stock on hand.", () => applyLandedCost(actor, text(form, "shipmentId"), formToObject(form)));
}
