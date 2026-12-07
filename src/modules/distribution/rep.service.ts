import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled, isModuleEnabled } from "@/modules/features/flags";
import { assertBusinessWide } from "@/modules/finance/scope";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { repScope, salesRepScope } from "./rep-scope";
import { percentToBasisPoints } from "./rules";

const MODULE = "sales-reps";

async function enter(actor: StaffActor, permission: "distribution.view" | "distribution.manage") {
  assertCan(actor, permission);
  await assertModuleEnabled(actor.businessId, MODULE);
  if (permission !== "distribution.view") await assertBusinessWide(actor);
}

/** Nobody decides what they earn themselves, whatever their role. */
function assertNotOwnRep(actor: StaffActor, userId: string): void {
  if (userId === actor.userId) throw new DomainError("You cannot set your own commission rate. Ask a colleague.", "SELF_APPROVAL");
}

const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_-]{1,19}$/, "Use 2–20 letters, digits, dashes or underscores");
const rate = z.string().transform((v, ctx) => {
  const bp = percentToBasisPoints(v);
  if (bp === null) {
    ctx.addIssue({ code: "custom", message: "Enter a rate between 0 and 100, e.g. 2.5" });
    return z.NEVER;
  }
  return bp;
});

export async function listSalesReps(actor: StaffActor) {
  await enter(actor, "distribution.view");
  const reps = await db.salesRep.findMany({
    where: { businessId: actor.businessId, AND: [salesRepScope(await repScope(actor))] },
    orderBy: [{ isActive: "desc" }, { code: "asc" }],
    include: { user: { select: { name: true, email: true, staffMember: { select: { status: true, role: { select: { name: true } } } } } }, _count: { select: { dealers: true, distributionRoutes: true, quotes: true } } },
  });
  const totals = await db.commissionEntry.groupBy({ by: ["salesRepId", "status"], where: { businessId: actor.businessId, salesRepId: { in: reps.map((r) => r.id) } }, _sum: { amountMinor: true } });
  const sum = (repId: string, status: string) => totals.find((t) => t.salesRepId === repId && t.status === status)?._sum.amountMinor ?? 0;
  return reps.map((r) => ({ ...r, owedMinor: sum(r.id, "ACCRUED") + sum(r.id, "APPROVED"), paidMinor: sum(r.id, "PAID") }));
}

/** Active reps for a picker on dealer, route and quote forms; empty while the sales-reps module is off. */
export async function listRepOptions(actor: StaffActor) {
  if (!can(actor, "distribution.view")) assertCan(actor, "wholesale.view");
  if (!(await isModuleEnabled(actor.businessId, MODULE))) return [];
  const reps = await db.salesRep.findMany({ where: { businessId: actor.businessId, isActive: true, AND: [salesRepScope(await repScope(actor))] }, orderBy: { code: "asc" }, select: { id: true, code: true, user: { select: { name: true } } } });
  return reps.map((r) => ({ id: r.id, label: `${r.user.name} (${r.code})` }));
}

/** Active staff who are not sales reps yet. */
export async function listRepCandidates(actor: StaffActor) {
  await enter(actor, "distribution.manage");
  const staff = await db.staffMember.findMany({ where: { businessId: actor.businessId, status: "ACTIVE", user: { status: "ACTIVE", salesRep: null } }, orderBy: { user: { name: "asc" } }, select: { userId: true, user: { select: { name: true } }, role: { select: { name: true } } } });
  return staff.map((s) => ({ userId: s.userId, label: `${s.user.name} (${s.role.name})` }));
}

const newRepSchema = z.object({ userId: z.string().min(1, "Choose a staff member"), code, rate });

export async function createSalesRep(actor: StaffActor, raw: unknown) {
  await enter(actor, "distribution.manage");
  const input = newRepSchema.parse(raw);
  assertNotOwnRep(actor, input.userId);
  const staff = await db.staffMember.findFirst({ where: { userId: input.userId, businessId: actor.businessId, status: "ACTIVE" }, select: { userId: true } });
  if (!staff) throw new ValidationError("Choose an active staff member.", { userId: "Choose an active staff member" });
  try {
    await db.$transaction(async (tx) => {
      const rep = await tx.salesRep.create({ data: { businessId: actor.businessId, userId: staff.userId, code: input.code, commissionBasisPoints: input.rate } });
      await recordAudit(tx, actor, { action: "sales_rep.created", entityType: "SalesRep", entityId: rep.id, after: { userId: staff.userId, code: input.code, commissionBasisPoints: input.rate } });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ValidationError("This staff member is already a rep, or the code is used.", { code: "Check the code and the staff member" });
    throw error;
  }
}

const updateSchema = z.object({ rate, isActive: z.boolean() });

/** The rate applies to commissions accrued from now on; earlier entries keep theirs. */
export async function updateSalesRep(actor: StaffActor, id: string, raw: unknown) {
  await enter(actor, "distribution.manage");
  const input = updateSchema.parse(raw);
  const rep = await db.salesRep.findFirst({ where: { id, businessId: actor.businessId } });
  if (!rep) throw new NotFoundError("Sales rep");
  if (input.rate !== rep.commissionBasisPoints) assertNotOwnRep(actor, rep.userId);
  const data = { commissionBasisPoints: input.rate, isActive: input.isActive };
  await db.$transaction(async (tx) => {
    await tx.salesRep.update({ where: { id }, data });
    await recordAudit(tx, actor, { action: "sales_rep.updated", entityType: "SalesRep", entityId: id, before: { commissionBasisPoints: rep.commissionBasisPoints, isActive: rep.isActive }, after: data });
  });
}
