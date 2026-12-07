"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { changeOwnPassword, signOut } from "@/modules/identity/auth-flows";
import { updateCustomerProfile } from "@/modules/identity/customer.service";
import { removeFromWishlist } from "@/modules/cart/wishlist.service";
import { requireCustomer } from "@/modules/identity/session";
import { getBusinessId } from "@/modules/business/context";
import { clearCartToken } from "@/modules/cart/cart-cookie";
import { cancelOwnOrder } from "@/modules/orders/order-workflow";
import { requestReturnAsCustomer } from "@/modules/returns/return.service";
import { saveMarketingPreferences } from "@/modules/crm/consent-self";
import { createTicketByCustomer, replyAsCustomer } from "@/modules/support/ticket.service";

export async function signOutCustomerAction() {
  await signOut();
  await clearCartToken();
  redirect("/");
}

export async function updateProfileAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const user = await requireCustomer("/account/profile");
  const result = await runAction(() => updateCustomerProfile(user.id, formToObject(form)), { message: "Profile saved." });
  if (result.ok) refresh();
  return keepValues(result, form, ["name", "phone"]);
}

export async function changeCustomerPasswordAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const user = await requireCustomer("/account/profile");
  return runAction(() => changeOwnPassword(user.id, formToObject(form)), {
    message: "Password changed. Other devices were signed out.",
  });
}

export async function removeWishlistItemAction(form: FormData) {
  const user = await requireCustomer("/account/wishlist");
  await removeFromWishlist(user.id, String(form.get("productId") ?? ""));
  refresh();
}

export async function cancelOwnOrderAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const user = await requireCustomer("/account/orders");
  const number = String(form.get("number") ?? "");
  const result = await runAction(async () => void (await cancelOwnOrder(await getBusinessId(), user.id, number, form.get("reason") ?? "")), { message: "Your order was cancelled." });
  if (result.ok) refresh();
  return result;
}

export async function requestReturnAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const user = await requireCustomer("/account/orders");
  const number = String(form.get("number") ?? "");
  const lines = form.getAll("orderItemId").map((orderItemId, i) => ({ orderItemId: String(orderItemId), quantity: form.getAll("quantity")[i] ?? "0" }));
  const result = await runAction(
    async () => void (await requestReturnAsCustomer(await getBusinessId(), user.id, number, { reason: form.get("reason") ?? "", note: form.get("note") ?? "", lines })),
    { message: "Return requested. We will contact you to arrange the pickup." },
  );
  if (result.ok) refresh();
  return keepValues(result, form, ["reason", "note"]);
}

export async function createSupportTicketAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const user = await requireCustomer("/account/support");
  const businessId = await getBusinessId();
  const result = await runAction(() => createTicketByCustomer(businessId, user, formToObject(form)));
  if (!result.ok) return keepValues(result, form, ["subject", "category", "orderNumber", "body"]);
  redirect(`/account/support/${encodeURIComponent(result.data!.number)}?sent=1`);
}

export async function replySupportTicketAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const user = await requireCustomer("/account/support");
  const result = await runAction(async () => void (await replyAsCustomer(await getBusinessId(), user, String(form.get("number") ?? ""), { body: form.get("body") })), { message: "Message sent." });
  if (result.ok) refresh();
  return keepValues(result, form, ["body"]);
}

export async function saveMarketingPreferencesAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const user = await requireCustomer("/account/profile");
  const businessId = await getBusinessId();
  const result = await runAction(() => saveMarketingPreferences(businessId, user.id, { SMS: form.get("SMS") === "on", EMAIL: form.get("EMAIL") === "on" }), { message: "Preferences saved." });
  if (result.ok) refresh();
  return result;
}
