import "server-only";
import { z } from "zod";
import type { AccountStatus, Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { parseMajorToMinor } from "@/lib/money";
import { maskPhone, normalizeBdMobile } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { accountScope, quoteScope, repScope } from "@/modules/distribution/rep-scope";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertBusinessWide } from "@/modules/finance/scope";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { ACCOUNT_STATUS_LABEL, ageEntries, agingEntry, businessDateKey, canMoveAccount } from "./rules";

export const ACCOUNTS_PAGE_SIZE = 50;
const MODULE = "wholesale";

async function enter(actor: StaffActor, permission: "wholesale.view" | "wholesale.manage" | "wholesale.credit") {
  assertCan(actor, permission);
  await assertModuleEnabled(actor.businessId, MODULE);
  // Accounts belong to no assignee: limited staff see their own dealers as a rep and change none.
  if (permission !== "wholesale.view") await assertBusinessWide(actor);
}

/** A non-negative amount as typed ("50,000"), empty = 0. */
const amount = z
  .string()
  .trim()
  .optional()
  .default("")
  .transform((v, ctx) => {
    const minor = v ? parseMajorToMinor(v) : 0;
    if (minor === null || minor < 0) {
      ctx.addIssue({ code: "custom", message: "Enter an amount like 50000 or 50000.50" });
      return z.NEVER;
    }
    return BigInt(minor);
  });

const termsSchema = z.object({
  companyName: z.string().trim().min(2, "Enter the company or shop name").max(160),
  priceListId: z.string().trim().optional().default(""),
  paymentTermsDays: z.coerce.number({ message: "Enter a number of days" }).int("Whole days only").min(0, "0 or more").max(365, "At most 365 days"),
  minOrder: amount,
  note: z.string().trim().max(1000).optional().default(""),
});
export const newAccountSchema = termsSchema.extend({ customerId: z.string().min(1, "Choose a customer"), creditLimit: amount, confirmLogin: z.literal("on").optional() });

/** Wholesale lists only: the storefront's default list is never assigned to an account. */
async function assertPriceList(businessId: string, priceListId: string, currency: string) {
  if (!priceListId) return null;
  const list = await db.priceList.findFirst({ where: { id: priceListId, businessId, isDefault: false }, select: { id: true, currency: true } });
  if (!list) throw new ValidationError("Choose a wholesale price list.", { priceListId: "Choose a wholesale price list" });
  if (list.currency !== currency) throw new ValidationError("The price list uses another currency.", { priceListId: "Other currency" });
  return list.id;
}

/** Existing customers who do not have a wholesale account yet. */
export async function searchEligibleCustomers(actor: StaffActor, q: string) {
  await enter(actor, "wholesale.manage");
  const term = q.trim();
  if (!term) return [];
  const pii = can(actor, "customers.pii");
  const phone = normalizeBdMobile(term);
  const digits = term.replace(/\D/g, "").replace(/^0/, "");
  const or: Prisma.CustomerWhereInput[] = [{ name: { contains: term, mode: "insensitive" } }];
  if (phone.ok) or.push({ phoneE164: phone.e164 });
  else if (pii && digits.length >= 4) or.push({ phoneE164: { contains: digits } });
  const rows = await db.customer.findMany({ where: { businessId: actor.businessId, wholesaleAccount: null, OR: or }, orderBy: { name: "asc" }, take: 25, select: { id: true, name: true, phoneE164: true, userId: true, _count: { select: { orders: true } } } });
  return rows.map((c) => ({ id: c.id, name: c.name, phone: pii ? c.phoneE164 : maskPhone(c.phoneE164), hasLogin: c.userId !== null, orders: c._count.orders }));
}

/** One customer for the new-account form. */
export async function getEligibleCustomer(actor: StaffActor, id: string) {
  await enter(actor, "wholesale.manage");
  const c = await db.customer.findFirst({ where: { id, businessId: actor.businessId, wholesaleAccount: null }, select: { id: true, name: true, phoneE164: true, userId: true } });
  return c ? { id: c.id, name: c.name, phone: can(actor, "customers.pii") ? c.phoneE164 : maskPhone(c.phoneE164), hasLogin: c.userId !== null } : null;
}

/** Opens an account (PENDING) for an existing customer, who becomes a wholesale customer. */
export async function createAccount(actor: StaffActor, raw: unknown) {
  await enter(actor, "wholesale.manage");
  const input = newAccountSchema.parse(raw);
  if (input.creditLimit > BigInt(0)) assertCan(actor, "wholesale.credit");
  const customer = await db.customer.findFirst({ where: { id: input.customerId, businessId: actor.businessId }, select: { id: true, name: true, type: true, userId: true, wholesaleAccount: { select: { id: true } } } });
  if (!customer) throw new ValidationError("Choose a customer.", { customerId: "Choose a customer" });
  if (customer.wholesaleAccount) throw new ConflictError("This customer already has a wholesale account.");
  // The portal opens to that login, and its phone number was never verified (D-033).
  if (customer.userId && !input.confirmLogin) throw new ValidationError("This customer has a login that will see the account. Confirm with the customer that the login is theirs, then tick the box.", { confirmLogin: "Confirm the login" });
  const business = await db.business.findUniqueOrThrow({ where: { id: actor.businessId }, select: { currency: true } });
  const priceListId = await assertPriceList(actor.businessId, input.priceListId, business.currency);
  const data = { companyName: input.companyName, priceListId, paymentTermsDays: input.paymentTermsDays, minOrderMinor: input.minOrder, creditLimitMinor: input.creditLimit, note: input.note || null };
  return db.$transaction(async (tx) => {
    const account = await tx.wholesaleAccount.create({ data: { ...data, businessId: actor.businessId, customerId: customer.id, currency: business.currency } });
    if (customer.type !== "WHOLESALE") {
      await tx.customer.update({ where: { id: customer.id }, data: { type: "WHOLESALE" } });
      await recordAudit(tx, actor, { action: "customer.type_changed", entityType: "Customer", entityId: customer.id, before: { type: customer.type }, after: { type: "WHOLESALE" }, reason: "Wholesale account opened" });
    }
    await recordAudit(tx, actor, { action: "wholesale_account.created", entityType: "WholesaleAccount", entityId: account.id, after: { ...data, customerId: customer.id, loginConfirmed: customer.userId !== null } });
    return { id: account.id };
  }, HEAVY_TRANSACTION);
}

/** Name, price list, terms and minimum order. The credit limit has its own permission (credit.service). */
export async function updateAccount(actor: StaffActor, id: string, raw: unknown) {
  await enter(actor, "wholesale.manage");
  const input = termsSchema.parse(raw);
  const before = await db.wholesaleAccount.findFirst({ where: { id, businessId: actor.businessId } });
  if (!before) throw new NotFoundError("Wholesale account");
  const priceListId = await assertPriceList(actor.businessId, input.priceListId, before.currency);
  const data = { companyName: input.companyName, priceListId, paymentTermsDays: input.paymentTermsDays, minOrderMinor: input.minOrder, note: input.note || null };
  await db.$transaction(async (tx) => {
    await tx.wholesaleAccount.update({ where: { id }, data });
    await recordAudit(tx, actor, {
      action: "wholesale_account.updated",
      entityType: "WholesaleAccount",
      entityId: id,
      before: { companyName: before.companyName, priceListId: before.priceListId, paymentTermsDays: before.paymentTermsDays, minOrderMinor: before.minOrderMinor, note: before.note },
      after: data,
    });
  });
}

const statusSchema = z.object({ to: z.enum(["PENDING", "ACTIVE", "SUSPENDED"]), reason: z.string().trim().max(300).optional().default("") });

/** PENDING → ACTIVE → SUSPENDED (and back to ACTIVE). Suspending stops new orders, not payments. */
export async function setAccountStatus(actor: StaffActor, id: string, raw: unknown) {
  await enter(actor, "wholesale.manage");
  const { to, reason } = statusSchema.parse(raw);
  if (to === "SUSPENDED" && !reason) throw new ValidationError("Give a reason for suspending the account.", { reason: "Enter a reason" });
  await db.$transaction(async (tx) => {
    const account = await tx.wholesaleAccount.findFirst({ where: { id, businessId: actor.businessId }, select: { status: true } });
    if (!account) throw new NotFoundError("Wholesale account");
    if (!canMoveAccount(account.status, to)) throw new DomainError(`An account that is "${ACCOUNT_STATUS_LABEL[account.status]}" cannot become "${ACCOUNT_STATUS_LABEL[to]}".`, "INVALID_TRANSITION");
    const updated = await tx.wholesaleAccount.updateMany({ where: { id, status: account.status }, data: { status: to } });
    if (updated.count !== 1) throw new ConflictError("This account was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "wholesale_account.status_changed", entityType: "WholesaleAccount", entityId: id, before: { status: account.status }, after: { status: to }, reason: reason || null });
  });
}

const STATUSES: readonly AccountStatus[] = ["PENDING", "ACTIVE", "SUSPENDED"];

export async function listAccounts(actor: StaffActor, filters: { q?: string; status?: string; page?: number }) {
  await enter(actor, "wholesale.view");
  const scope = await repScope(actor);
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const q = filters.q?.trim();
  const status = STATUSES.find((s) => s === filters.status);
  const where: Prisma.WholesaleAccountWhereInput = {
    businessId: actor.businessId,
    AND: [accountScope(scope)],
    ...(status ? { status } : {}),
    ...(q ? { OR: [{ companyName: { contains: q, mode: "insensitive" } }, { customer: { name: { contains: q, mode: "insensitive" } } }, { dealer: { code: { contains: q, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.wholesaleAccount.findMany({
      where,
      orderBy: { companyName: "asc" },
      skip: (page - 1) * ACCOUNTS_PAGE_SIZE,
      take: ACCOUNTS_PAGE_SIZE,
      include: { customer: { select: { name: true } }, priceList: { select: { name: true } }, dealer: { select: { code: true } } },
    }),
    db.wholesaleAccount.count({ where }),
  ]);
  return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / ACCOUNTS_PAGE_SIZE)) };
}

export async function getAccount(actor: StaffActor, id: string) {
  await enter(actor, "wholesale.view");
  const scope = await repScope(actor);
  const account = await db.wholesaleAccount.findFirst({
    where: { id, businessId: actor.businessId, AND: [accountScope(scope)] },
    include: {
      customer: { select: { id: true, name: true, phoneE164: true, userId: true } },
      priceList: { select: { id: true, name: true } },
      dealer: { select: { id: true, code: true, status: true, salesRep: { select: { user: { select: { name: true } } } } } },
      quotes: { where: quoteScope(scope), orderBy: { createdAt: "desc" }, take: 10, select: { id: true, number: true, status: true, totalMinor: true, currency: true, createdAt: true } },
    },
  });
  if (!account) throw new NotFoundError("Wholesale account");
  return { ...account, phoneDisplay: can(actor, "customers.pii") ? account.customer.phoneE164 : maskPhone(account.customer.phoneE164) };
}

/** Wholesale price lists for the account form. */
export async function listPriceListOptions(actor: StaffActor) {
  await enter(actor, "wholesale.view");
  return db.priceList.findMany({ where: { businessId: actor.businessId, isDefault: false }, orderBy: { name: "asc" }, select: { id: true, name: true, code: true } });
}

/** Overview figures, limited to what the actor may see. */
export async function getWholesaleOverview(actor: StaffActor) {
  await enter(actor, "wholesale.view");
  const scope = await repScope(actor);
  const accountWhere: Prisma.WholesaleAccountWhereInput = { businessId: actor.businessId, AND: [accountScope(scope)] };
  const quoteWhere: Prisma.QuoteWhereInput = { businessId: actor.businessId, AND: [quoteScope(scope)] };
  const [accounts, quotes, owed, owing, openQuotes] = await Promise.all([
    db.wholesaleAccount.groupBy({ by: ["status"], where: accountWhere, _count: { _all: true } }),
    db.quote.groupBy({ by: ["status"], where: quoteWhere, _count: { _all: true } }),
    db.wholesaleAccount.aggregate({ where: { AND: [accountWhere, { balanceMinor: { gt: 0 } }] }, _sum: { balanceMinor: true } }),
    db.wholesaleAccount.findMany({ where: { AND: [accountWhere, { balanceMinor: { gt: 0 } }] }, select: { id: true, companyName: true, balanceMinor: true, creditLimitMinor: true, creditLedgerEntries: { select: { amountMinor: true, orderId: true, dueOn: true, createdAt: true, idempotencyKey: true } } } }),
    db.quote.findMany({ where: { AND: [quoteWhere, { status: { in: ["REQUESTED", "SENT", "ACCEPTED"] } }] }, orderBy: { createdAt: "asc" }, take: 10, select: { id: true, number: true, status: true, totalMinor: true, currency: true, createdAt: true, account: { select: { companyName: true } } } }),
  ]);
  const today = businessDateKey();
  const overdue = owing
    .map((a) => ({
      id: a.id,
      companyName: a.companyName,
      balanceMinor: a.balanceMinor,
      overdueMinor: ageEntries(a.creditLedgerEntries.map(agingEntry), today).overdueMinor,
    }))
    .filter((a) => a.overdueMinor > BigInt(0))
    .sort((a, b) => (a.overdueMinor < b.overdueMinor ? 1 : -1));
  return {
    accountCounts: Object.fromEntries(accounts.map((a) => [a.status, a._count._all])) as Partial<Record<AccountStatus, number>>,
    quoteCounts: Object.fromEntries(quotes.map((q) => [q.status, q._count._all])) as Partial<Record<string, number>>,
    receivableMinor: owed._sum.balanceMinor ?? BigInt(0),
    overdueMinor: overdue.reduce((n, a) => n + a.overdueMinor, BigInt(0)),
    overdueAccounts: overdue.slice(0, 10),
    openQuotes,
  };
}
