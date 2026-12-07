import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { DomainError } from "@/lib/errors";
import { isModuleEnabled } from "@/modules/features/flags";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { isAssignedOnly } from "@/modules/identity/scope";

/**
 * What a staff member sees of wholesale and distribution. Managers see everything; a sales rep sees
 * only their own dealers, quotes and commissions. Staff without a rep record see everything only
 * when their job needs it (credit or commission approval), otherwise nothing (deny by default).
 */
export interface RepScope {
  all: boolean;
  repId: string | null;
}

export async function repScope(actor: StaffActor): Promise<RepScope> {
  const rep = await db.salesRep.findFirst({ where: { userId: actor.userId, businessId: actor.businessId }, select: { id: true } });
  const repId = rep?.id ?? null;
  // Staff limited to assigned records get what they have as a rep, whatever their role manages.
  if (await isAssignedOnly(actor)) return { all: false, repId };
  if (can(actor, "wholesale.manage") || can(actor, "distribution.manage")) return { all: true, repId };
  if (repId) return { all: false, repId };
  return { all: can(actor, "wholesale.credit") || can(actor, "commissions.approve"), repId: null };
}

/** Matches no row: for a limited actor without a rep record. */
const nothing = () => ({ id: { in: [] as string[] } });

export function accountScope(s: RepScope): Prisma.WholesaleAccountWhereInput {
  if (s.all) return {};
  return s.repId ? { dealer: { salesRepId: s.repId } } : nothing();
}

/** Quotes that credit the rep, and every quote of the rep's own dealers (a dealer may have changed rep). */
export function quoteScope(s: RepScope): Prisma.QuoteWhereInput {
  if (s.all) return {};
  return s.repId ? { OR: [{ salesRepId: s.repId }, { account: { dealer: { salesRepId: s.repId } } }] } : nothing();
}

/** The actor's own active rep record, or null. */
export async function activeRep(actor: StaffActor) {
  return db.salesRep.findFirst({ where: { userId: actor.userId, businessId: actor.businessId, isActive: true }, select: { id: true, code: true } });
}

/** Whose accounts the actor may write quotes for: every account (wholesale.manage) or their own dealers'. */
export type QuoteWriter = { all: true; repId: null } | { all: false; repId: string };

/** Null when the actor may not write quotes at all. Reps need wholesale.create and an active rep record. */
export async function quoteWriter(actor: StaffActor): Promise<QuoteWriter | null> {
  const limited = await isAssignedOnly(actor);
  if (can(actor, "wholesale.manage") && !limited) return { all: true, repId: null };
  if (!(can(actor, "wholesale.create") || can(actor, "wholesale.manage")) || !(await isModuleEnabled(actor.businessId, "sales-reps"))) return null;
  const rep = await activeRep(actor);
  return rep ? { all: false, repId: rep.id } : null;
}

export async function assertQuoteWriter(actor: StaffActor): Promise<QuoteWriter> {
  if (!can(actor, "wholesale.manage")) assertCan(actor, "wholesale.create");
  const writer = await quoteWriter(actor);
  if (!writer) throw new DomainError("You are not set up as an active sales rep, so you cannot change quotes.", "NOT_A_REP");
  return writer;
}

/** Accounts the writer may quote. Also used inside the guarded update, so a reassigned dealer is refused. */
export function writableAccount(w: QuoteWriter): Prisma.WholesaleAccountWhereInput {
  return w.all ? {} : { dealer: { salesRepId: w.repId } };
}

export function dealerScope(s: RepScope): Prisma.DealerWhereInput {
  if (s.all) return {};
  return s.repId ? { salesRepId: s.repId } : nothing();
}

export function routeScope(s: RepScope): Prisma.DistributionRouteWhereInput {
  if (s.all) return {};
  return s.repId ? { salesRepId: s.repId } : nothing();
}

export function salesRepScope(s: RepScope): Prisma.SalesRepWhereInput {
  if (s.all) return {};
  return s.repId ? { id: s.repId } : nothing();
}

export function commissionScope(s: RepScope): Prisma.CommissionEntryWhereInput {
  if (s.all) return {};
  return s.repId ? { salesRepId: s.repId } : nothing();
}
