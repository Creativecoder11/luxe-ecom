/**
 * Expense register rules (WP7.4). Pure. Operational records, not formal accounts: an expense is
 * recorded once, never edited, and a wrong one is voided with a reason (database trigger).
 */
import { MAX_STORED_MINOR, parseMajorToMinor } from "@/lib/money";

/** Only money actually paid out: cash or bank (database CHECK). */
export const EXPENSE_METHODS = ["CASH", "BANK"] as const;
export type ExpenseMethod = (typeof EXPENSE_METHODS)[number];
export const EXPENSE_METHOD_LABEL: Record<ExpenseMethod, string> = { CASH: "Cash", BANK: "Bank transfer" };

export function expenseMethodLabel(method: string): string {
  return (EXPENSE_METHODS as readonly string[]).includes(method) ? EXPENSE_METHOD_LABEL[method as ExpenseMethod] : method;
}

/** Minor units, or the reason the typed amount cannot be used. */
export function parseExpenseAmount(value: string): { ok: true; amountMinor: number } | { ok: false; problem: string } {
  const minor = parseMajorToMinor(value);
  if (minor === null) return { ok: false, problem: "Enter an amount like 1200 or 1200.50" };
  if (minor <= 0) return { ok: false, problem: "Enter an amount above zero" };
  if (minor > MAX_STORED_MINOR) return { ok: false, problem: "This amount is too large for one entry" };
  return { ok: true, amountMinor: minor };
}

/** Why a spending date (YYYY-MM-DD, Bangladesh time) is not allowed, or null. */
export function expenseDateProblem(spentOn: string, today: string): string | null {
  const t = Date.parse(`${spentOn}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(spentOn) || Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== spentOn) return "Enter a valid date";
  if (spentOn > today) return "The date cannot be in the future";
  if (spentOn < "2000-01-01") return "Enter a date from 2000 onward";
  return null;
}

/** Category names are compared without case or extra spaces, so "Rent" and "rent " are one category. */
export function normalizeCategoryName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

export function sameCategoryName(a: string, b: string): boolean {
  return normalizeCategoryName(a).toLowerCase() === normalizeCategoryName(b).toLowerCase();
}
