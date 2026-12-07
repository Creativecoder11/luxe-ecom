import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { maskPhone } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertBusinessWide } from "@/modules/finance/scope";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { ACCOUNT_STATUS_LABEL, canMoveAccount } from "@/modules/wholesale/rules";
import { dealerScope, quoteScope, repScope, routeScope } from "./rep-scope";

const MODULE = "dealers";
export const DEALERS_PAGE_SIZE = 50;

async function enter(actor: StaffActor, permission: "distribution.view" | "distribution.manage") {
  assertCan(actor, permission);
  await assertModuleEnabled(actor.businessId, MODULE);
  if (permission !== "distribution.view") await assertBusinessWide(actor);
}

const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{1,19}$/, "Use 2–20 letters, digits, dashes or underscores");

/** An active rep, the one already set, or null. */
async function resolveRep(businessId: string, salesRepId: string, current: string | null): Promise<string | null> {
  if (!salesRepId) return null;
  if (salesRepId === current) return current;
  const rep = await db.salesRep.findFirst({ where: { id: salesRepId, businessId, isActive: true }, select: { id: true } });
  if (!rep) throw new ValidationError("Choose an active sales rep.", { salesRepId: "Choose an active sales rep" });
  return rep.id;
}

function duplicateCode(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ValidationError("This code is already used, or the account is already a dealer.", { code: "Already used" });
  throw error;
}

// ── Dealers ────────────────────────────────────────────────────────────────

export async function listDealers(actor: StaffActor, filters: { q?: string; page?: number } = {}) {
  await enter(actor, "distribution.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const q = filters.q?.trim();
  const where: Prisma.DealerWhereInput = {
    businessId: actor.businessId,
    AND: [dealerScope(await repScope(actor))],
    ...(q ? { OR: [{ code: { contains: q, mode: "insensitive" } }, { account: { companyName: { contains: q, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.dealer.findMany({
      where,
      orderBy: { code: "asc" },
      skip: (page - 1) * DEALERS_PAGE_SIZE,
      take: DEALERS_PAGE_SIZE,
      include: { account: { select: { companyName: true, status: true } }, salesRep: { select: { user: { select: { name: true } } } }, routeDealers: { select: { route: { select: { code: true } } } } },
    }),
    db.dealer.count({ where }),
  ]);
  return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / DEALERS_PAGE_SIZE)) };
}

/** Wholesale accounts that are not dealers yet. */
export async function listDealerCandidates(actor: StaffActor) {
  await enter(actor, "distribution.manage");
  return db.wholesaleAccount.findMany({ where: { businessId: actor.businessId, dealer: null }, orderBy: { companyName: "asc" }, take: 1000, select: { id: true, companyName: true } });
}

export async function getDealer(actor: StaffActor, id: string) {
  await enter(actor, "distribution.view");
  const scope = await repScope(actor);
  const dealer = await db.dealer.findFirst({
    where: { id, businessId: actor.businessId, AND: [dealerScope(scope)] },
    include: {
      account: { select: { id: true, companyName: true, status: true, currency: true, balanceMinor: true, creditLimitMinor: true, customer: { select: { id: true, name: true, phoneE164: true } }, quotes: { where: quoteScope(scope), orderBy: { createdAt: "desc" }, take: 10, select: { id: true, number: true, status: true, totalMinor: true, currency: true, createdAt: true } } } },
      salesRep: { select: { id: true, code: true, user: { select: { name: true } } } },
      routeDealers: { orderBy: { route: { code: "asc" } }, select: { sortOrder: true, route: { select: { id: true, code: true, name: true, weekdays: true, isActive: true } } } },
    },
  });
  if (!dealer) throw new NotFoundError("Dealer");
  const { customer, ...account } = dealer.account;
  // Numbers and totals only: the order pages keep their own permission and record scope.
  const orders = await db.order.findMany({ where: { businessId: actor.businessId, customerId: dealer.account.customer.id, quote: { is: { accountId: account.id } } }, orderBy: { placedAt: "desc" }, take: 10, select: { id: true, number: true, status: true, paymentStatus: true, totalMinor: true, currency: true, placedAt: true } });
  return { ...dealer, account, orders, contact: { name: customer.name, phone: can(actor, "customers.pii") ? customer.phoneE164 : maskPhone(customer.phoneE164) } };
}

const newDealerSchema = z.object({ accountId: z.string().min(1, "Choose a wholesale account"), code, salesRepId: z.string().trim().optional().default("") });

export async function createDealer(actor: StaffActor, raw: unknown) {
  await enter(actor, "distribution.manage");
  const input = newDealerSchema.parse(raw);
  const account = await db.wholesaleAccount.findFirst({ where: { id: input.accountId, businessId: actor.businessId }, select: { id: true, companyName: true, dealer: { select: { id: true } } } });
  if (!account) throw new ValidationError("Choose a wholesale account.", { accountId: "Choose a wholesale account" });
  if (account.dealer) throw new ConflictError("This account is already a dealer.");
  const salesRepId = await resolveRep(actor.businessId, input.salesRepId, null);
  return db
    .$transaction(async (tx) => {
      const dealer = await tx.dealer.create({ data: { businessId: actor.businessId, accountId: account.id, code: input.code, salesRepId } });
      await recordAudit(tx, actor, { action: "dealer.created", entityType: "Dealer", entityId: dealer.id, after: { code: input.code, account: account.companyName, salesRepId } });
      return { id: dealer.id };
    })
    .catch(duplicateCode);
}

/** Changing the rep also changes who sees the dealer and who new quotes credit. */
export async function assignDealerRep(actor: StaffActor, id: string, raw: unknown) {
  await enter(actor, "distribution.manage");
  const input = z.object({ salesRepId: z.string().trim().optional().default("") }).parse(raw);
  const dealer = await db.dealer.findFirst({ where: { id, businessId: actor.businessId }, select: { salesRepId: true } });
  if (!dealer) throw new NotFoundError("Dealer");
  const salesRepId = await resolveRep(actor.businessId, input.salesRepId, dealer.salesRepId);
  await db.$transaction(async (tx) => {
    await tx.dealer.update({ where: { id }, data: { salesRepId } });
    await recordAudit(tx, actor, { action: "dealer.rep_changed", entityType: "Dealer", entityId: id, before: { salesRepId: dealer.salesRepId }, after: { salesRepId } });
  });
}

const statusSchema = z.object({ to: z.enum(["PENDING", "ACTIVE", "SUSPENDED"]), reason: z.string().trim().max(300).optional().default("") });

export async function setDealerStatus(actor: StaffActor, id: string, raw: unknown) {
  await enter(actor, "distribution.manage");
  const { to, reason } = statusSchema.parse(raw);
  if (to === "SUSPENDED" && !reason) throw new ValidationError("Give a reason for suspending the dealer.", { reason: "Enter a reason" });
  await db.$transaction(async (tx) => {
    const dealer = await tx.dealer.findFirst({ where: { id, businessId: actor.businessId }, select: { status: true, account: { select: { status: true } } } });
    if (!dealer) throw new NotFoundError("Dealer");
    if (!canMoveAccount(dealer.status, to)) throw new DomainError(`A dealer that is "${ACCOUNT_STATUS_LABEL[dealer.status]}" cannot become "${ACCOUNT_STATUS_LABEL[to]}".`, "INVALID_TRANSITION");
    if (to === "ACTIVE" && dealer.account.status !== "ACTIVE") throw new DomainError("Activate the wholesale account first.", "ACCOUNT_NOT_ACTIVE");
    const updated = await tx.dealer.updateMany({ where: { id, status: dealer.status }, data: { status: to } });
    if (updated.count !== 1) throw new ConflictError("This dealer was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "dealer.status_changed", entityType: "Dealer", entityId: id, before: { status: dealer.status }, after: { status: to }, reason: reason || null });
  });
}

// ── Routes ─────────────────────────────────────────────────────────────────

const routeSchema = z.object({
  code,
  name: z.string().trim().min(2, "Enter a name").max(80),
  salesRepId: z.string().trim().optional().default(""),
  weekdays: z.array(z.coerce.number().int().min(1).max(7)).max(7).default([]).transform((days) => [...new Set(days)].sort((a, b) => a - b)),
  isActive: z.boolean().default(true),
  /** Dealers in visiting order. */
  dealerIds: z.array(z.string().min(1)).max(300, "At most 300 dealers").default([]),
});

export async function listRoutes(actor: StaffActor) {
  await enter(actor, "distribution.view");
  const scope = await repScope(actor);
  return db.distributionRoute.findMany({
    where: { businessId: actor.businessId, AND: [routeScope(scope)] },
    orderBy: [{ isActive: "desc" }, { code: "asc" }],
    include: {
      salesRep: { select: { id: true, user: { select: { name: true } } } },
      // A rep's route may hold another rep's dealer: only their own are listed.
      routeDealers: { where: { dealer: dealerScope(scope) }, orderBy: [{ sortOrder: "asc" }, { dealerId: "asc" }], select: { dealerId: true, dealer: { select: { code: true, status: true, account: { select: { companyName: true } } } } } },
    },
  });
}

/** Dealers for the route form. */
export async function listDealerOptions(actor: StaffActor) {
  await enter(actor, "distribution.manage");
  const rows = await db.dealer.findMany({ where: { businessId: actor.businessId, status: { not: "SUSPENDED" } }, orderBy: { code: "asc" }, take: 1000, select: { id: true, code: true, account: { select: { companyName: true } } } });
  return rows.map((d) => ({ id: d.id, label: `${d.code} · ${d.account.companyName}` }));
}

export async function saveRoute(actor: StaffActor, id: string | null, raw: unknown) {
  await enter(actor, "distribution.manage");
  const input = routeSchema.parse(raw);
  const existing = id ? await db.distributionRoute.findFirst({ where: { id, businessId: actor.businessId }, include: { routeDealers: { orderBy: { sortOrder: "asc" }, select: { dealerId: true } } } }) : null;
  if (id && !existing) throw new NotFoundError("Route");
  const dealerIds = [...new Set(input.dealerIds)];
  const known = await db.dealer.count({ where: { id: { in: dealerIds }, businessId: actor.businessId } });
  if (known !== dealerIds.length) throw new ValidationError("One of the dealers no longer exists. Reload the page.", { dealerIds: "Unknown dealer" });
  const salesRepId = await resolveRep(actor.businessId, input.salesRepId, existing?.salesRepId ?? null);
  const data = { code: input.code, name: input.name, salesRepId, weekdays: input.weekdays, isActive: input.isActive };
  await db
    .$transaction(async (tx) => {
      const route = existing ? await tx.distributionRoute.update({ where: { id: existing.id }, data }) : await tx.distributionRoute.create({ data: { ...data, businessId: actor.businessId } });
      await tx.routeDealer.deleteMany({ where: { routeId: route.id } });
      if (dealerIds.length) await tx.routeDealer.createMany({ data: dealerIds.map((dealerId, sortOrder) => ({ routeId: route.id, dealerId, sortOrder })) });
      await recordAudit(tx, actor, {
        action: existing ? "route.updated" : "route.created",
        entityType: "DistributionRoute",
        entityId: route.id,
        before: existing ? { code: existing.code, name: existing.name, salesRepId: existing.salesRepId, weekdays: existing.weekdays, isActive: existing.isActive, dealers: existing.routeDealers.map((d) => d.dealerId) } : undefined,
        after: { ...data, dealers: dealerIds },
      });
    })
    .catch(duplicateCode);
}
