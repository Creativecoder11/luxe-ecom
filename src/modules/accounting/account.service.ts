import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import type { StaffActor } from "@/modules/identity/actor";
import { assertAccounting, lockLedgerSetup } from "./access";
import { findOpeningEntry } from "./opening-date";
import { YEAR_END_SOURCE, type AccountMap } from "./posting-rules";
import { accountTree, businessDateKey, dateColumnKey, expenseCategoryIdOf, expenseCategoryKey, MAPPINGS, mappingDefinition, NOT_NEEDED_BY_DOCUMENTS, parseDateKey, STANDARD_ACCOUNTS, wouldCreateCycle, type MappingDefinition } from "./rules";

export async function listAccounts(actor: StaffActor, options: { activeOnly?: boolean } = {}) {
  await assertAccounting(actor, "accounting.view");
  const accounts = await db.accountingAccount.findMany({
    where: { businessId: actor.businessId, ...(options.activeOnly ? { isActive: true } : {}) },
    select: { id: true, code: true, name: true, type: true, parentId: true, isActive: true },
  });
  return accountTree(accounts);
}

/** The chart with posted balances to date. */
export async function chartOfAccounts(actor: StaffActor) {
  await assertAccounting(actor, "accounting.view");
  const [accounts, sums] = await Promise.all([
    db.accountingAccount.findMany({ where: { businessId: actor.businessId }, include: { accountMappings: { select: { key: true } } } }),
    db.journalLine.groupBy({ by: ["accountId"], where: { entry: { businessId: actor.businessId, status: "POSTED" } }, _sum: { debitMinor: true, creditMinor: true } }),
  ]);
  const byAccount = new Map(sums.map((s) => [s.accountId, { debit: s._sum.debitMinor ?? 0n, credit: s._sum.creditMinor ?? 0n }]));
  return accountTree(accounts).map(({ account, depth }) => ({ ...account, depth, ...(byAccount.get(account.id) ?? { debit: 0n, credit: 0n }) }));
}

export async function getAccount(actor: StaffActor, id: string) {
  await assertAccounting(actor, "accounting.view");
  const account = await db.accountingAccount.findFirst({
    where: { id, businessId: actor.businessId },
    include: { accountMappings: { select: { key: true } }, _count: { select: { journalLines: true, children: true, bankStatementLines: true } } },
  });
  if (!account) throw new NotFoundError("Account");
  return account;
}

export const accountSchema = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9.-]{1,20}$/, "Use up to 20 letters, digits, dots or hyphens"),
  name: z.string().trim().min(2, "Enter the account name").max(120),
  type: z.enum(["ASSET", "LIABILITY", "EQUITY", "INCOME", "EXPENSE"], { message: "Choose a type" }),
  parentId: z.string().trim().optional().default(""),
  isActive: z.boolean().default(true),
});

/** Creates or edits an account. Deactivating keeps its history; an account in use keeps its type. */
export async function saveAccount(actor: StaffActor, id: string | null, raw: unknown) {
  await assertAccounting(actor, "accounting.manage");
  const input = accountSchema.parse(raw);
  try {
    return await db.$transaction(async (tx) => {
      await lockLedgerSetup(tx, actor.businessId);
      const all = await tx.accountingAccount.findMany({
        where: { businessId: actor.businessId },
        include: { accountMappings: { select: { key: true } }, _count: { select: { journalLines: true, bankStatementLines: true } } },
      });
      const existing = id ? all.find((a) => a.id === id) : undefined;
      if (id && !existing) throw new NotFoundError("Account");
      const children = existing ? all.filter((a) => a.parentId === existing.id) : [];
      const errors: Record<string, string> = {};
      if (input.parentId) {
        const parent = all.find((a) => a.id === input.parentId);
        if (!parent || (!parent.isActive && parent.id !== existing?.parentId)) errors.parentId = "Choose an active account";
        else if (parent.type !== input.type) errors.parentId = "The parent must have the same type";
        else if (existing && wouldCreateCycle(all, existing.id, parent.id)) errors.parentId = "An account cannot be under itself";
      }
      if (existing && existing.type !== input.type && (existing._count.journalLines || existing._count.bankStatementLines || existing.accountMappings.length || children.length)) {
        errors.type = "The account is in use, so its type cannot change";
      }
      if (existing?.isActive && !input.isActive) {
        if (existing.accountMappings.length) errors.isActive = "The account is used by a posting rule. Choose another account there first.";
        else if (children.some((c) => c.isActive)) errors.isActive = "Deactivate its sub-accounts first.";
      }
      if (Object.keys(errors).length) throw new ValidationError(errors.isActive ?? "Please correct the highlighted fields.", errors);
      const data = { code: input.code, name: input.name, type: input.type, parentId: input.parentId || null, isActive: input.isActive };
      const saved = existing ? await tx.accountingAccount.update({ where: { id: existing.id }, data }) : await tx.accountingAccount.create({ data: { ...data, businessId: actor.businessId } });
      const before = existing ? { code: existing.code, name: existing.name, type: existing.type, parentId: existing.parentId, isActive: existing.isActive } : undefined;
      await recordAudit(tx, actor, { action: existing ? "accounting_account.updated" : "accounting_account.created", entityType: "AccountingAccount", entityId: saved.id, before, after: data });
      return { id: saved.id };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ValidationError("Please correct the highlighted fields.", { code: "Another account has this code" });
    throw error;
  }
}

/** The starting chart and its posting rules. Only when the business has no accounts at all. */
export async function createStandardAccounts(actor: StaffActor) {
  await assertAccounting(actor, "accounting.manage");
  return db.$transaction(async (tx) => {
    await lockLedgerSetup(tx, actor.businessId);
    if ((await tx.accountingAccount.count({ where: { businessId: actor.businessId } })) > 0) throw new ConflictError("Accounts already exist, so the standard ones were not created.");
    const created = await tx.accountingAccount.createManyAndReturn({
      data: STANDARD_ACCOUNTS.map((a) => ({ businessId: actor.businessId, code: a.code, name: a.name, type: a.type })),
      select: { id: true, code: true },
    });
    const idByCode = new Map(created.map((a) => [a.code, a.id]));
    await tx.accountMapping.createMany({ data: STANDARD_ACCOUNTS.flatMap((a) => a.keys.map((key) => ({ businessId: actor.businessId, key, accountId: idByCode.get(a.code)! }))) });
    await recordAudit(tx, actor, { action: "accounting_account.standard_created", entityType: "AccountingAccount", after: { accounts: STANDARD_ACCOUNTS.map((a) => `${a.code} ${a.name}`) } });
    return { count: created.length };
  }, HEAVY_TRANSACTION);
}

// ---------- Posting rules (account mappings) ----------

export async function loadAccountMap(client: Prisma.TransactionClient, businessId: string): Promise<AccountMap> {
  const rows = await client.accountMapping.findMany({ where: { businessId }, select: { key: true, accountId: true, account: { select: { isActive: true } } } });
  return new Map(rows.map((r) => [r.key, { accountId: r.accountId, isActive: r.account.isActive }]));
}

export async function listMappings(actor: StaffActor) {
  await assertAccounting(actor, "accounting.view");
  const [rows, categories, accounts] = await Promise.all([
    db.accountMapping.findMany({ where: { businessId: actor.businessId } }),
    db.expenseCategory.findMany({ where: { businessId: actor.businessId }, orderBy: { name: "asc" }, select: { id: true, name: true, isActive: true } }),
    db.accountingAccount.findMany({ where: { businessId: actor.businessId, isActive: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true, type: true } }),
  ]);
  const current = new Map(rows.map((r) => [r.key, r.accountId]));
  const item = (m: MappingDefinition) => ({ key: m.key, label: m.label, hint: m.hint, accountId: current.get(m.key) ?? "", options: accounts.filter((a) => m.types.includes(a.type)).map((a) => ({ id: a.id, label: `${a.code} ${a.name}` })) });
  return {
    main: (MAPPINGS as readonly MappingDefinition[]).map(item),
    expenses: categories.map((c) => item({ key: expenseCategoryKey(c.id), label: c.isActive ? c.name : `${c.name} (inactive)`, hint: "", types: ["EXPENSE"] })),
    missing: MAPPINGS.filter((m) => !NOT_NEEDED_BY_DOCUMENTS.includes(m.key) && !current.has(m.key)).map((m) => m.label),
  };
}

const mappingsSchema = z.record(z.string().max(80), z.string().max(40));

/** Saves the submitted keys ("" removes a mapping); keys that were not submitted stay as they are. */
export async function saveMappings(actor: StaffActor, raw: unknown) {
  await assertAccounting(actor, "accounting.manage");
  const input = mappingsSchema.parse(raw);
  return db.$transaction(async (tx) => {
    await lockLedgerSetup(tx, actor.businessId);
    const [current, accounts, categories] = await Promise.all([
      tx.accountMapping.findMany({ where: { businessId: actor.businessId } }),
      tx.accountingAccount.findMany({ where: { businessId: actor.businessId }, select: { id: true, type: true, isActive: true } }),
      tx.expenseCategory.findMany({ where: { businessId: actor.businessId }, select: { id: true } }),
    ]);
    const before = new Map(current.map((c) => [c.key, c.accountId]));
    const errors: Record<string, string> = {};
    const changes: [string, string][] = [];
    for (const [key, accountId] of Object.entries(input)) {
      if ((before.get(key) ?? "") === accountId) continue;
      const definition = mappingDefinition(key);
      const categoryId = expenseCategoryIdOf(key);
      if (!definition || (categoryId && !categories.some((c) => c.id === categoryId))) errors[key] = "Unknown posting rule";
      else if (accountId) {
        const account = accounts.find((a) => a.id === accountId);
        if (!account?.isActive) errors[key] = "Choose an active account";
        else if (!definition.types.includes(account.type)) errors[key] = "This account has the wrong type";
      }
      changes.push([key, accountId]);
    }
    if (Object.keys(errors).length) throw new ValidationError("Please correct the highlighted fields.", errors);
    for (const [key, accountId] of changes) {
      const id = { businessId: actor.businessId, key };
      if (accountId) await tx.accountMapping.upsert({ where: { businessId_key: id }, create: { ...id, accountId }, update: { accountId } });
      else await tx.accountMapping.delete({ where: { businessId_key: id } });
    }
    if (changes.length) {
      await recordAudit(tx, actor, {
        action: "account_mapping.updated",
        entityType: "AccountMapping",
        before: Object.fromEntries(changes.map(([key]) => [key, before.get(key) ?? null])),
        after: Object.fromEntries(changes.map(([key, accountId]) => [key, accountId || null])),
      });
    }
    return { changed: changes.length };
  }, HEAVY_TRANSACTION);
}

/** Figures for the accounting home page. */
export async function accountingOverview(actor: StaffActor) {
  await assertAccounting(actor, "accounting.view");
  const businessId = actor.businessId;
  const [accounts, drafts, posted, openPeriods, unmatched, mapping] = await Promise.all([
    db.accountingAccount.count({ where: { businessId } }),
    db.journalEntry.count({ where: { businessId, status: "DRAFT" } }),
    db.journalEntry.count({ where: { businessId, status: "POSTED" } }),
    db.fiscalPeriod.count({ where: { businessId, status: "OPEN" } }),
    db.bankStatementLine.count({ where: { businessId, journalLineId: null } }),
    loadAccountMap(db, businessId),
  ]);
  const keys = ["cash", "bank", "cod_receivable"] as const;
  const balances = await Promise.all(
    keys.map(async (key) => {
      const account = mapping.get(key);
      if (!account) return null;
      const sum = await db.journalLine.aggregate({ where: { accountId: account.accountId, entry: { businessId, status: "POSTED" } }, _sum: { debitMinor: true, creditMinor: true } });
      return (sum._sum.debitMinor ?? 0n) - (sum._sum.creditMinor ?? 0n);
    }),
  );
  const today = businessDateKey(new Date());
  const [latest, opening, yearEnd] = await Promise.all([
    db.fiscalPeriod.findMany({ where: { businessId, startsOn: { lte: parseDateKey(today)! } }, orderBy: { startsOn: "desc" }, take: 4, select: { id: true, name: true, startsOn: true, endsOn: true, status: true } }),
    findOpeningEntry(db, businessId),
    db.journalEntry.findFirst({ where: { businessId, sourceType: YEAR_END_SOURCE, status: "POSTED", reversedBy: { is: null } }, orderBy: { entryDate: "desc" }, select: { entryDate: true } }),
  ]);
  const periods = latest.map((p) => ({ ...p, current: dateColumnKey(p.endsOn) >= today, overdue: p.status === "OPEN" && dateColumnKey(p.endsOn) < today }));
  return { periods, hasOpening: opening !== null, lastClosedYearEnd: yearEnd ? dateColumnKey(yearEnd.entryDate) : null, accounts, drafts, posted, openPeriods, unmatched, cash: balances[0] ?? null, bank: balances[1] ?? null, codReceivable: balances[2] ?? null };
}
