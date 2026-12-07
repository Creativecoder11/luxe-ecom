import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { CsvParseError, parseCsv } from "@/lib/csv-parse";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import type { StaffActor } from "@/modules/identity/actor";
import { assertAccounting } from "./access";
import { dateColumnKey, daysBetween, parseDateKey, parseStatementRows, statementMatchError } from "./rules";

export const STATEMENT_PAGE_SIZE = 25;
const MAX_CSV_CHARS = 1_000_000;
const MAX_CSV_ROWS = 2000;
const CANDIDATES_PER_LINE = 10;

async function ownedAssetAccount(client: Prisma.TransactionClient, businessId: string, accountId: string) {
  const account = await client.accountingAccount.findFirst({ where: { id: accountId, businessId, type: "ASSET" }, select: { id: true, code: true, name: true, isActive: true } });
  if (!account) throw new NotFoundError("Asset account");
  return account;
}

/** Asset accounts with how much of their imported statement is still unmatched. */
export async function listBankAccounts(actor: StaffActor) {
  await assertAccounting(actor, "accounting.view");
  const [accounts, all, unmatched] = await Promise.all([
    db.accountingAccount.findMany({ where: { businessId: actor.businessId, type: "ASSET" }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, isActive: true } }),
    db.bankStatementLine.groupBy({ by: ["accountId"], where: { businessId: actor.businessId }, _count: { _all: true } }),
    db.bankStatementLine.groupBy({ by: ["accountId"], where: { businessId: actor.businessId, journalLineId: null }, _count: { _all: true } }),
  ]);
  const count = (groups: { accountId: string; _count: { _all: number } }[], id: string) => groups.find((g) => g.accountId === id)?._count._all ?? 0;
  return accounts.map((a) => ({ ...a, lines: count(all, a.id), unmatched: count(unmatched, a.id) })).filter((a) => a.isActive || a.lines > 0);
}

// ---------- Import ----------

export interface StatementImportReport {
  applied: boolean;
  rows: number;
  newRows: number;
  duplicates: number;
  issues: { line: number | null; message: string }[];
}

const importKeyOf = (accountId: string, identity: string) => createHash("sha256").update(`${accountId}|${identity}`).digest("hex");

/**
 * CSV with the columns date, description, amount and (optional) reference. Every row is validated
 * first: with any problem nothing is imported. Rows imported before are skipped by their importKey.
 */
export async function importStatement(actor: StaffActor, accountId: string, csv: string, options: { apply: boolean }): Promise<StatementImportReport> {
  await assertAccounting(actor, "accounting.manage");
  const account = await ownedAssetAccount(db, actor.businessId, accountId);
  if (!account.isActive) throw new ConflictError("This account is inactive.");
  const report = (extra: Partial<StatementImportReport>): StatementImportReport => ({ applied: false, rows: 0, newRows: 0, duplicates: 0, issues: [], ...extra });
  if (csv.length > MAX_CSV_CHARS) return report({ issues: [{ line: null, message: "The file is too large (1 MB at most)." }] });
  let parsed;
  try {
    parsed = parseCsv(csv, { maxRows: MAX_CSV_ROWS });
  } catch (error) {
    if (error instanceof CsvParseError) return report({ issues: [{ line: null, message: error.message }] });
    throw error;
  }
  const headers = parsed.headers.map((h) => h.toLowerCase());
  const missing = ["date", "description", "amount"].filter((h) => !headers.includes(h));
  if (missing.length) return report({ issues: [{ line: null, message: `Missing columns: ${missing.join(", ")}.` }] });
  const { rows, issues } = parseStatementRows(parsed.rows);
  if (issues.length) return report({ rows: parsed.rows.length, issues });
  if (rows.length === 0) return report({ issues: [{ line: null, message: "The file has no rows." }] });

  const data = rows.map((r) => ({
    businessId: actor.businessId,
    accountId: account.id,
    lineDate: parseDateKey(r.dateKey)!,
    description: r.description,
    reference: r.reference || null,
    amountMinor: BigInt(r.amountMinor),
    importKey: importKeyOf(account.id, r.identity),
  }));
  if (!options.apply) {
    const duplicates = await db.bankStatementLine.count({ where: { accountId: account.id, importKey: { in: data.map((d) => d.importKey) } } });
    return report({ rows: rows.length, newRows: rows.length - duplicates, duplicates });
  }
  return db.$transaction(async (tx) => {
    const created = await tx.bankStatementLine.createMany({ data, skipDuplicates: true });
    await recordAudit(tx, actor, { action: "bank_statement.imported", entityType: "AccountingAccount", entityId: account.id, after: { account: account.code, rows: rows.length, imported: created.count, duplicates: rows.length - created.count } });
    return report({ applied: true, rows: rows.length, newRows: created.count, duplicates: rows.length - created.count });
  }, HEAVY_TRANSACTION);
}

// ---------- Matching ----------

const matchSchema = z.object({ statementLineId: z.string().min(1), journalLineId: z.string().min(1, "Choose a ledger line") });

/** Links one statement line to one posted ledger line of the same account and exactly the same amount. */
export async function matchStatementLine(actor: StaffActor, raw: unknown) {
  await assertAccounting(actor, "accounting.manage");
  const input = matchSchema.parse(raw);
  try {
    await db.$transaction(async (tx) => {
      const line = await tx.bankStatementLine.findFirst({ where: { id: input.statementLineId, businessId: actor.businessId } });
      if (!line) throw new NotFoundError("Statement line");
      const ledger = await tx.journalLine.findFirst({ where: { id: input.journalLineId, accountId: line.accountId, entry: { businessId: actor.businessId, status: "POSTED" } }, include: { entry: { select: { number: true } } } });
      if (!ledger) throw new NotFoundError("Posted ledger line of this account");
      const problem = statementMatchError(line.amountMinor, ledger);
      if (problem) throw new ValidationError(problem, { journalLineId: problem });
      const matched = await tx.bankStatementLine.updateMany({ where: { id: line.id, journalLineId: null }, data: { journalLineId: ledger.id, matchedAt: new Date(), matchedById: actor.userId } });
      if (matched.count !== 1) throw new ConflictError("This statement line is already matched.");
      await recordAudit(tx, actor, { action: "bank_statement.matched", entityType: "BankStatementLine", entityId: line.id, after: { journalLineId: ledger.id, entry: ledger.entry.number, amountMinor: line.amountMinor } });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("This ledger line is already matched to another statement line.");
    throw error;
  }
}

export async function unmatchStatementLine(actor: StaffActor, statementLineId: string) {
  await assertAccounting(actor, "accounting.manage");
  await db.$transaction(async (tx) => {
    const line = await tx.bankStatementLine.findFirst({ where: { id: statementLineId, businessId: actor.businessId } });
    if (!line) throw new NotFoundError("Statement line");
    const cleared = line.journalLineId ? await tx.bankStatementLine.updateMany({ where: { id: line.id, journalLineId: line.journalLineId }, data: { journalLineId: null, matchedAt: null, matchedById: null } }) : { count: 0 };
    if (cleared.count !== 1) throw new ConflictError("This statement line is not matched.");
    await recordAudit(tx, actor, { action: "bank_statement.unmatched", entityType: "BankStatementLine", entityId: line.id, before: { journalLineId: line.journalLineId, matchedAt: line.matchedAt, matchedById: line.matchedById } });
  });
}

/** Removes a line imported by mistake (wrong file or account). A matched line is unmatched first. */
export async function deleteStatementLine(actor: StaffActor, statementLineId: string) {
  await assertAccounting(actor, "accounting.manage");
  await db.$transaction(async (tx) => {
    const line = await tx.bankStatementLine.findFirst({ where: { id: statementLineId, businessId: actor.businessId } });
    if (!line) throw new NotFoundError("Statement line");
    const deleted = await tx.bankStatementLine.deleteMany({ where: { id: line.id, journalLineId: null } });
    if (deleted.count !== 1) throw new ConflictError("Unmatch this statement line before deleting it.");
    await recordAudit(tx, actor, { action: "bank_statement.deleted", entityType: "BankStatementLine", entityId: line.id, before: { accountId: line.accountId, lineDate: dateColumnKey(line.lineDate), description: line.description, reference: line.reference, amountMinor: line.amountMinor } });
  });
}

// ---------- Reconciliation ----------

export async function getReconciliation(actor: StaffActor, accountId: string, options: { asOf: string; view: "unmatched" | "matched"; page?: number }) {
  await assertAccounting(actor, "accounting.view");
  const businessId = actor.businessId;
  const account = await ownedAssetAccount(db, businessId, accountId);
  const asOf = parseDateKey(options.asOf);
  if (!asOf) throw new ValidationError("Enter a valid date.");
  const posted = { accountId, entry: { businessId, status: "POSTED", entryDate: { lte: asOf } } } satisfies Prisma.JournalLineWhereInput;
  const statement = { accountId, businessId, lineDate: { lte: asOf } } satisfies Prisma.BankStatementLineWhereInput;
  // Matched on or before the date on both sides: a later statement line does not clear a ledger line yet.
  const uncleared = { ...posted, OR: [{ bankStatementLine: { is: null } }, { bankStatementLine: { is: { lineDate: { gt: asOf } } } }] } satisfies Prisma.JournalLineWhereInput;
  const unmatchedStatement = { ...statement, OR: [{ journalLineId: null }, { journalLine: { is: { entry: { entryDate: { gt: asOf } } } } }] } satisfies Prisma.BankStatementLineWhereInput;
  const where: Prisma.BankStatementLineWhereInput = { ...statement, journalLineId: options.view === "matched" ? { not: null } : null };
  const page = Math.max(1, Math.floor(options.page ?? 1));

  const [ledger, openLedger, bank, openBank, total, lines, outstanding] = await Promise.all([
    db.journalLine.aggregate({ where: posted, _sum: { debitMinor: true, creditMinor: true } }),
    db.journalLine.aggregate({ where: uncleared, _sum: { debitMinor: true, creditMinor: true }, _count: { _all: true } }),
    db.bankStatementLine.aggregate({ where: statement, _sum: { amountMinor: true }, _count: { _all: true } }),
    db.bankStatementLine.aggregate({ where: unmatchedStatement, _sum: { amountMinor: true }, _count: { _all: true } }),
    db.bankStatementLine.count({ where }),
    db.bankStatementLine.findMany({
      where,
      orderBy: [{ lineDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      skip: (page - 1) * STATEMENT_PAGE_SIZE,
      take: STATEMENT_PAGE_SIZE,
      include: { journalLine: { select: { entry: { select: { id: true, number: true, entryDate: true, memo: true } } } } },
    }),
    db.journalLine.findMany({ where: uncleared, orderBy: [{ entry: { entryDate: "desc" } }, { id: "asc" }], take: 50, include: { entry: { select: { id: true, number: true, entryDate: true, memo: true } } } }),
  ]);

  const open = lines.filter((l) => !l.journalLineId);
  const moneyIn = [...new Set(open.filter((l) => l.amountMinor > 0n).map((l) => l.amountMinor))];
  const moneyOut = [...new Set(open.filter((l) => l.amountMinor < 0n).map((l) => -l.amountMinor))];
  const candidates = open.length
    ? await db.journalLine.findMany({
        where: { accountId, entry: { businessId, status: "POSTED" }, bankStatementLine: { is: null }, OR: [{ debitMinor: { in: moneyIn } }, { creditMinor: { in: moneyOut } }] },
        orderBy: [{ entry: { entryDate: "desc" } }, { id: "asc" }],
        take: 1000,
        include: { entry: { select: { number: true, entryDate: true, memo: true, reversalOfId: true, reversedBy: { select: { id: true } } } } },
      })
    : [];

  const ledgerMinor = (ledger._sum.debitMinor ?? 0n) - (ledger._sum.creditMinor ?? 0n);
  const openLedgerMinor = (openLedger._sum.debitMinor ?? 0n) - (openLedger._sum.creditMinor ?? 0n);
  const openBankMinor = openBank._sum.amountMinor ?? 0n;
  return {
    account,
    summary: {
      ledgerMinor,
      openLedgerMinor,
      openLedgerCount: openLedger._count._all,
      statementMinor: bank._sum.amountMinor ?? 0n,
      statementCount: bank._count._all,
      openBankMinor,
      openBankCount: openBank._count._all,
      /** What the bank should show: the ledger without entries the bank has not seen, plus bank lines not in the ledger. */
      expectedBankMinor: ledgerMinor - openLedgerMinor + openBankMinor,
    },
    page,
    pageCount: Math.max(1, Math.ceil(total / STATEMENT_PAGE_SIZE)),
    total,
    lines: lines.map((l) => ({
      id: l.id,
      lineDate: l.lineDate,
      description: l.description,
      reference: l.reference,
      amountMinor: l.amountMinor,
      matchedTo: l.journalLine?.entry ?? null,
      candidates: l.journalLineId
        ? []
        : candidates
            .filter((c) => statementMatchError(l.amountMinor, c) === null)
            .sort((a, b) => Math.abs(daysBetween(dateColumnKey(a.entry.entryDate), dateColumnKey(l.lineDate))) - Math.abs(daysBetween(dateColumnKey(b.entry.entryDate), dateColumnKey(l.lineDate))))
            .slice(0, CANDIDATES_PER_LINE)
            .map((c) => ({ id: c.id, number: c.entry.number, dateKey: dateColumnKey(c.entry.entryDate), memo: c.entry.memo, reversed: c.entry.reversalOfId !== null || c.entry.reversedBy !== null })),
    })),
    outstanding: outstanding.map((o) => ({ id: o.id, entry: o.entry, amountMinor: o.debitMinor - o.creditMinor })),
  };
}
