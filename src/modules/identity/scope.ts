import "server-only";
import { cache } from "react";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, isOwner, type Actor, type StaffActor } from "./actor";
import { assertMayManageStaff, isScopeLimited, scopeWithin } from "./grant-rules";
import { OWNER_ROLE_KEY } from "./permissions";

/**
 * Record scope of one staff member (SRS §5), on top of role permissions:
 * - assignedOnly: only orders, leads, tasks and tickets assigned to them;
 * - teamIds: only those assigned to them or to a member of one of their active teams (null = not limited to teams;
 *   limited to teams but in none = only their own);
 * - warehouseIds / locationIds: only these warehouses / retail locations. An empty list means all.
 * Owners and system actors are never limited. Scope is read with the root client: call these helpers
 * before opening a transaction.
 */
export interface StaffScope {
  assignedOnly: boolean;
  teamIds: readonly string[] | null;
  /** Users in those teams. */
  teamUserIds: readonly string[];
  warehouseIds: readonly string[];
  locationIds: readonly string[];
}

const UNRESTRICTED: StaffScope = { assignedOnly: false, teamIds: null, teamUserIds: [], warehouseIds: [], locationIds: [] };

/** The staff member's active teams, whether or not they are limited to them. */
async function activeTeamIds(staffId: string): Promise<string[]> {
  const rows = await orIfTableMissing((client) => client.staffTeamMember.findMany({ where: { staffId, team: { isActive: true } }, select: { teamId: true } }), []);
  return rows.map((r) => r.teamId);
}

const loadScope = cache(async (staffId: string): Promise<StaffScope> => {
  // Until the migrations are applied there are no tables, so nobody is limited.
  const [row, teamOnly] = await Promise.all([
    orIfTableMissing((client) => client.staffScope.findUnique({ where: { staffId }, select: { assignedOnly: true, warehouseIds: true, locationIds: true } }), null),
    orIfTableMissing((client) => client.staffTeamScope.findUnique({ where: { staffId }, select: { staffId: true } }), null),
  ]);
  const base = { ...UNRESTRICTED, ...row };
  if (!teamOnly) return base;
  const teamIds = await activeTeamIds(staffId);
  const members = teamIds.length ? await db.staffTeamMember.findMany({ where: { teamId: { in: teamIds } }, select: { staff: { select: { userId: true } } } }) : [];
  return { ...base, teamIds, teamUserIds: [...new Set(members.map((m) => m.staff.userId))] };
});

export async function getStaffScope(actor: Actor): Promise<StaffScope> {
  if (actor.kind === "system" || isOwner(actor)) return UNRESTRICTED;
  return loadScope(actor.staffId);
}

/** The scope saved for an account, whatever its role. Reads with the root client. */
export async function savedScopeOf(staffId: string): Promise<StaffScope> {
  return loadScope(staffId);
}

/** The users whose assigned records the actor sees (always including the actor), or null when they see all records. */
export async function scopedAssignees(actor: Actor): Promise<string[] | null> {
  if (actor.kind === "system") return null;
  const { assignedOnly, teamIds, teamUserIds } = await getStaffScope(actor);
  if (assignedOnly) return [actor.userId];
  return teamIds === null ? null : [...new Set([actor.userId, ...teamUserIds])];
}

/** Whether the actor sees only part of the records: their own, or their team's. */
export async function isAssignedOnly(actor: Actor): Promise<boolean> {
  return (await scopedAssignees(actor)) !== null;
}

/** Whether the actor has any record limit: records, warehouses or retail locations. */
export async function isLimited(actor: Actor): Promise<boolean> {
  return isScopeLimited(await getStaffScope(actor));
}

/** The warehouses the actor is limited to, or null when they may use all of them. */
export async function scopedWarehouseIds(actor: Actor): Promise<string[] | null> {
  const { warehouseIds } = await getStaffScope(actor);
  return warehouseIds.length > 0 ? [...warehouseIds] : null;
}

/** The retail locations the actor is limited to, or null when they may use all of them. */
export async function scopedLocationIds(actor: Actor): Promise<string[] | null> {
  const { locationIds } = await getStaffScope(actor);
  return locationIds.length > 0 ? [...locationIds] : null;
}

export async function assertWarehouseAllowed(actor: Actor, warehouseId: string): Promise<void> {
  const allowed = await scopedWarehouseIds(actor);
  if (allowed && !allowed.includes(warehouseId)) throw new DomainError("Your account is limited to other warehouses.", "OUT_OF_SCOPE");
}

export async function assertLocationAllowed(actor: Actor, locationId: string): Promise<void> {
  const allowed = await scopedLocationIds(actor);
  if (allowed && !allowed.includes(locationId)) throw new DomainError("Your account is limited to other retail locations.", "OUT_OF_SCOPE");
}

/** Order filter for the actor: `{}` unless they only see assigned orders. Combine it with AND. */
export async function orderScopeWhere(actor: StaffActor): Promise<Prisma.OrderWhereInput> {
  const assignees = await scopedAssignees(actor);
  return assignees ? { orderAssignment: { is: { assigneeId: { in: assignees } } } } : {};
}

/** Same, for records that belong to an order (returns, invoices, shipments). Combine it with AND. */
export async function relatedOrderScope(actor: StaffActor): Promise<{ order?: Prisma.OrderWhereInput }> {
  return (await isAssignedOnly(actor)) ? { order: await orderScopeWhere(actor) } : {};
}

/** Customers a limited actor works with: through an order, lead, follow-up or ticket in their scope. */
export async function customerScopeWhere(actor: StaffActor): Promise<Prisma.CustomerWhereInput> {
  const assignees = await scopedAssignees(actor);
  if (!assignees) return {};
  const assigned = { some: { assigneeId: { in: assignees } } };
  return { OR: [{ orders: { some: await orderScopeWhere(actor) } }, { leads: assigned }, { tasks: assigned }, { tickets: assigned }] };
}

export async function assertCustomerInScope(actor: StaffActor, customerId: string): Promise<void> {
  if (!(await isAssignedOnly(actor))) return;
  const found = await db.customer.findFirst({ where: { AND: [{ id: customerId, businessId: actor.businessId }, await customerScopeWhere(actor)] }, select: { id: true } });
  if (!found) throw new NotFoundError("Customer");
}

/** Lead, task and ticket filter: `{}` unless the actor only sees assigned records. */
export async function assigneeScopeWhere(actor: StaffActor): Promise<{ assigneeId?: { in: string[] } }> {
  const assignees = await scopedAssignees(actor);
  return assignees ? { assigneeId: { in: assignees } } : {};
}

/**
 * Records the actor may link to a new lead, task, ticket or call. A linked record puts its customer in the scope of
 * the assignee, so without this, limited staff could reach any customer by linking it to their own record. Build it
 * before the transaction and apply it to the lookups inside, next to the businessId filter.
 */
export async function linkScope(actor: StaffActor) {
  const [limited, customer, order, assigned] = await Promise.all([isAssignedOnly(actor), customerScopeWhere(actor), orderScopeWhere(actor), assigneeScopeWhere(actor)]);
  return { limited, customer, order, assigned };
}
export type LinkScope = Awaited<ReturnType<typeof linkScope>>;

/** The customer found by phone, or null when the actor may not link that customer. */
export async function linkableCustomerId(tx: Prisma.TransactionClient, actor: StaffActor, scope: LinkScope, found: { id: string } | null): Promise<string | null> {
  if (!found || !scope.limited) return found?.id ?? null;
  const allowed = await tx.customer.findFirst({ where: { AND: [{ id: found.id, businessId: actor.businessId }, scope.customer] }, select: { id: true } });
  return allowed?.id ?? null;
}

/** Out-of-scope orders are reported as missing, like another business's orders. */
export async function assertOrderInScope(actor: StaffActor, orderId: string): Promise<void> {
  const assignees = await scopedAssignees(actor);
  if (!assignees) return;
  const assigned = await db.orderAssignment.findFirst({ where: { orderId, assigneeId: { in: assignees } }, select: { orderId: true } });
  if (!assigned) throw new NotFoundError("Order");
}

/** Warehouse, retail-location, team and current scope data for the staff page. */
export async function listStaffScopes(actor: StaffActor) {
  assertCan(actor, "staff.view");
  const [scopes, teamOnly, teams, warehouses, locations] = await Promise.all([
    orIfTableMissing(
      (client) => client.staffScope.findMany({ where: { staff: { businessId: actor.businessId } }, select: { staffId: true, assignedOnly: true, warehouseIds: true, locationIds: true } }),
      null,
    ),
    orIfTableMissing((client) => client.staffTeamScope.findMany({ where: { staff: { businessId: actor.businessId } }, select: { staffId: true } }), null),
    orIfTableMissing((client) => client.staffTeam.findMany({ where: { businessId: actor.businessId }, orderBy: { name: "asc" }, select: { id: true, name: true, isActive: true, members: { select: { staffId: true } } } }), null),
    db.warehouse.findMany({ where: { businessId: actor.businessId, isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    orIfTableMissing((client) => client.retailLocation.findMany({ where: { businessId: actor.businessId, isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }), []),
  ]);
  return {
    available: scopes !== null,
    byStaffId: new Map((scopes ?? []).map((s) => [s.staffId, s])),
    /** Null until the teams migration is applied. */
    teams,
    teamOnly: new Set((teamOnly ?? []).map((t) => t.staffId)),
    warehouses,
    locations,
  };
}

const scopeSchema = z.object({
  assignedOnly: z.boolean(),
  /** Left out = the saved team limit stays. Only an explicit false removes it. */
  teamOnly: z.boolean().optional(),
  warehouseIds: z.array(z.string().min(1)).max(100),
  locationIds: z.array(z.string().min(1)).max(100),
});

export async function saveStaffScope(actor: StaffActor, staffId: string, raw: unknown) {
  assertCan(actor, "staff.manage");
  const input = scopeSchema.parse(raw);
  if (input.assignedOnly && input.teamOnly) throw new ValidationError("Choose either their own records or their team's.", { teamOnly: "Choose one of the two" });
  const warehouseIds = [...new Set(input.warehouseIds)].sort();
  const locationIds = [...new Set(input.locationIds)].sort();
  const [actorScope, saved, teamIds, teamsReady] = await Promise.all([
    getStaffScope(actor),
    savedScopeOf(staffId),
    activeTeamIds(staffId),
    orIfTableMissing(async (client) => {
      await client.staffTeamScope.findFirst({ select: { staffId: true } });
      return true;
    }, false),
  ]);
  const teamOnly = input.teamOnly ?? saved.teamIds !== null;
  if (teamOnly && !teamsReady) throw new DomainError("Teams are not available until the database migration is applied.", "UNAVAILABLE");
  await db.$transaction(async (tx) => {
    const staff = await tx.staffMember.findFirst({ where: { id: staffId, businessId: actor.businessId }, select: { id: true, role: { select: { key: true, permissions: true } } } });
    if (!staff) throw new NotFoundError("Staff member");
    if (staff.id === actor.staffId && !isOwner(actor)) throw new ForbiddenError("staff.manage");
    if (staff.role.key === OWNER_ROLE_KEY) throw new ValidationError("Owners are never limited.");
    assertMayManageStaff(actor, actorScope, staff, saved);
    if (!scopeWithin({ assignedOnly: input.assignedOnly, teamIds: teamOnly ? teamIds : null, warehouseIds, locationIds }, actorScope)) throw new ForbiddenError("staff.manage");
    // They must belong to this business; inactive ones may stay on a scope.
    const [warehouses, locations] = await Promise.all([
      tx.warehouse.findMany({ where: { id: { in: warehouseIds }, businessId: actor.businessId }, select: { id: true } }),
      tx.retailLocation.findMany({ where: { id: { in: locationIds }, businessId: actor.businessId }, select: { id: true } }),
    ]);
    if (warehouses.length !== warehouseIds.length) throw new ValidationError("Choose valid warehouses.", { warehouseIds: "Choose valid warehouses" });
    if (locations.length !== locationIds.length) throw new ValidationError("Choose valid retail locations.", { locationIds: "Choose valid retail locations" });
    const data = { assignedOnly: input.assignedOnly, warehouseIds, locationIds };
    await tx.staffScope.upsert({ where: { staffId }, create: { staffId, ...data }, update: data });
    if (teamOnly) await tx.staffTeamScope.upsert({ where: { staffId }, create: { staffId }, update: {} });
    else if (teamsReady && input.teamOnly === false) await tx.staffTeamScope.deleteMany({ where: { staffId } });
    await recordAudit(tx, actor, {
      action: "staff.scope_changed",
      entityType: "StaffMember",
      entityId: staffId,
      before: { assignedOnly: saved.assignedOnly, teamOnly: saved.teamIds !== null, warehouseIds: saved.warehouseIds, locationIds: saved.locationIds },
      after: { ...data, teamOnly },
    });
  });
}
