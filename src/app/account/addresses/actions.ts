"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { getBusinessId } from "@/modules/business/context";
import { deleteAddress, saveAddress, setDefaultAddress } from "@/modules/customers/address.service";
import { requireCustomer } from "@/modules/identity/session";

const PATH = "/account/addresses";

export async function saveAddressAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const user = await requireCustomer(PATH);
  const id = String(form.get("addressId") ?? "") || null;
  const result = await runAction(async () => saveAddress(await getBusinessId(), user, id, { ...formToObject(form), isDefault: form.get("isDefault") === "on" }));
  if (!result.ok) return keepValues(result, form, ["label", "recipientName", "phone", "district", "upazila", "area", "addressLine", "postcode", "isDefault"]);
  redirect(`${PATH}?saved=1`);
}

export async function addressAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const user = await requireCustomer(PATH);
  const id = String(form.get("addressId") ?? "");
  const remove = form.get("op") === "delete";
  const result = await runAction(async () => {
    const businessId = await getBusinessId();
    await (remove ? deleteAddress(businessId, user.id, id) : setDefaultAddress(businessId, user.id, id));
  });
  if (result.ok) refresh();
  return result;
}
