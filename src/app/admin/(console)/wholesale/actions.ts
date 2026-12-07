"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { ValidationError } from "@/lib/errors";
import { requireStaff } from "@/modules/identity/session";
import { createAccount, setAccountStatus, updateAccount } from "@/modules/wholesale/account.service";
import { allocatePayment, recordAccountPayment, recordAdjustment, setCreditLimit, settleCreditOrder } from "@/modules/wholesale/credit.service";
import { convertQuote } from "@/modules/wholesale/order.service";
import { createPriceList, removeListPrice, removePriceRule, renamePriceList, setListPrice, setPriceRule } from "@/modules/wholesale/price-list.service";
import { createQuote, moveQuote, updateQuote } from "@/modules/wholesale/quote.service";

const text = (form: FormData, key: string) => String(form.get(key) ?? "");

/** Runs a change on the current page and shows its result there. */
async function change(form: FormData, message: string, keys: readonly string[], fn: () => Promise<unknown>): Promise<ActionResult> {
  const result = await runAction(async () => void (await fn()), { message });
  if (result.ok) refresh();
  return keepValues(result, form, keys);
}

function payload(form: FormData): unknown {
  const raw = form.get("payload");
  if (typeof raw !== "string") throw new ValidationError("The form data was incomplete.");
  return JSON.parse(raw);
}

// ── Accounts ───────────────────────────────────────────────────────────────

const ACCOUNT_KEYS = ["companyName", "priceListId", "paymentTermsDays", "minOrder", "creditLimit", "note"] as const;

export async function createAccountAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => createAccount(actor, formToObject(form)));
  if (!result.ok) return keepValues(result, form, ACCOUNT_KEYS);
  redirect(`/admin/wholesale/accounts/${result.data!.id}?created=1`);
}

export async function updateAccountAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Account saved.", ACCOUNT_KEYS, () => updateAccount(actor, text(form, "accountId"), formToObject(form)));
}

export async function accountStatusAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Status changed.", ["reason"], () => setAccountStatus(actor, text(form, "accountId"), formToObject(form)));
}

export async function creditLimitAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Credit limit changed.", ["creditLimit", "reason"], () => setCreditLimit(actor, text(form, "accountId"), formToObject(form)));
}

export async function accountPaymentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => recordAccountPayment(actor, text(form, "accountId"), formToObject(form)));
  if (!result.ok) return keepValues(result, form, ["amount", "method", "reference", "note", "orderId"]);
  refresh();
  return { ok: true, message: result.data?.orderPaid ? "Payment recorded. The order is now paid." : "Payment recorded." };
}

export async function allocatePaymentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => allocatePayment(actor, text(form, "accountId"), formToObject(form)));
  if (!result.ok) return keepValues(result, form, ["orderId", "amount"]);
  refresh();
  return { ok: true, message: result.data?.orderPaid ? "Payment allocated. The order is now paid." : "Payment allocated." };
}

export async function adjustmentAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Adjustment recorded.", ["direction", "amount", "reason"], () => recordAdjustment(actor, text(form, "accountId"), formToObject(form)));
}

export async function settleOrderAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Order payment closed.", [], () => settleCreditOrder(actor, text(form, "accountId"), text(form, "orderId")));
}

// ── Price lists ────────────────────────────────────────────────────────────

export async function createPriceListAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(() => createPriceList(actor, formToObject(form)));
  if (!result.ok) return keepValues(result, form, ["name", "code"]);
  redirect(`/admin/wholesale/price-lists/${result.data!.id}`);
}

export async function renamePriceListAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Name saved.", ["name"], () => renamePriceList(actor, text(form, "listId"), formToObject(form)));
}

export async function setListPriceAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Price saved.", ["variantId", "amount"], () => setListPrice(actor, text(form, "listId"), formToObject(form)));
}

export async function removeListPriceAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Product removed from the list.", [], () => removeListPrice(actor, text(form, "listId"), text(form, "variantId")));
}

export async function setPriceRuleAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Quantity break saved.", ["minQty", "amount"], () => setPriceRule(actor, text(form, "listId"), formToObject(form)));
}

export async function removePriceRuleAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Quantity break removed.", [], () => removePriceRule(actor, text(form, "listId"), text(form, "ruleId")));
}

// ── Quotes ─────────────────────────────────────────────────────────────────

export async function createQuoteAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => createQuote(actor, payload(form)));
  if (!result.ok) return result;
  redirect(`/admin/wholesale/quotes/${result.data!.id}?created=1`);
}

export async function updateQuoteAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await updateQuote(actor, text(form, "quoteId"), payload(form))), { message: "Draft saved with current prices." });
  if (result.ok) refresh();
  return result;
}

export async function moveQuoteAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  return change(form, "Quote updated.", ["validUntil", "reason"], () => moveQuote(actor, text(form, "quoteId"), formToObject(form)));
}

export async function convertQuoteAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = text(form, "quoteId");
  const result = await runAction(() => convertQuote(actor, id, formToObject(form)));
  if (!result.ok) return keepValues(result, form, ["paymentMethod", "recipientName", "phone", "district", "upazila", "area", "addressLine", "deliveryFee", "note"]);
  redirect(`/admin/wholesale/quotes/${id}?converted=1`);
}
