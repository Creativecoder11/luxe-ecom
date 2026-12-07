/**
 * General ledger rules (Gate 10). Pure: services apply them. Money is bigint minor units here, as in
 * journal_lines. This is an operational ledger, not audited statements.
 */
import type { LedgerAccountType } from "@/generated/prisma/enums";
import { formatMoney, parseMajorToMinor } from "@/lib/money";
import { BUSINESS_UTC_OFFSET_MS } from "@/modules/reports/definitions";

export const LEDGER_NOTICE = "Operational ledger, not audited statements. It contains only what has been posted here.";
export const NET_RESULT_NOTICE = "Net profit is not validated unless all expenses are recorded and posted.";

export const ACCOUNT_TYPES: readonly LedgerAccountType[] = ["ASSET", "LIABILITY", "EQUITY", "INCOME", "EXPENSE"];
export const ACCOUNT_TYPE_LABEL: Record<LedgerAccountType, string> = { ASSET: "Asset", LIABILITY: "Liability", EQUITY: "Equity", INCOME: "Income", EXPENSE: "Expense" };

// ---------- Dates ----------

/** "yyyy-mm-dd" to the value of a @db.Date column, or null when it is not a real date. */
export function parseDateKey(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value ? d : null;
}

export const isDateKey = (value: string) => parseDateKey(value) !== null;

/** Date key of a @db.Date column value. */
export const dateColumnKey = (d: Date) => d.toISOString().slice(0, 10);

/** Business (Asia/Dhaka) calendar day of an instant. */
export const businessDateKey = (instant: Date) => new Date(instant.getTime() + BUSINESS_UTC_OFFSET_MS).toISOString().slice(0, 10);

/** The instant at which a business day starts. */
export const businessDayStart = (key: string) => new Date(new Date(`${key}T00:00:00Z`).getTime() - BUSINESS_UTC_OFFSET_MS);

export function addDays(key: string, days: number): string {
  return new Date(new Date(`${key}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export function periodsOverlap(a: { startsOn: string; endsOn: string }, b: { startsOn: string; endsOn: string }): boolean {
  return a.startsOn <= b.endsOn && b.startsOn <= a.endsOn;
}

// ---------- Money ----------

const absolute = (n: bigint) => (n < 0n ? -n : n);
const safe = (n: bigint) => Number.isSafeInteger(Number(n));

/** Plain decimal text of minor units ("-1234.50"). Exact for any size. */
export function ledgerDecimal(minor: bigint): string {
  const a = absolute(minor);
  return `${minor < 0n ? "-" : ""}${a / 100n}.${String(a % 100n).padStart(2, "0")}`;
}

export function ledgerMoney(minor: bigint): string {
  return safe(minor) ? formatMoney(Number(minor)) : `৳${ledgerDecimal(minor)}`;
}

export function sumBig(values: Iterable<bigint>): bigint {
  let total = 0n;
  for (const v of values) total += v;
  return total;
}

/** a × b / c rounded half away from zero, without floats. */
export function mulDivRound(a: bigint, b: bigint, c: bigint): bigint {
  if (c <= 0n) throw new RangeError("divisor must be positive");
  const product = a * b;
  const rounded = (absolute(product) * 2n + c) / (c * 2n);
  return product < 0n ? -rounded : rounded;
}

export const isDebitNormal = (type: LedgerAccountType) => type === "ASSET" || type === "EXPENSE";

/** Balance in the account type's own direction (assets and expenses: debit − credit; others: credit − debit). */
export function naturalBalance(type: LedgerAccountType, debit: bigint, credit: bigint): bigint {
  return isDebitNormal(type) ? debit - credit : credit - debit;
}

// ---------- Account mappings ----------

export interface MappingDefinition {
  key: string;
  label: string;
  hint: string;
  types: readonly LedgerAccountType[];
}

export const MAPPINGS = [
  { key: "cash", label: "Cash", hint: "Cash received and paid.", types: ["ASSET"] },
  { key: "bank", label: "Bank", hint: "Bank transfers received and paid.", types: ["ASSET"] },
  { key: "cod_receivable", label: "COD receivable", hint: "Delivered COD orders not yet remitted.", types: ["ASSET"] },
  { key: "cod_deposit", label: "COD remittances go to", hint: "Where couriers and collectors pay COD money.", types: ["ASSET"] },
  { key: "cod_difference", label: "COD differences (optional)", hint: "Only for courier statements reconciled with discrepancies.", types: ["ASSET", "LIABILITY"] },
  { key: "gateway_receivable", label: "Payment gateway", hint: "Online payments held by the gateway until it pays out.", types: ["ASSET"] },
  { key: "accounts_receivable", label: "Accounts receivable", hint: "Wholesale sales on credit.", types: ["ASSET"] },
  { key: "inventory", label: "Inventory", hint: "Goods received, sold and restocked.", types: ["ASSET"] },
  { key: "accounts_payable", label: "Accounts payable", hint: "Goods received and supplier payments.", types: ["LIABILITY"] },
  { key: "vat_payable", label: "VAT payable", hint: "VAT on sales, less VAT on returns.", types: ["LIABILITY"] },
  { key: "refunds_payable", label: "Refunds payable", hint: "Completed returns not yet refunded, and store credit.", types: ["LIABILITY"] },
  { key: "sales", label: "Sales", hint: "Merchandise after discounts, without VAT.", types: ["INCOME"] },
  { key: "sales_returns", label: "Sales returns", hint: "Returned sales, without VAT.", types: ["INCOME", "EXPENSE"] },
  { key: "delivery_income", label: "Delivery income", hint: "Delivery and COD fees charged to customers.", types: ["INCOME"] },
  { key: "cogs", label: "Cost of goods sold", hint: "Order cost snapshots.", types: ["EXPENSE"] },
  { key: "courier_charges", label: "Courier charges", hint: "Charges deducted on courier statements.", types: ["EXPENSE"] },
  { key: "operating_expenses", label: "Operating expenses", hint: "Expenses whose category has no account of its own.", types: ["EXPENSE"] },
  { key: "retained_earnings", label: "Retained earnings", hint: "Year-end closing moves the result of the year here.", types: ["EQUITY"] },
  { key: "opening_equity", label: "Opening balance equity", hint: "The balancing amount of the opening balances.", types: ["EQUITY"] },
] as const satisfies readonly MappingDefinition[];

export type MappingKey = (typeof MAPPINGS)[number]["key"];

/** Keys without which documents can still be posted. */
export const NOT_NEEDED_BY_DOCUMENTS: readonly MappingKey[] = ["cod_difference", "retained_earnings", "opening_equity"];

const EXPENSE_PREFIX = "expense_category:";
export const expenseCategoryKey = (categoryId: string) => `${EXPENSE_PREFIX}${categoryId}`;
export const expenseCategoryIdOf = (key: string) => (key.startsWith(EXPENSE_PREFIX) ? key.slice(EXPENSE_PREFIX.length) : null);

export function mappingDefinition(key: string): MappingDefinition | null {
  const known = (MAPPINGS as readonly MappingDefinition[]).find((m) => m.key === key);
  if (known) return known;
  return expenseCategoryIdOf(key) ? { key, label: "Expense category", hint: "", types: ["EXPENSE"] } : null;
}

export interface StandardAccount {
  code: string;
  name: string;
  type: LedgerAccountType;
  keys: readonly MappingKey[];
}

/** The minimal starting chart. Owners rename, extend and remap it. */
export const STANDARD_ACCOUNTS: readonly StandardAccount[] = [
  { code: "1000", name: "Cash", type: "ASSET", keys: ["cash"] },
  { code: "1010", name: "Bank", type: "ASSET", keys: ["bank", "cod_deposit"] },
  { code: "1100", name: "COD receivable", type: "ASSET", keys: ["cod_receivable"] },
  { code: "1200", name: "Accounts receivable", type: "ASSET", keys: ["accounts_receivable", "gateway_receivable"] },
  { code: "1300", name: "Inventory", type: "ASSET", keys: ["inventory"] },
  { code: "2000", name: "Accounts payable", type: "LIABILITY", keys: ["accounts_payable"] },
  { code: "2100", name: "VAT payable", type: "LIABILITY", keys: ["vat_payable"] },
  { code: "2200", name: "Refunds payable", type: "LIABILITY", keys: ["refunds_payable"] },
  { code: "3000", name: "Owner equity", type: "EQUITY", keys: [] },
  { code: "3100", name: "Retained earnings", type: "EQUITY", keys: ["retained_earnings"] },
  { code: "3200", name: "Opening balance equity", type: "EQUITY", keys: ["opening_equity"] },
  { code: "4000", name: "Sales", type: "INCOME", keys: ["sales"] },
  { code: "4010", name: "Sales returns", type: "INCOME", keys: ["sales_returns"] },
  { code: "4100", name: "Delivery income", type: "INCOME", keys: ["delivery_income"] },
  { code: "5000", name: "Cost of goods sold", type: "EXPENSE", keys: ["cogs"] },
  { code: "5100", name: "Courier charges", type: "EXPENSE", keys: ["courier_charges"] },
  { code: "6000", name: "Operating expenses", type: "EXPENSE", keys: ["operating_expenses"] },
];

// ---------- Account tree ----------

/** Depth-first order by code. Safe against bad parents: every account appears exactly once. */
export function accountTree<T extends { id: string; parentId: string | null; code: string }>(accounts: readonly T[]): { account: T; depth: number }[] {
  const sorted = [...accounts].sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
  const ids = new Set(sorted.map((a) => a.id));
  const out: { account: T; depth: number }[] = [];
  const seen = new Set<string>();
  const visit = (account: T, depth: number) => {
    if (seen.has(account.id)) return;
    seen.add(account.id);
    out.push({ account, depth });
    for (const child of sorted) if (child.parentId === account.id) visit(child, depth + 1);
  };
  for (const a of sorted) if (!a.parentId || !ids.has(a.parentId)) visit(a, 0);
  for (const a of sorted) visit(a, 0);
  return out;
}

/** Whether making `parentId` the parent of `id` would put the account under itself. */
export function wouldCreateCycle(accounts: readonly { id: string; parentId: string | null }[], id: string, parentId: string): boolean {
  const parentOf = new Map(accounts.map((a) => [a.id, a.parentId]));
  const seen = new Set<string>();
  let current: string | null = parentId;
  while (current) {
    if (current === id || seen.has(current)) return true;
    seen.add(current);
    current = parentOf.get(current) ?? null;
  }
  return false;
}

// ---------- Journal lines ----------

export interface LedgerLine {
  accountId: string;
  debitMinor: bigint;
  creditMinor: bigint;
  memo?: string | null;
}

/** Why a set of lines cannot be posted, or null when it can. Mirrors the database trigger and CHECK. */
export function journalLinesError(lines: readonly Pick<LedgerLine, "debitMinor" | "creditMinor">[]): string | null {
  if (lines.length < 2) return "An entry needs at least two lines.";
  for (const l of lines) {
    if (l.debitMinor < 0n || l.creditMinor < 0n) return "Amounts cannot be negative.";
    if (l.debitMinor > 0n === l.creditMinor > 0n) return "Each line has either a debit or a credit.";
  }
  const debit = sumBig(lines.map((l) => l.debitMinor));
  const credit = sumBig(lines.map((l) => l.creditMinor));
  return debit === credit ? null : `Debits (${ledgerMoney(debit)}) and credits (${ledgerMoney(credit)}) must be equal.`;
}

export interface LineInput {
  accountId: string;
  debit: string;
  credit: string;
  memo: string;
}

/** Parses the line editor. `errors` is keyed like the form fields ("lines", "lines.0.debit"…). */
export function parseLineInputs(inputs: readonly LineInput[]): { lines: LedgerLine[]; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const lines = inputs.map((input, i): LedgerLine => {
    const side = (value: string, field: "debit" | "credit") => {
      if (!value.trim()) return 0n;
      const minor = parseMajorToMinor(value);
      if (minor === null || minor < 0) {
        errors[`lines.${i}.${field}`] = "Enter an amount like 450 or 450.50";
        return 0n;
      }
      return BigInt(minor);
    };
    const debitMinor = side(input.debit, "debit");
    const creditMinor = side(input.credit, "credit");
    if (!input.accountId) errors[`lines.${i}.accountId`] = "Choose an account";
    if (!errors[`lines.${i}.debit`] && !errors[`lines.${i}.credit`] && debitMinor > 0n === creditMinor > 0n) errors[`lines.${i}.debit`] = "Enter either a debit or a credit";
    return { accountId: input.accountId, debitMinor, creditMinor, memo: input.memo.trim() || null };
  });
  if (Object.keys(errors).length === 0) {
    const problem = journalLinesError(lines);
    if (problem) errors.lines = problem;
    else if (!safe(sumBig(lines.map((l) => l.debitMinor)))) errors.lines = "The entry is too large.";
  }
  return { lines, errors };
}

export function reverseLines(lines: readonly LedgerLine[]): LedgerLine[] {
  return lines.map((l) => ({ accountId: l.accountId, debitMinor: l.creditMinor, creditMinor: l.debitMinor, memo: l.memo ?? null }));
}

/** Why a posted entry cannot be reversed, or null when it can. */
export function reversalError(entry: { status: "DRAFT" | "POSTED"; reversalOfId: string | null; reversed: boolean }): string | null {
  if (entry.status !== "POSTED") return "Only posted entries are reversed. Delete the draft instead.";
  if (entry.reversalOfId) return "This entry is itself a reversal. Create a new entry instead.";
  return entry.reversed ? "This entry was already reversed." : null;
}

// ---------- Bank statements ----------

export interface StatementRow {
  dateKey: string;
  description: string;
  reference: string;
  amountMinor: number;
  /** Identity of the row: the same file imported twice gives the same keys; equal rows in one file stay distinct. */
  identity: string;
}

/** yyyy-mm-dd or dd/mm/yyyy. */
export function parseStatementDate(value: string): string | null {
  const text = value.trim();
  if (isDateKey(text)) return text;
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  const key = m ? `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}` : null;
  return key && isDateKey(key) ? key : null;
}

export function parseStatementRows(rows: readonly Record<string, string>[]): { rows: StatementRow[]; issues: { line: number; message: string }[] } {
  const issues: { line: number; message: string }[] = [];
  const out: StatementRow[] = [];
  const seen = new Map<string, number>();
  rows.forEach((row, i) => {
    const line = i + 2;
    const get = (name: string) => (row[Object.keys(row).find((h) => h.toLowerCase() === name) ?? ""] ?? "").trim();
    const dateKey = parseStatementDate(get("date"));
    const amountMinor = parseMajorToMinor(get("amount"));
    const description = get("description").slice(0, 300);
    const reference = get("reference").slice(0, 120);
    if (!dateKey) issues.push({ line, message: "Use a date like 2026-11-29 or 29/11/2026." });
    if (amountMinor === null) issues.push({ line, message: "Use an amount like 1250.00, or -1250.00 for money out." });
    else if (amountMinor === 0) issues.push({ line, message: "The amount cannot be zero." });
    if (!description) issues.push({ line, message: "Enter a description." });
    if (!dateKey || !amountMinor || !description) return;
    const base = [dateKey, amountMinor, description.toLowerCase(), reference.toLowerCase()].join("|");
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    out.push({ dateKey, description, reference, amountMinor, identity: `${base}|${occurrence}` });
  });
  return { rows: out, issues };
}

/** Money in matches a debit of the account, money out a credit, for exactly the same amount. */
export function statementMatchError(amountMinor: bigint, line: { debitMinor: bigint; creditMinor: bigint }): string | null {
  return line.debitMinor - line.creditMinor === amountMinor ? null : "The ledger line has a different amount.";
}

// ---------- Aging ----------

export const AGING_BUCKETS = ["Not due", "1–30 days", "31–60 days", "61–90 days", "Over 90 days"] as const;

export function agingBucket(dueKey: string, asOfKey: string): number {
  const late = daysBetween(dueKey, asOfKey);
  return late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4;
}

export interface AgedBalance {
  buckets: bigint[];
  /** Credits larger than everything owed. */
  unapplied: bigint;
  total: bigint;
}

/** Ages what is owed. Credits settle the oldest due amounts first. */
export function ageOpenItems(items: readonly { dueKey: string; amountMinor: bigint }[], asOfKey: string): AgedBalance {
  const buckets = AGING_BUCKETS.map(() => 0n);
  let credit = -sumBig(items.filter((i) => i.amountMinor < 0n).map((i) => i.amountMinor));
  const charges = items.filter((i) => i.amountMinor > 0n).sort((a, b) => (a.dueKey < b.dueKey ? -1 : a.dueKey > b.dueKey ? 1 : 0));
  for (const c of charges) {
    const used = credit < c.amountMinor ? credit : c.amountMinor;
    credit -= used;
    const bucket = agingBucket(c.dueKey, asOfKey);
    buckets[bucket] = buckets[bucket]! + c.amountMinor - used;
  }
  return { buckets, unapplied: credit, total: sumBig(buckets) - credit };
}
