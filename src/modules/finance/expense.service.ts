import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertLocationAllowed, scopedLocationIds } from "@/modules/identity/scope";
import { businessDay, type ReportPeriod } from "@/modules/reports/report-filters";
import { num } from "@/modules/reports/sql";
import { EXPENSE_METHODS, expenseDateProblem, normalizeCategoryName, parseExpenseAmount, sameCategoryName } from "./rules";
import { assertBusinessWide } from "./scope";

export const EXPENSES_PAGE_SIZE = 50;

/** False while the Gate 7 migration is not applied; pages then show a neutral message and no forms. */
async function tablesExist(): Promise<boolean> {
  return orIfTableMissing(async (client) => {
    await client.expenseCategory.findFirst({ select: { id: true } });
    await client.expense.findFirst({ select: { id: true } });
    return true;
  }, false);
}

/** False while the migration that adds branches of expenses is not applied. */
async function branchesExist(): Promise<boolean> {
  return orIfTableMissing(async (client) => {
    await client.expenseBranch.findFirst({ select: { expenseId: true } });
    return true;
  }, false);
}

/** The branches whose expenses are read: the actor's, narrowed to the chosen one; null = every expense, also those of no branch. */
async function visibleBranches(actor: StaffActor, chosen?: string): Promise<{ ready: boolean; ids: string[] | null }> {
  const [ready, allowed] = await Promise.all([branchesExist(), scopedLocationIds(actor)]);
  return { ready, ids: chosen ? (!allowed || allowed.includes(chosen) ? [chosen] : []) : allowed };
}

type Branches = Awaited<ReturnType<typeof visibleBranches>>;

/** Staff limited to branches see nothing while no expense can have one. */
function branchWhere({ ready, ids }: Branches): Prisma.ExpenseWhereInput {
  if (ids === null) return {};
  return ready ? { branch: { is: { locationId: { in: ids } } } } : { id: { in: [] } };
}

/** The same on raw SQL, for expenses with the alias "e". */
function branchSql({ ready, ids }: Branches): Prisma.Sql {
  if (ids === null) return Prisma.empty;
  return ready ? Prisma.sql`AND EXISTS (SELECT 1 FROM expense_branches eb WHERE eb."expenseId" = e.id AND eb."locationId" = ANY(${ids}::text[]))` : Prisma.sql`AND FALSE`;
}

/** Branches an expense can be recorded for or filtered by; null until the migration is applied. */
export async function listExpenseLocations(actor: StaffActor) {
  assertCan(actor, "finance.view");
  if (!(await branchesExist())) return null;
  const allowed = await scopedLocationIds(actor);
  return db.retailLocation.findMany({ where: { businessId: actor.businessId, isActive: true, ...(allowed ? { id: { in: allowed } } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true } });
}

const DUPLICATE_WINDOW_MS = 30_000;

const dateOnly = (ymd: string) => new Date(`${ymd}T00:00:00Z`);

function spentWithin(period: Pick<ReportPeriod, "fromDay" | "toDay">) {
  return { ...(period.fromDay ? { gte: dateOnly(period.fromDay) } : {}), lte: dateOnly(period.toDay) };
}

// ---------- Categories ----------

const categorySchema = z.object({ name: z.string().transform(normalizeCategoryName).pipe(z.string().min(2, "Enter a category name").max(60, "Use 60 characters or fewer")) });

/** null = the tables do not exist yet. */
export async function listExpenseCategories(actor: StaffActor) {
  assertCan(actor, "finance.view");
  await assertBusinessWide(actor);
  return orIfTableMissing(
    (client) => client.expenseCategory.findMany({ where: { businessId: actor.businessId }, orderBy: [{ isActive: "desc" }, { name: "asc" }], include: { _count: { select: { expenses: true } } } }),
    null,
  );
}

async function assertNameFree(tx: Prisma.TransactionClient, businessId: string, name: string, exceptId: string | null) {
  const all = await tx.expenseCategory.findMany({ where: { businessId }, select: { id: true, name: true } });
  if (all.some((c) => c.id !== exceptId && sameCategoryName(c.name, name))) {
    throw new ValidationError("A category with this name already exists.", { name: "This name is already used" });
  }
}

export async function saveExpenseCategory(actor: StaffActor, id: string | null, raw: unknown) {
  assertCan(actor, "finance.manage");
  const { name } = categorySchema.parse(raw);
  await assertBusinessWide(actor);
  try {
    return await db.$transaction(async (tx) => {
      const existing = id ? await tx.expenseCategory.findFirst({ where: { id, businessId: actor.businessId } }) : null;
      if (id && !existing) throw new NotFoundError("Expense category");
      await assertNameFree(tx, actor.businessId, name, id);
      const saved = existing
        ? await tx.expenseCategory.update({ where: { id: existing.id }, data: { name } })
        : await tx.expenseCategory.create({ data: { businessId: actor.businessId, name } });
      await recordAudit(tx, actor, {
        action: existing ? "expense_category.renamed" : "expense_category.created",
        entityType: "ExpenseCategory",
        entityId: saved.id,
        before: existing ? { name: existing.name } : undefined,
        after: { name },
      });
      return saved;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ValidationError("A category with this name already exists.", { name: "This name is already used" });
    }
    throw error;
  }
}

/** Deactivated categories keep their expenses and cannot be chosen for new ones. */
export async function setExpenseCategoryActive(actor: StaffActor, id: string, isActive: boolean) {
  assertCan(actor, "finance.manage");
  await assertBusinessWide(actor);
  await db.$transaction(async (tx) => {
    const existing = await tx.expenseCategory.findFirst({ where: { id, businessId: actor.businessId } });
    if (!existing) throw new NotFoundError("Expense category");
    const updated = await tx.expenseCategory.updateMany({ where: { id, businessId: actor.businessId, isActive: !isActive }, data: { isActive } });
    if (updated.count !== 1) throw new ConflictError("This category was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: isActive ? "expense_category.activated" : "expense_category.deactivated", entityType: "ExpenseCategory", entityId: id, before: { isActive: !isActive }, after: { isActive, name: existing.name } });
  });
}

// ---------- Expenses ----------

const expenseSchema = z.object({
  categoryId: z.string().min(1, "Choose a category"),
  amount: z.string().trim().min(1, "Enter an amount"),
  method: z.enum(EXPENSE_METHODS, { message: "Choose cash or bank transfer" }),
  spentOn: z.string().trim().min(1, "Enter the date"),
  payee: z.string().trim().max(120).optional().default(""),
  reference: z.string().trim().max(120).optional().default(""),
  note: z.string().trim().max(500).optional().default(""),
  locationId: z.string().trim().optional().default(""),
});

/** With a location, the expense is recorded for that branch; it must be an active one of the actor's business and scope. */
export async function recordExpense(actor: StaffActor, raw: unknown) {
  assertCan(actor, "finance.manage");
  const input = expenseSchema.parse(raw);
  const errors: Record<string, string> = {};
  const amount = parseExpenseAmount(input.amount);
  if (!amount.ok) errors.amount = amount.problem;
  const dateProblem = expenseDateProblem(input.spentOn, businessDay(new Date()));
  if (dateProblem) errors.spentOn = dateProblem;
  if (!amount.ok || dateProblem) throw new ValidationError("Please correct the highlighted fields.", errors);
  await assertBusinessWide(actor);
  if (input.locationId) await assertLocationAllowed(actor, input.locationId);
  // Otherwise they could not see the expense they recorded.
  else if (await scopedLocationIds(actor)) throw new ValidationError("Choose the branch this was spent for.", { locationId: "Choose a branch" });
  return db.$transaction(async (tx) => {
    const location = input.locationId ? await tx.retailLocation.findFirst({ where: { id: input.locationId, businessId: actor.businessId, isActive: true }, select: { id: true, name: true } }) : null;
    if (input.locationId && !location) throw new ValidationError("Choose an active location.", { locationId: "Choose an active location" });
    const category = await tx.expenseCategory.findFirst({ where: { id: input.categoryId, businessId: actor.businessId, isActive: true }, select: { id: true, name: true } });
    if (!category) throw new ValidationError("Choose an active category.", { categoryId: "Choose an active category" });
    // Taking the number first makes double submissions wait for each other, so the second one sees the first.
    const number = formatDocumentNumber("EXP", await nextSequenceValue(tx, actor.businessId, "EXPENSE"));
    const repeated = await tx.expense.findFirst({
      where: { businessId: actor.businessId, recordedById: actor.userId, categoryId: category.id, amountMinor: amount.amountMinor, method: input.method, spentOn: dateOnly(input.spentOn), payee: input.payee || null, reference: input.reference || null, voidedAt: null, createdAt: { gt: new Date(Date.now() - DUPLICATE_WINDOW_MS) } },
      select: { number: true },
    });
    if (repeated) throw new ConflictError(`${repeated.number} was just recorded with the same details. If this is another expense, wait half a minute or add a reference.`);
    const expense = await tx.expense.create({
      data: {
        businessId: actor.businessId,
        number,
        categoryId: category.id,
        amountMinor: amount.amountMinor,
        method: input.method,
        spentOn: dateOnly(input.spentOn),
        payee: input.payee || null,
        reference: input.reference || null,
        note: input.note || null,
        recordedById: actor.userId,
      },
      select: { id: true, number: true },
    });
    if (location) await tx.expenseBranch.create({ data: { expenseId: expense.id, locationId: location.id } });
    await recordAudit(tx, actor, { action: "expense.recorded", entityType: "Expense", entityId: expense.id, after: { number, category: category.name, amountMinor: amount.amountMinor, method: input.method, spentOn: input.spentOn, payee: input.payee || null, reference: input.reference || null, ...(location ? { location: location.name } : {}) } });
    return expense;
  });
}

const voidSchema = z.object({ reason: z.string().trim().min(3, "Enter a reason").max(300) });

/** The only change an expense allows, once. The row and its number are kept. */
export async function voidExpense(actor: StaffActor, id: string, raw: unknown) {
  assertCan(actor, "finance.manage");
  const { reason } = voidSchema.parse(raw);
  await assertBusinessWide(actor);
  const branches = await visibleBranches(actor);
  await db.$transaction(async (tx) => {
    const expense = await tx.expense.findFirst({ where: { AND: [branchWhere(branches)], id, businessId: actor.businessId }, select: { id: true, number: true, amountMinor: true } });
    if (!expense) throw new NotFoundError("Expense");
    const updated = await tx.expense.updateMany({ where: { id, businessId: actor.businessId, voidedAt: null }, data: { voidedAt: new Date(), voidedById: actor.userId, voidReason: reason } });
    if (updated.count !== 1) throw new ConflictError("This expense is already voided.");
    await recordAudit(tx, actor, { action: "expense.voided", entityType: "Expense", entityId: id, before: { voided: false }, after: { voided: true, number: expense.number, amountMinor: expense.amountMinor }, reason });
  });
}

export interface ExpenseFilters {
  period: Pick<ReportPeriod, "fromDay" | "toDay">;
  categoryId?: string;
  state?: "active" | "voided";
  locationId?: string;
  page?: number;
}

function expenseWhere(actor: StaffActor, f: ExpenseFilters, branches: Branches): Prisma.ExpenseWhereInput {
  return {
    AND: [branchWhere(branches)],
    businessId: actor.businessId,
    spentOn: spentWithin(f.period),
    ...(f.categoryId ? { categoryId: f.categoryId } : {}),
    ...(f.state === "voided" ? { voidedAt: { not: null } } : f.state === "active" ? { voidedAt: null } : {}),
  };
}

async function branchNames(branches: Branches, expenseIds: string[]): Promise<Map<string, string>> {
  if (!branches.ready || expenseIds.length === 0) return new Map();
  const rows = await db.expenseBranch.findMany({ where: { expenseId: { in: expenseIds } }, select: { expenseId: true, location: { select: { name: true } } } });
  return new Map(rows.map((r) => [r.expenseId, r.location.name]));
}

async function staffNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))];
  if (unique.length === 0) return new Map();
  const users = await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

/** null = the tables do not exist yet. Totals cover every match, not just the page, and skip voided entries. */
export async function listExpenses(actor: StaffActor, f: ExpenseFilters) {
  assertCan(actor, "finance.view");
  await assertBusinessWide(actor);
  if (!(await tablesExist())) return null;
  const branches = await visibleBranches(actor, f.locationId);
  const where = expenseWhere(actor, f, branches);
  const total = await db.expense.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / EXPENSES_PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(f.page ?? 1)), pageCount);
  const from = f.period.fromDay ? Prisma.sql`AND "spentOn" >= ${f.period.fromDay}::date` : Prisma.empty;
  const category = f.categoryId ? Prisma.sql`AND "categoryId" = ${f.categoryId}` : Prisma.empty;
  const [rows, [sum]] = await Promise.all([
    db.expense.findMany({ where, orderBy: [{ spentOn: "desc" }, { createdAt: "desc" }], skip: (page - 1) * EXPENSES_PAGE_SIZE, take: EXPENSES_PAGE_SIZE, include: { category: { select: { name: true } } } }),
    db.$queryRaw<{ amount: bigint | null; k: bigint }[]>`
      SELECT SUM("amountMinor") AS amount, COUNT(*) AS k FROM expenses e
      WHERE "businessId" = ${actor.businessId} AND "voidedAt" IS NULL AND "spentOn" <= ${f.period.toDay}::date ${from} ${category} ${branchSql(branches)}`,
  ]);
  const [names, branchOf] = await Promise.all([staffNames(rows.flatMap((r) => [r.recordedById, r.voidedById])), branchNames(branches, rows.map((r) => r.id))]);
  return {
    rows: rows.map((r) => ({ ...r, branch: branchOf.get(r.id) ?? null, recordedBy: r.recordedById ? (names.get(r.recordedById) ?? null) : null, voidedBy: r.voidedById ? (names.get(r.voidedById) ?? null) : null })),
    total,
    page,
    pageCount,
    activeCount: num(sum?.k),
    activeTotalMinor: num(sum?.amount),
  };
}

export const EXPENSE_EXPORT_LIMIT = 20_000;

export async function listExpensesForExport(actor: StaffActor, f: ExpenseFilters) {
  assertCan(actor, "finance.view");
  await assertBusinessWide(actor);
  if (!(await tablesExist())) return null;
  // One row more than the limit, so the caller can tell that the export is cut off.
  const branches = await visibleBranches(actor, f.locationId);
  const rows = await db.expense.findMany({ where: expenseWhere(actor, f, branches), orderBy: [{ spentOn: "desc" }, { createdAt: "desc" }], take: EXPENSE_EXPORT_LIMIT + 1, include: { category: { select: { name: true } } } });
  const [names, branchOf] = await Promise.all([staffNames(rows.map((r) => r.recordedById)), branchNames(branches, rows.map((r) => r.id))]);
  return rows.map((r) => ({ ...r, branch: branchOf.get(r.id) ?? null, recordedBy: r.recordedById ? (names.get(r.recordedById) ?? null) : null }));
}

/** Non-voided expenses by category and by month for the finance report; null = tables missing. */
export async function getExpenseTotals(actor: StaffActor, period: Pick<ReportPeriod, "fromDay" | "toDay">) {
  assertCan(actor, "finance.view");
  await assertBusinessWide(actor);
  if (!(await tablesExist())) return null;
  const from = period.fromDay ? Prisma.sql`AND e."spentOn" >= ${period.fromDay}::date` : Prisma.empty;
  const branches = await visibleBranches(actor);
  const rows = await db.$queryRaw<{ categoryId: string; name: string; month: string; amount: bigint; k: bigint }[]>`
    SELECT c.id AS "categoryId", c.name, to_char(e."spentOn", 'YYYY-MM') AS month, SUM(e."amountMinor") AS amount, COUNT(*) AS k
    FROM expenses e JOIN expense_categories c ON c.id = e."categoryId"
    WHERE e."businessId" = ${actor.businessId} AND e."voidedAt" IS NULL AND e."spentOn" <= ${period.toDay}::date ${from} ${branchSql(branches)}
    GROUP BY 1, 2, 3`;
  const byMonth = new Map<string, number>();
  const byCategory = new Map<string, { id: string; name: string; amountMinor: number; count: number }>();
  let totalMinor = 0;
  for (const r of rows) {
    const amount = num(r.amount);
    totalMinor += amount;
    byMonth.set(r.month, (byMonth.get(r.month) ?? 0) + amount);
    const entry = byCategory.get(r.categoryId) ?? { id: r.categoryId, name: r.name, amountMinor: 0, count: 0 };
    entry.amountMinor += amount;
    entry.count += num(r.k);
    byCategory.set(r.categoryId, entry);
  }
  return { totalMinor, byMonth, byCategory: [...byCategory.values()].sort((a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name)) };
}
