"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { requireStaff } from "@/modules/identity/session";
import { cancelTransfer, createTransfer, dispatchTransfer, receiveTransfer } from "@/modules/inventory/transfer.service";
import { saveWarehouse, setWarehouseActive } from "@/modules/inventory/warehouse.service";

const field = (form: FormData, key: string) => String(form.get(key) ?? "");

function payload(form: FormData): unknown {
  try {
    return JSON.parse(field(form, "payload"));
  } catch {
    throw new ValidationError("The form data was incomplete. Reload the page and try again.");
  }
}

export async function createTransferAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => createTransfer(actor, payload(form)));
  if (!result.ok) return result;
  redirect(`/admin/inventory/transfers/${result.data!.id}?created=1`);
}

export async function dispatchTransferAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await dispatchTransfer(actor, field(form, "transferId"), payload(form))), { message: "Transfer dispatched. The units left the source warehouse." });
  if (result.ok) refresh();
  return result;
}

export async function cancelTransferAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await cancelTransfer(actor, field(form, "transferId"), formToObject(form))), { message: "Transfer cancelled." });
  if (result.ok) refresh();
  return keepValues(result, form, ["reason"]);
}

export async function receiveTransferAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await receiveTransfer(actor, field(form, "transferId"), payload(form))), { message: "Transfer received. Stock updated." });
  if (result.ok) refresh();
  return result;
}

export async function saveWarehouseAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await saveWarehouse(actor, field(form, "warehouseId") || null, formToObject(form))), { message: "Warehouse saved." });
  if (result.ok) refresh();
  return keepValues(result, form, ["code", "name", "address"]);
}

export async function setWarehouseActiveAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const active = field(form, "active") === "true";
  const result = await runAction(async () => void (await setWarehouseActive(actor, field(form, "warehouseId"), active)), { message: active ? "Warehouse activated." : "Warehouse deactivated." });
  if (result.ok) refresh();
  return result;
}
