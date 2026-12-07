import "server-only";
import type { LedgerAccountType, Prisma } from "@/generated/prisma/client";
import { toCsv, type CsvValue } from "@/lib/csv";
import { db } from "@/lib/db/client";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { DEFAULT_CURRENCY } from "@/lib/money";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertAccounting } from "./access";
import { branchTable } from "./branch.rules";
import { sourceLabelOf, YEAR_END_SOURCE } from "./posting-rules";
import { ACCOUNT_TYPE_LABEL, addDays, AGING_BUCKETS, ageOpenItems, agingBucket, businessDateKey, businessDayStart, dateColumnKey, isDebitNormal, ledgerDecimal, naturalBalance, NET_RESULT_NOTICE, parseDateKey, sumBig } from "./rules";

/** Reports read posted entries only, except the two aging reports (wholesale ledger and supplier bills). */
export const REPORTS = {
  "trial-balance": { label: "Trial balance", description: "Opening balance, movement and closing balance of every account.", dates: "range" },
  "general-ledger": { label: "General ledger", description: "Every posted line of one account with a running balance.", dates: "range" },
  "profit-and-loss": { label: "Profit and loss", description: "Income and expenses posted in a period, without year-end closing entries.", dates: "range" },
  "balance-sheet": { label: "Balance sheet", description: "Assets, liabilities and equity on a date.", dates: "asOf" },
  "ar-aging": { label: "Receivables aging", description: "What wholesale accounts owe, by how late it is.", dates: "asOf" },
  "ap-aging": { label: "Payables aging", description: "Unpaid supplier bills, by how late they are.", dates: "asOf" },
  "vat-summary": { label: "VAT summary", description: "Movement of the VAT payable account by kind of document.", dates: "range" },
  "branch-results": { label: "Branch results", description: "Posted sales, returns and cost of goods by retail branch; everything else apart.", dates: "range" },
} as const;

export type ReportKey = keyof typeof REPORTS;
export const isReportKey = (value: string): value is ReportKey => Object.hasOwn(REPORTS, value);

export interface ReportParams {
  from: string;
  to: string;
  accountId?: string;
}

/** bigint cells are minor units; text cells are text. */
export type ReportCell = string | bigint | null;

export interface ReportRow {
  cells: ReportCell[];
  kind?: "section" | "total";
  href?: string;
}

export interface ReportTable {
  key: ReportKey;
  title: string;
  subtitle: string;
  columns: { label: string; numeric?: boolean }[];
  rows: ReportRow[];
  notes: string[];
  warning: string | null;
}

/** Longest general ledger shown at once; narrow the dates for more. */
const LEDGER_LINE_LIMIT = 2000;

interface AccountRow {
  id: string;
  code: string;
  name: string;
  type: LedgerAccountType;
  debit: bigint;
  credit: bigint;
}

/** Spelled out with null: in SQL, "not equal" alone also drops entries without a source. */
const NOT_YEAR_END: Prisma.JournalEntryWhereInput = { OR: [{ sourceType: null }, { sourceType: { not: YEAR_END_SOURCE } }] };
/** Leaves out year-end closing entries and their reversals. */
const WITHOUT_CLOSING: Prisma.JournalEntryWhereInput = { AND: [NOT_YEAR_END, { OR: [{ reversalOfId: null }, { reversalOf: { is: NOT_YEAR_END } }] }] };

async function postedTotals(businessId: string, entryDate: Prisma.DateTimeFilter, options: { withoutClosing?: boolean } = {}): Promise<Map<string, { debit: bigint; credit: bigint }>> {
  const sums = await db.journalLine.groupBy({ by: ["accountId"], where: { entry: { businessId, status: "POSTED", entryDate, ...(options.withoutClosing ? WITHOUT_CLOSING : {}) } }, _sum: { debitMinor: true, creditMinor: true } });
  return new Map(sums.map((s) => [s.accountId, { debit: s._sum.debitMinor ?? 0n, credit: s._sum.creditMinor ?? 0n }]));
}

async function accountsWith(businessId: string, totals: Map<string, { debit: bigint; credit: bigint }>): Promise<AccountRow[]> {
  const accounts = await db.accountingAccount.findMany({ where: { businessId }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, type: true } });
  return accounts.map((a) => ({ ...a, ...(totals.get(a.id) ?? { debit: 0n, credit: 0n }) }));
}

const natural = (a: AccountRow) => naturalBalance(a.type, a.debit, a.credit);
const ledgerHref = (id: string, p: ReportParams) => `/admin/accounts/reports/general-ledger?account=${id}&from=${p.from}&to=${p.to}`;
const rangeText = (p: ReportParams) => `${p.from} to ${p.to}`;

function validParams(p: ReportParams): { from: Date; to: Date } {
  const from = parseDateKey(p.from);
  const to = parseDateKey(p.to);
  if (!from || !to) throw new ValidationError("Enter valid dates.");
  if (from > to) throw new ValidationError("The first date cannot be after the last one.");
  return { from, to };
}

// ---------- Ledger reports ----------

type Body = Omit<ReportTable, "key" | "title">;

async function trialBalance(businessId: string, p: ReportParams): Promise<Body> {
  const { from, to } = validParams(p);
  const [before, during] = await Promise.all([postedTotals(businessId, { lt: from }), postedTotals(businessId, { gte: from, lte: to })]);
  const accounts = await accountsWith(businessId, during);
  let opening = 0n;
  let debit = 0n;
  let credit = 0n;
  let closingDebit = 0n;
  let closingCredit = 0n;
  const rows = accounts.flatMap((a): ReportRow[] => {
    const prior = before.get(a.id);
    const open = prior ? prior.debit - prior.credit : 0n;
    const close = open + a.debit - a.credit;
    if (!prior && a.debit === 0n && a.credit === 0n) return [];
    opening += open;
    debit += a.debit;
    credit += a.credit;
    if (close > 0n) closingDebit += close;
    else closingCredit -= close;
    return [{ cells: [a.code, a.name, ACCOUNT_TYPE_LABEL[a.type], open, a.debit, a.credit, close > 0n ? close : 0n, close < 0n ? -close : 0n], href: ledgerHref(a.id, p) }];
  });
  if (rows.length) rows.push({ kind: "total", cells: ["", "Total", "", opening, debit, credit, closingDebit, closingCredit] });
  return {
    subtitle: rangeText(p),
    columns: [{ label: "Code" }, { label: "Account" }, { label: "Type" }, { label: "Opening (debit − credit)", numeric: true }, { label: "Debit", numeric: true }, { label: "Credit", numeric: true }, { label: "Closing debit", numeric: true }, { label: "Closing credit", numeric: true }],
    rows,
    notes: ["Accounts without posted lines are left out.", "Year-end closing entries are included: they set income and expense accounts back to zero."],
    warning: debit !== credit || opening !== 0n ? "The ledger does not balance. Report this before using any figure." : null,
  };
}

async function generalLedger(businessId: string, p: ReportParams): Promise<Body> {
  const { from, to } = validParams(p);
  if (!p.accountId) throw new ValidationError("Choose an account.");
  const account = await db.accountingAccount.findFirst({ where: { id: p.accountId, businessId }, select: { id: true, code: true, name: true, type: true } });
  if (!account) throw new NotFoundError("Account");
  const posted = { accountId: account.id, entry: { businessId, status: "POSTED" as const } };
  const [prior, lines] = await Promise.all([
    db.journalLine.aggregate({ where: { ...posted, entry: { ...posted.entry, entryDate: { lt: from } } }, _sum: { debitMinor: true, creditMinor: true } }),
    db.journalLine.findMany({
      where: { ...posted, entry: { ...posted.entry, entryDate: { gte: from, lte: to } } },
      orderBy: [{ entry: { entryDate: "asc" } }, { entry: { number: "asc" } }, { id: "asc" }],
      take: LEDGER_LINE_LIMIT + 1,
      include: { entry: { select: { id: true, number: true, entryDate: true, memo: true } } },
    }),
  ]);
  const cut = lines.length > LEDGER_LINE_LIMIT;
  const shown = lines.slice(0, LEDGER_LINE_LIMIT);
  let balance = naturalBalance(account.type, prior._sum.debitMinor ?? 0n, prior._sum.creditMinor ?? 0n);
  const rows: ReportRow[] = [{ kind: "section", cells: [p.from, "", "Opening balance", null, null, balance] }];
  for (const l of shown) {
    balance += naturalBalance(account.type, l.debitMinor, l.creditMinor);
    rows.push({ cells: [dateColumnKey(l.entry.entryDate), l.entry.number, l.memo ? `${l.entry.memo} · ${l.memo}` : l.entry.memo, l.debitMinor, l.creditMinor, balance], href: `/admin/accounts/journal/${l.entry.id}` });
  }
  rows.push({ kind: "total", cells: ["", "", cut ? "Balance after the last line shown" : "Closing balance", sumBig(shown.map((l) => l.debitMinor)), sumBig(shown.map((l) => l.creditMinor)), balance] });
  return {
    subtitle: `${account.code} ${account.name}, ${rangeText(p)}`,
    columns: [{ label: "Date" }, { label: "Entry" }, { label: "Description" }, { label: "Debit", numeric: true }, { label: "Credit", numeric: true }, { label: "Balance", numeric: true }],
    rows,
    notes: [`Balance is ${isDebitNormal(account.type) ? "debit less credit" : "credit less debit"}.`],
    warning: cut ? `Only the first ${LEDGER_LINE_LIMIT} lines are included. Choose a shorter range.` : null,
  };
}

/** Rows of one account type; `rows` is empty when nothing was posted. */
function section(title: string, accounts: AccountRow[], width: number, p: ReportParams): { rows: ReportRow[]; total: bigint } {
  const used = accounts.filter((a) => a.debit !== 0n || a.credit !== 0n);
  const total = sumBig(used.map(natural));
  return {
    total,
    rows: [
      { kind: "section", cells: ["", title, ...Array.from({ length: width - 2 }, () => null)] },
      ...used.map((a): ReportRow => ({ cells: [a.code, a.name, natural(a)], href: ledgerHref(a.id, p) })),
      { kind: "total", cells: ["", `Total ${title.toLowerCase()}`, total] },
    ],
  };
}

async function profitAndLoss(businessId: string, p: ReportParams): Promise<Body> {
  const { from, to } = validParams(p);
  const [totals, cogsMapping] = await Promise.all([postedTotals(businessId, { gte: from, lte: to }, { withoutClosing: true }), db.accountMapping.findUnique({ where: { businessId_key: { businessId, key: "cogs" } }, select: { accountId: true } })]);
  const accounts = await accountsWith(businessId, totals);
  const income = section("Income", accounts.filter((a) => a.type === "INCOME"), 3, p);
  const cost = section("Cost of goods sold", accounts.filter((a) => a.type === "EXPENSE" && a.id === cogsMapping?.accountId), 3, p);
  const expense = section("Expenses", accounts.filter((a) => a.type === "EXPENSE" && a.id !== cogsMapping?.accountId), 3, p);
  return {
    subtitle: rangeText(p),
    columns: [{ label: "Code" }, { label: "Account" }, { label: "Amount", numeric: true }],
    rows: [
      ...income.rows,
      ...cost.rows,
      { kind: "total", cells: ["", "Gross result", income.total - cost.total] },
      ...expense.rows,
      { kind: "total", cells: ["", "Net result of posted entries (not validated)", income.total - cost.total - expense.total] },
    ],
    notes: [NET_RESULT_NOTICE, "Year-end closing entries are left out, so a closed year keeps its figures.", "Sales returns reduce income. Cost of goods sold leaves out order lines without a recorded cost.", "Delivered orders and other documents count only after they are posted."],
    warning: null,
  };
}

async function balanceSheet(businessId: string, p: ReportParams): Promise<Body> {
  const { to } = validParams(p);
  const accounts = await accountsWith(businessId, await postedTotals(businessId, { lte: to }));
  const of = (type: LedgerAccountType) => accounts.filter((a) => a.type === type);
  const assets = section("Assets", of("ASSET"), 3, p);
  const liabilities = section("Liabilities", of("LIABILITY"), 3, p);
  const equity = section("Equity", of("EQUITY"), 3, p);
  const result = sumBig(of("INCOME").map(natural)) - sumBig(of("EXPENSE").map(natural));
  // Year-end entries move the result of closed years into equity, so `result` is only what is not closed yet.
  const right = liabilities.total + equity.total + result;
  return {
    subtitle: `As of ${p.to}`,
    columns: [{ label: "Code" }, { label: "Account" }, { label: "Amount", numeric: true }],
    rows: [
      ...assets.rows,
      ...liabilities.rows,
      ...equity.rows,
      { cells: ["", "Result not yet closed to retained earnings", result] },
      { kind: "total", cells: ["", "Total liabilities, equity and result", right] },
    ],
    notes: [NET_RESULT_NOTICE, "The result of closed years is in retained earnings (equity). Balances carry forward by themselves; opening balances appear only if they were posted."],
    warning: assets.total !== right ? "Assets do not equal liabilities, equity and result. Report this before using any figure." : null,
  };
}

async function vatSummary(businessId: string, p: ReportParams): Promise<Body> {
  const { from } = validParams(p);
  const mapping = await db.accountMapping.findUnique({ where: { businessId_key: { businessId, key: "vat_payable" } }, select: { account: { select: { id: true, code: true, name: true } } } });
  if (!mapping) throw new ValidationError("Choose the VAT payable account in the posting rules first.");
  const account = mapping.account;
  const [prior, groups] = await Promise.all([
    db.journalLine.aggregate({ where: { accountId: account.id, entry: { businessId, status: "POSTED", entryDate: { lt: from } } }, _sum: { debitMinor: true, creditMinor: true } }),
    db.$queryRaw<{ sourceType: string | null; isReversal: boolean; debit: string; credit: string }[]>`
      SELECT e."sourceType", (e."reversalOfId" IS NOT NULL) AS "isReversal", sum(l."debitMinor")::text AS "debit", sum(l."creditMinor")::text AS "credit"
      FROM "journal_lines" l JOIN "journal_entries" e ON e."id" = l."entryId"
      WHERE l."accountId" = ${account.id} AND e."businessId" = ${businessId} AND e."status"::text = 'POSTED' AND e."entryDate" BETWEEN ${p.from}::date AND ${p.to}::date
      GROUP BY 1, 2 ORDER BY 2, 1`,
  ]);
  const opening = (prior._sum.creditMinor ?? 0n) - (prior._sum.debitMinor ?? 0n);
  const debit = sumBig(groups.map((g) => BigInt(g.debit)));
  const credit = sumBig(groups.map((g) => BigInt(g.credit)));
  return {
    subtitle: `${account.code} ${account.name}, ${rangeText(p)}`,
    columns: [{ label: "Kind of document" }, { label: "VAT added", numeric: true }, { label: "VAT reduced or paid", numeric: true }, { label: "Net", numeric: true }],
    rows: [
      { kind: "section", cells: ["Opening balance", null, null, opening] },
      ...groups.map((g): ReportRow => ({ cells: [sourceLabelOf(g.sourceType) ?? (g.isReversal ? "Reversals" : "Manual entries"), BigInt(g.credit), BigInt(g.debit), BigInt(g.credit) - BigInt(g.debit)] })),
      { kind: "total", cells: ["Closing balance", credit, debit, opening + credit - debit] },
    ],
    notes: ["VAT on delivered sales, less the VAT of completed returns. VAT on purchases is not tracked: goods receipts and expenses post at full cost.", "Delivery and COD fees carry no VAT in this system. This is not a VAT return."],
    warning: null,
  };
}

// ---------- Aging ----------

const agingColumns = (first: string[]) => [...first.map((label) => ({ label })), ...AGING_BUCKETS.map((label) => ({ label, numeric: true })), { label: "Total", numeric: true }];

async function receivablesAging(businessId: string, p: ReportParams): Promise<Body> {
  validParams(p);
  const before = businessDayStart(addDays(p.to, 1));
  const entries = await db.creditLedgerEntry.findMany({
    where: { businessId, createdAt: { lt: before }, currency: DEFAULT_CURRENCY },
    orderBy: { createdAt: "asc" },
    select: { accountId: true, amountMinor: true, dueOn: true, createdAt: true, account: { select: { companyName: true } } },
  });
  const byAccount = new Map<string, { name: string; items: { dueKey: string; amountMinor: bigint }[] }>();
  for (const e of entries) {
    const row = byAccount.get(e.accountId) ?? { name: e.account.companyName, items: [] };
    row.items.push({ dueKey: e.dueOn ? dateColumnKey(e.dueOn) : businessDateKey(e.createdAt), amountMinor: e.amountMinor });
    byAccount.set(e.accountId, row);
  }
  const aged = [...byAccount.values()].map((a) => ({ name: a.name, ...ageOpenItems(a.items, p.to) })).filter((a) => a.total !== 0n || a.buckets.some((b) => b !== 0n)).sort((a, b) => a.name.localeCompare(b.name));
  const rows = aged.map((a): ReportRow => ({ cells: [a.name, ...a.buckets, -a.unapplied, a.total] }));
  if (rows.length) rows.push({ kind: "total", cells: ["Total", ...AGING_BUCKETS.map((_, i) => sumBig(aged.map((a) => a.buckets[i] ?? 0n))), -sumBig(aged.map((a) => a.unapplied)), sumBig(aged.map((a) => a.total))] });
  const columns = agingColumns(["Wholesale account"]);
  columns.splice(columns.length - 1, 0, { label: "Unused credit", numeric: true });
  return {
    subtitle: `As of ${p.to}`,
    columns,
    rows,
    notes: ["From the wholesale credit ledger. Payments, returns and credits settle the oldest due amounts first.", "The ledger account can differ: credit sales are posted on delivery, adjustments only by hand, and the account may also hold payment gateway money."],
    warning: null,
  };
}

async function payablesAging(businessId: string, p: ReportParams): Promise<Body> {
  const { to } = validParams(p);
  const bills = await db.supplierBill.findMany({
    where: { businessId, billDate: { lte: to }, status: { not: "VOID" }, currency: DEFAULT_CURRENCY, OR: [{ status: { not: "PAID" } }, { supplierPayments: { some: { paidOn: { gt: to } } } }] },
    include: { supplier: { select: { name: true } }, supplierPayments: { where: { paidOn: { lte: to } }, select: { amountMinor: true } } },
  });
  const bySupplier = new Map<string, { name: string; bills: number; buckets: bigint[] }>();
  for (const b of bills) {
    const open = b.amountMinor - sumBig(b.supplierPayments.map((x) => x.amountMinor));
    if (open === 0n) continue;
    const row = bySupplier.get(b.supplierId) ?? { name: b.supplier.name, bills: 0, buckets: AGING_BUCKETS.map(() => 0n) };
    const bucket = agingBucket(dateColumnKey(b.dueDate ?? b.billDate), p.to);
    row.buckets[bucket] = row.buckets[bucket]! + open;
    row.bills++;
    bySupplier.set(b.supplierId, row);
  }
  const aged = [...bySupplier.values()].sort((a, b) => a.name.localeCompare(b.name));
  const rows = aged.map((a): ReportRow => ({ cells: [a.name, String(a.bills), ...a.buckets, sumBig(a.buckets)] }));
  if (rows.length) rows.push({ kind: "total", cells: ["Total", "", ...AGING_BUCKETS.map((_, i) => sumBig(aged.map((a) => a.buckets[i] ?? 0n))), sumBig(aged.flatMap((a) => a.buckets))] });
  return {
    subtitle: `As of ${p.to}`,
    columns: agingColumns(["Supplier", "Open bills"]),
    rows,
    notes: ["From supplier bills and their payments. A bill without a due date is due on its bill date. Bills voided since are left out.", "The ledger account can differ: payables are posted when goods are received, not when the bill arrives."],
    warning: null,
  };
}

// ---------- Branches ----------

/**
 * Ledger lines have no branch, so only entries whose document belongs to one are split: an order sold on a
 * till, and that order's return. Reversals follow the entry they reverse.
 */
async function branchResults(businessId: string, p: ReportParams): Promise<Body> {
  validParams(p);
  const groups = await db.$queryRaw<{ branch: string | null; linked: boolean; income: string; expense: string }[]>`
    SELECT loc."name" AS branch, d.linked, SUM(CASE WHEN d.type = 'INCOME' THEN d.credit - d.debit ELSE 0 END)::text AS income, SUM(CASE WHEN d.type = 'EXPENSE' THEN d.debit - d.credit ELSE 0 END)::text AS expense
    FROM (
      SELECT a."type"::text AS type, l."creditMinor" AS credit, l."debitMinor" AS debit, src."sourceType" IN ('OrderSale', 'OrderCogs', 'Return') AS linked,
             CASE WHEN src."sourceType" IN ('OrderSale', 'OrderCogs') THEN src."sourceId" WHEN src."sourceType" = 'Return' THEN rr."orderId" END AS "orderId"
      FROM "journal_entries" e
      JOIN "journal_lines" l ON l."entryId" = e."id"
      JOIN "accounting_accounts" a ON a."id" = l."accountId"
      LEFT JOIN "journal_entries" r ON r."id" = e."reversalOfId"
      CROSS JOIN LATERAL (SELECT COALESCE(e."sourceType", r."sourceType", '') AS "sourceType", COALESCE(e."sourceId", r."sourceId") AS "sourceId") src
      LEFT JOIN "return_requests" rr ON src."sourceType" = 'Return' AND rr."id" = src."sourceId"
      WHERE e."businessId" = ${businessId} AND e."status"::text = 'POSTED' AND e."entryDate" BETWEEN ${p.from}::date AND ${p.to}::date
        AND a."type"::text IN ('INCOME', 'EXPENSE') AND src."sourceType" <> ${YEAR_END_SOURCE}
    ) d
    LEFT JOIN "pos_sales" s ON s."orderId" = d."orderId"
    LEFT JOIN "pos_shifts" sh ON sh."id" = s."shiftId"
    LEFT JOIN "pos_registers" reg ON reg."id" = sh."registerId"
    LEFT JOIN "retail_locations" loc ON loc."id" = reg."locationId"
    GROUP BY 1, 2`;
  return { subtitle: rangeText(p), ...branchTable(groups.map((g) => ({ ...g, income: BigInt(g.income), expense: BigInt(g.expense) }))) };
}

// ---------- Entry points ----------

const BUILDERS: Record<ReportKey, (businessId: string, p: ReportParams) => Promise<Body>> = {
  "trial-balance": trialBalance,
  "general-ledger": generalLedger,
  "profit-and-loss": profitAndLoss,
  "balance-sheet": balanceSheet,
  "ar-aging": receivablesAging,
  "ap-aging": payablesAging,
  "vat-summary": vatSummary,
  "branch-results": branchResults,
};

export async function buildReport(actor: StaffActor, key: ReportKey, params: ReportParams): Promise<ReportTable> {
  await assertAccounting(actor, "accounting.view");
  return { key, title: REPORTS[key].label, ...(await BUILDERS[key](actor.businessId, params)) };
}

/** Exact decimals; a number (not text) whenever it is safe, so negatives are not read as formulas or quoted. */
function csvValue(cell: ReportCell | undefined): CsvValue {
  if (typeof cell !== "bigint") return cell ?? null;
  return Number.isSafeInteger(Number(cell)) ? Number(cell) / 100 : ledgerDecimal(cell);
}

/** Formula-safe CSV of a report (src/lib/csv.ts). Needs reports.export as well as accounting.view. */
export async function exportReportCsv(actor: StaffActor, key: ReportKey, params: ReportParams): Promise<string> {
  assertCan(actor, "reports.export");
  const report = await buildReport(actor, key, params);
  await db.$transaction((tx) => recordAudit(tx, actor, { action: "accounting_report.exported", entityType: "AccountingReport", entityId: key, after: { ...params, rows: report.rows.length } }));
  return toCsv(report.rows, report.columns.map((c, i) => ({ header: c.label, value: (row: ReportRow) => csvValue(row.cells[i]) })));
}
