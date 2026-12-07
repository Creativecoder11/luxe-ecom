"use server";

import { refresh } from "next/cache";
import { formToObject, keepValues, runAction, type ActionResult } from "@/lib/actions";
import { recordExpense, saveExpenseCategory, setExpenseCategoryActive, voidExpense } from "@/modules/finance/expense.service";
import { requireStaff } from "@/modules/identity/session";

export async function recordExpenseAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const result = await runAction(async () => void (await recordExpense(actor, formToObject(form))), { message: "Expense recorded." });
  if (result.ok) refresh();
  return keepValues(result, form, ["categoryId", "amount", "method", "spentOn", "payee", "reference", "note", "locationId"]);
}

export async function voidExpenseAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = String(form.get("expenseId") ?? "");
  const result = await runAction(async () => void (await voidExpense(actor, id, formToObject(form))), { message: "Expense voided." });
  if (result.ok) refresh();
  return keepValues(result, form, ["reason"]);
}

export async function saveExpenseCategoryAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const id = String(form.get("categoryId") ?? "") || null;
  const result = await runAction(async () => void (await saveExpenseCategory(actor, id, formToObject(form))), { message: id ? "Category renamed." : "Category added." });
  if (result.ok) refresh();
  return keepValues(result, form, ["name"]);
}

export async function setExpenseCategoryActiveAction(_prev: ActionResult | null, form: FormData): Promise<ActionResult> {
  const actor = await requireStaff();
  const active = form.get("active") === "1";
  const result = await runAction(async () => setExpenseCategoryActive(actor, String(form.get("categoryId") ?? ""), active), { message: active ? "Category activated." : "Category deactivated." });
  if (result.ok) refresh();
  return result;
}
