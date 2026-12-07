import "server-only";
import { z } from "zod";
import { Prisma, type JournalStatus } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { approvalRequired, assertApprovedTx } from "@/modules/approvals/requirement";
import { recordAudit } from "@/modules/audit/service";
import type { StaffActor } from "@/modules/identity/actor";
import { assertAccounting } from "./access";
import { assertPeriodOpenTx } from "./period.service";
import { isLedgerSource, isSourceType, sourceLabelOf, YEAR_END_SOURCE } from "./posting-rules";
import { dateColumnKey, isDateKey, journalLinesError, parseDateKey, parseLineInputs, reversalError, reverseLines, sumBig, type LedgerLine } from "./rules";

type Tx = Prisma.TransactionClient;

export const JOURNAL_PAGE_SIZE = 50;

// ---------- Shared steps (callers have already checked access) ----------

interface NewEntry {
  dateKey: string;
  memo: string;
  lines: readonly LedgerLine[];
  source?: { type: string; id: string };
  reversalOfId?: string;
}

const lineData = (lines: readonly LedgerLine[]) => lines.map((l) => ({ accountId: l.accountId, debitMinor: l.debitMinor, creditMinor: l.creditMinor, memo: l.memo ?? null }));

/** Inserts a DRAFT entry (the database accepts nothing else) in an open period. */
export async function createEntryTx(tx: Tx, actor: StaffActor, entry: NewEntry) {
  const problem = journalLinesError(entry.lines);
  if (problem) throw new ValidationError(problem, { lines: problem });
  await assertPeriodOpenTx(tx, actor.businessId, entry.dateKey);
  const number = formatDocumentNumber("JE", await nextSequenceValue(tx, actor.businessId, "JE"));
  return tx.journalEntry.create({
    data: {
      businessId: actor.businessId,
      number,
      entryDate: parseDateKey(entry.dateKey)!,
      memo: entry.memo,
      sourceType: entry.source?.type ?? null,
      sourceId: entry.source?.id ?? null,
      reversalOfId: entry.reversalOfId ?? null,
      createdById: actor.userId,
      journalLines: { create: lineData(entry.lines) },
    },
    select: { id: true, number: true },
  });
}

/** DRAFT → POSTED. Checked here for clear messages; the trigger enforces balance and open period again. */
export async function postEntryTx(tx: Tx, actor: StaffActor, entryId: string) {
  const entry = await tx.journalEntry.findFirst({ where: { id: entryId, businessId: actor.businessId }, include: { journalLines: { include: { account: { select: { code: true, isActive: true, businessId: true } } } } } });
  if (!entry) throw new NotFoundError("Journal entry");
  if (entry.status !== "DRAFT") throw new ConflictError("This entry is already posted.");
  const problem = journalLinesError(entry.journalLines);
  if (problem) throw new ValidationError(problem, { lines: problem });
  const inactive = entry.journalLines.find((l) => !l.account.isActive || l.account.businessId !== actor.businessId);
  // A reversal and a year-end closing may use an account that was deactivated since: they only cancel what is already there.
  if (inactive && !entry.reversalOfId && entry.sourceType !== YEAR_END_SOURCE) throw new DomainError(`Account ${inactive.account.code} is inactive. Choose another account.`, "ACCOUNT_INACTIVE");
  await assertPeriodOpenTx(tx, actor.businessId, dateColumnKey(entry.entryDate));
  const posted = await tx.journalEntry.updateMany({ where: { id: entry.id, status: "DRAFT" }, data: { status: "POSTED", postedAt: new Date(), postedById: actor.userId } });
  if (posted.count !== 1) throw new ConflictError("This entry was just changed by someone else. Reload and try again.");
  await recordAudit(tx, actor, {
    action: "journal_entry.posted",
    entityType: "JournalEntry",
    entityId: entry.id,
    before: { status: "DRAFT" },
    after: { status: "POSTED", number: entry.number, entryDate: dateColumnKey(entry.entryDate), totalMinor: sumBig(entry.journalLines.map((l) => l.debitMinor)), sourceType: entry.sourceType, sourceId: entry.sourceId },
  });
  return { id: entry.id, number: entry.number };
}

// ---------- Manual entries ----------

export const entrySchema = z.object({
  entryDate: z.string().trim().refine(isDateKey, "Enter the date"),
  memo: z.string().trim().min(3, "Describe the entry").max(300),
  lines: z
    .array(z.object({ accountId: z.string().max(40).default(""), debit: z.string().max(30).default(""), credit: z.string().max(30).default(""), memo: z.string().trim().max(200).default("") }))
    .min(2, "An entry needs at least two lines")
    .max(100),
});

async function validEntry(tx: Tx, actor: StaffActor, raw: unknown) {
  const input = entrySchema.parse(raw);
  const { lines, errors } = parseLineInputs(input.lines);
  const ids = [...new Set(lines.map((l) => l.accountId).filter(Boolean))];
  const accounts = await tx.accountingAccount.findMany({ where: { id: { in: ids }, businessId: actor.businessId, isActive: true }, select: { id: true } });
  lines.forEach((l, i) => {
    if (l.accountId && !accounts.some((a) => a.id === l.accountId)) errors[`lines.${i}.accountId`] = "Choose an active account";
  });
  if (Object.keys(errors).length) throw new ValidationError(errors.lines ?? "Please correct the highlighted fields.", errors);
  return { dateKey: input.entryDate, memo: input.memo, lines };
}

const auditLines = (lines: readonly LedgerLine[]) => lines.map((l) => ({ accountId: l.accountId, debitMinor: l.debitMinor, creditMinor: l.creditMinor }));

export async function createDraft(actor: StaffActor, raw: unknown) {
  await assertAccounting(actor, "accounting.manage");
  return db.$transaction(async (tx) => {
    const entry = await validEntry(tx, actor, raw);
    const created = await createEntryTx(tx, actor, entry);
    await recordAudit(tx, actor, { action: "journal_entry.created", entityType: "JournalEntry", entityId: created.id, after: { number: created.number, entryDate: entry.dateKey, memo: entry.memo, lines: auditLines(entry.lines) } });
    return created;
  }, HEAVY_TRANSACTION);
}

export async function updateDraft(actor: StaffActor, id: string, raw: unknown) {
  await assertAccounting(actor, "accounting.manage");
  return db.$transaction(async (tx) => {
    const entry = await validEntry(tx, actor, raw);
    const existing = await tx.journalEntry.findFirst({ where: { id, businessId: actor.businessId }, include: { journalLines: true } });
    if (!existing) throw new NotFoundError("Journal entry");
    if (existing.sourceType) throw new ConflictError("Automatic entries are not edited by hand.");
    await assertPeriodOpenTx(tx, actor.businessId, entry.dateKey);
    const updated = await tx.journalEntry.updateMany({ where: { id, status: "DRAFT" }, data: { entryDate: parseDateKey(entry.dateKey)!, memo: entry.memo } });
    if (updated.count !== 1) throw new ConflictError("Only drafts can be edited. Reverse a posted entry instead.");
    await tx.journalLine.deleteMany({ where: { entryId: id } });
    await tx.journalLine.createMany({ data: lineData(entry.lines).map((l) => ({ ...l, entryId: id })) });
    await recordAudit(tx, actor, {
      action: "journal_entry.updated",
      entityType: "JournalEntry",
      entityId: id,
      before: { entryDate: dateColumnKey(existing.entryDate), memo: existing.memo, lines: auditLines(existing.journalLines) },
      after: { entryDate: entry.dateKey, memo: entry.memo, lines: auditLines(entry.lines) },
    });
  }, HEAVY_TRANSACTION);
}

export async function deleteDraft(actor: StaffActor, id: string) {
  await assertAccounting(actor, "accounting.manage");
  return db.$transaction(async (tx) => {
    const entry = await tx.journalEntry.findFirst({ where: { id, businessId: actor.businessId }, include: { journalLines: true } });
    if (!entry) throw new NotFoundError("Journal entry");
    const deleted = await tx.journalEntry.deleteMany({ where: { id, status: "DRAFT" } });
    if (deleted.count !== 1) throw new ConflictError("Only drafts can be deleted. Reverse a posted entry instead.");
    await recordAudit(tx, actor, {
      action: "journal_entry.deleted",
      entityType: "JournalEntry",
      entityId: id,
      before: { number: entry.number, entryDate: dateColumnKey(entry.entryDate), memo: entry.memo, lines: auditLines(entry.journalLines) },
    });
  });
}

export async function postEntry(actor: StaffActor, id: string) {
  await assertAccounting(actor, "accounting.post");
  const required = await approvalRequired(actor.businessId, "JournalEntry");
  return db.$transaction(async (tx) => {
    // Locked, so a draft edited at this moment cannot be posted on the approval of its old text.
    await tx.$queryRaw`SELECT "id" FROM "journal_entries" WHERE "id" = ${id} AND "businessId" = ${actor.businessId} FOR UPDATE`;
    const entry = await tx.journalEntry.findFirst({ where: { id, businessId: actor.businessId }, select: { id: true, status: true, updatedAt: true } });
    if (!entry) throw new NotFoundError("Journal entry");
    if (entry.status === "DRAFT") await assertApprovedTx(tx, required, actor.businessId, "JournalEntry", entry);
    return postEntryTx(tx, actor, id);
  }, HEAVY_TRANSACTION);
}

// ---------- Reversal ----------

/**
 * A year-end or opening entry is cancelled on its own date, so no balance in between is wrong; the period
 * check then requires that the period was reopened. A closed later year would be built on the old result.
 */
async function assertLedgerReversalTx(tx: Tx, businessId: string, entry: { id: string; entryDate: Date; sourceType: string | null }, dateKey: string) {
  if (!isLedgerSource(entry.sourceType)) return;
  const own = dateColumnKey(entry.entryDate);
  if (dateKey !== own) throw new ValidationError(`Date this reversal ${own}, like the entry itself.`, { entryDate: `Use ${own}` });
  const later = await tx.journalEntry.findFirst({ where: { businessId, sourceType: YEAR_END_SOURCE, status: "POSTED", reversedBy: { is: null }, entryDate: entry.sourceType === YEAR_END_SOURCE ? { gt: entry.entryDate } : { gte: entry.entryDate } }, select: { number: true, entryDate: true } });
  if (later) throw new ConflictError(`The year ending ${dateColumnKey(later.entryDate)} is closed with ${later.number}. Reverse that entry first.`);
}

/** Creates and posts the opposite entry, linked by reversalOfId (unique: an entry is reversed once). */
export async function reverseEntryTx(tx: Tx, actor: StaffActor, entryId: string, options: { dateKey: string; memo: string; source?: { type: string; id: string }; reason: string }) {
  const entry = await tx.journalEntry.findFirst({ where: { id: entryId, businessId: actor.businessId }, include: { reversedBy: { select: { id: true } }, journalLines: { include: { bankStatementLine: { select: { id: true } } } } } });
  if (!entry) throw new NotFoundError("Journal entry");
  const problem = reversalError({ status: entry.status, reversalOfId: entry.reversalOfId, reversed: entry.reversedBy !== null });
  if (problem) throw new ConflictError(problem);
  if (entry.journalLines.some((l) => l.bankStatementLine)) throw new ConflictError("A line of this entry is matched to a bank statement. Unmatch it first.");
  if (options.dateKey < dateColumnKey(entry.entryDate)) throw new ValidationError("The reversal cannot be dated before the entry.", { entryDate: "Use the entry's date or later" });
  await assertLedgerReversalTx(tx, actor.businessId, entry, options.dateKey);
  const reversal = await createEntryTx(tx, actor, { dateKey: options.dateKey, memo: options.memo, lines: reverseLines(entry.journalLines), source: options.source, reversalOfId: entry.id });
  await postEntryTx(tx, actor, reversal.id);
  await recordAudit(tx, actor, { action: "journal_entry.reversed", entityType: "JournalEntry", entityId: entry.id, after: { number: entry.number, reversal: reversal.number, entryDate: options.dateKey }, reason: options.reason });
  return reversal;
}

const reverseSchema = z.object({ entryDate: z.string().trim().refine(isDateKey, "Enter the date"), reason: z.string().trim().min(3, "Say why").max(200) });

export async function reverseEntry(actor: StaffActor, id: string, raw: unknown) {
  await assertAccounting(actor, "accounting.post");
  const input = reverseSchema.parse(raw);
  try {
    return await db.$transaction(async (tx) => {
      const entry = await tx.journalEntry.findFirst({ where: { id, businessId: actor.businessId }, select: { number: true } });
      if (!entry) throw new NotFoundError("Journal entry");
      return reverseEntryTx(tx, actor, id, { dateKey: input.entryDate, memo: `Reversal of ${entry.number}: ${input.reason}`, reason: input.reason });
    }, HEAVY_TRANSACTION);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("This entry was already reversed.");
    throw error;
  }
}

// ---------- Reading ----------

export interface JournalFilters {
  q?: string;
  status?: string;
  source?: string;
  accountId?: string;
  from?: string;
  to?: string;
  page?: number;
}

export async function listEntries(actor: StaffActor, filters: JournalFilters) {
  await assertAccounting(actor, "accounting.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const status: JournalStatus | undefined = filters.status === "DRAFT" || filters.status === "POSTED" ? filters.status : undefined;
  const from = filters.from ? parseDateKey(filters.from) : null;
  const to = filters.to ? parseDateKey(filters.to) : null;
  const source = filters.source === "manual" ? null : filters.source && (isSourceType(filters.source) || isLedgerSource(filters.source)) ? filters.source : undefined;
  const where: Prisma.JournalEntryWhereInput = {
    businessId: actor.businessId,
    ...(status ? { status } : {}),
    ...(source !== undefined ? { sourceType: source } : {}),
    ...(filters.accountId ? { journalLines: { some: { accountId: filters.accountId } } } : {}),
    ...(from || to ? { entryDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    ...(filters.q ? { OR: [{ number: { contains: filters.q, mode: "insensitive" } }, { memo: { contains: filters.q, mode: "insensitive" } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.journalEntry.findMany({
      where,
      orderBy: [{ entryDate: "desc" }, { number: "desc" }],
      skip: (page - 1) * JOURNAL_PAGE_SIZE,
      take: JOURNAL_PAGE_SIZE,
      include: { journalLines: { select: { debitMinor: true } }, reversedBy: { select: { number: true } }, reversalOf: { select: { number: true } } },
    }),
    db.journalEntry.count({ where }),
  ]);
  return {
    rows: rows.map(({ journalLines, ...r }) => ({ ...r, totalMinor: sumBig(journalLines.map((l) => l.debitMinor)), sourceLabel: sourceLabelOf(r.sourceType) ?? "Manual" })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / JOURNAL_PAGE_SIZE)),
  };
}

/** Where the source document can be opened, when it has a page. */
function sourceHref(type: string | null, id: string | null): string | null {
  if (!type || !id) return null;
  if (type === "OrderSale" || type === "OrderCogs") return `/admin/orders/${id}`;
  if (type === "Return") return `/admin/returns/${id}`;
  if (type === YEAR_END_SOURCE) return "/admin/accounts/year-end";
  if (isLedgerSource(type)) return "/admin/accounts/opening";
  return type === "CodRemittance" ? `/admin/couriers/remittances/${id}` : null;
}

export async function getEntry(actor: StaffActor, id: string) {
  await assertAccounting(actor, "accounting.view");
  const entry = await db.journalEntry.findFirst({
    where: { id, businessId: actor.businessId },
    include: {
      journalLines: { orderBy: { id: "asc" }, include: { account: { select: { id: true, code: true, name: true } }, bankStatementLine: { select: { id: true } } } },
      reversalOf: { select: { id: true, number: true } },
      reversedBy: { select: { id: true, number: true } },
    },
  });
  if (!entry) throw new NotFoundError("Journal entry");
  const userIds = [entry.createdById, entry.postedById].filter((v): v is string => !!v);
  const users = await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } });
  const nameOf = (userId: string | null) => users.find((u) => u.id === userId)?.name ?? null;
  const dateKey = dateColumnKey(entry.entryDate);
  return {
    ...entry,
    dateKey,
    createdByName: nameOf(entry.createdById),
    postedByName: nameOf(entry.postedById),
    totalMinor: sumBig(entry.journalLines.map((l) => l.debitMinor)),
    sourceLabel: sourceLabelOf(entry.sourceType),
    /** Year-end and opening entries: cancelled on their own date only. */
    isLedgerEntry: isLedgerSource(entry.sourceType),
    sourceHref: sourceHref(entry.sourceType, entry.sourceId),
    canReverse: reversalError({ status: entry.status, reversalOfId: entry.reversalOfId, reversed: entry.reversedBy !== null }) === null,
  };
}
