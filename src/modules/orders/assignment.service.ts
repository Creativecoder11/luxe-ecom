import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { OWNER_ROLE_KEY } from "@/modules/identity/permissions";
import { assertOrderInScope } from "@/modules/identity/scope";

/** Active staff whose role can open orders. */
const assignableWhere = (businessId: string): Prisma.StaffMemberWhereInput => ({
  businessId,
  status: "ACTIVE",
  user: { status: "ACTIVE" },
  role: { OR: [{ key: OWNER_ROLE_KEY }, { permissions: { has: "orders.view" } }] },
});

export async function listAssignees(actor: StaffActor) {
  assertCan(actor, "orders.assign");
  const staff = await db.staffMember.findMany({ where: assignableWhere(actor.businessId), select: { userId: true, user: { select: { name: true } }, role: { select: { name: true } } }, orderBy: { user: { name: "asc" } } });
  return staff.map((s) => ({ id: s.userId, name: s.user.name, role: s.role.name }));
}

export interface OrderAssignmentView {
  assigneeId: string;
  assigneeName: string;
  assignedAt: Date;
}

/** The order's assignment. `available` is false until the Gate 7–10 migration is applied. */
export async function getOrderAssignment(actor: StaffActor, orderId: string): Promise<{ available: boolean; assignment: OrderAssignmentView | null }> {
  assertCan(actor, "orders.view");
  await assertOrderInScope(actor, orderId);
  const rows = await orIfTableMissing((client) => client.orderAssignment.findMany({ where: { orderId, order: { businessId: actor.businessId } }, select: { assigneeId: true, assignedAt: true } }), null);
  if (!rows) return { available: false, assignment: null };
  const row = rows[0];
  if (!row) return { available: true, assignment: null };
  const user = await db.user.findUnique({ where: { id: row.assigneeId }, select: { name: true } });
  return { available: true, assignment: { ...row, assigneeName: user?.name ?? "Former staff" } };
}

const assignSchema = z.object({ assigneeId: z.string().trim().max(60).optional().default("") });

/** Assigns an order to a staff member; an empty assignee unassigns it. */
export async function assignOrder(actor: StaffActor, orderId: string, raw: unknown) {
  assertCan(actor, "orders.assign");
  const { assigneeId } = assignSchema.parse(raw);
  await assertOrderInScope(actor, orderId);
  return db.$transaction(async (tx) => {
    const order = await tx.order.findFirst({ where: { id: orderId, businessId: actor.businessId }, select: { id: true, number: true } });
    if (!order) throw new NotFoundError("Order");
    if (assigneeId && !(await tx.staffMember.findFirst({ where: { ...assignableWhere(actor.businessId), userId: assigneeId }, select: { id: true } }))) {
      throw new ValidationError("Choose an active staff member who can view orders.", { assigneeId: "Choose an active staff member" });
    }
    const before = await tx.orderAssignment.findUnique({ where: { orderId }, select: { assigneeId: true } });
    if ((before?.assigneeId ?? "") === assigneeId) return { changed: false };
    if (assigneeId) {
      const data = { assigneeId, assignedById: actor.userId, assignedAt: new Date() };
      await tx.orderAssignment.upsert({ where: { orderId }, create: { orderId, ...data }, update: data });
    } else {
      await tx.orderAssignment.deleteMany({ where: { orderId } });
    }
    await recordAudit(tx, actor, {
      action: assigneeId ? "order.assigned" : "order.unassigned",
      entityType: "Order",
      entityId: orderId,
      before: { assigneeId: before?.assigneeId ?? null },
      after: { assigneeId: assigneeId || null, number: order.number },
    });
    return { changed: true };
  });
}

/**
 * An order created by staff who only see assigned orders is assigned to them, or they could not open
 * it. Runs inside the creating transaction and only for scoped staff (so only after the migration).
 */
export async function assignCreatedOrderTx(tx: Prisma.TransactionClient, actor: StaffActor, orderId: string) {
  await tx.orderAssignment.create({ data: { orderId, assigneeId: actor.userId, assignedById: actor.userId } });
  await recordAudit(tx, actor, { action: "order.assigned", entityType: "Order", entityId: orderId, after: { assigneeId: actor.userId }, reason: "Created by staff limited to assigned orders" });
}

/** Order-list filters backed by side tables ("assigned to me", risk). Matches nothing before the migration. */
export async function orderSideFilter(actor: StaffActor, filters: { assigned?: string; risk?: string }): Promise<Prisma.OrderWhereInput> {
  const assigned = filters.assigned === "me" || (filters.assigned === "none" && can(actor, "orders.assign")) ? filters.assigned : undefined;
  const risk = filters.risk === "OPEN" || filters.risk === "CONFIRMED" ? filters.risk : undefined;
  if (!assigned && !risk) return {};
  const exists = await orIfTableMissing<boolean>(async (client) => {
    await client.orderAssignment.findFirst({ select: { orderId: true } });
    return true;
  }, false);
  if (!exists) return { id: { in: [] } };
  return {
    ...(assigned === "me" ? { orderAssignment: { is: { assigneeId: actor.userId } } } : assigned === "none" ? { orderAssignment: { is: null } } : {}),
    ...(risk ? { orderRiskFlags: { some: { status: risk } } } : {}),
  };
}

/** Assignee names and open or confirmed risk flags for the rows of the order list. */
export async function sideDataForOrders(orderIds: string[]) {
  const [assignments, flags] = await Promise.all([
    orIfTableMissing((client) => client.orderAssignment.findMany({ where: { orderId: { in: orderIds } }, select: { orderId: true, assigneeId: true } }), []),
    orIfTableMissing((client) => client.orderRiskFlag.findMany({ where: { orderId: { in: orderIds }, status: { in: ["OPEN", "CONFIRMED"] } }, select: { orderId: true, status: true } }), []),
  ]);
  const users = assignments.length ? await db.user.findMany({ where: { id: { in: [...new Set(assignments.map((a) => a.assigneeId))] } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return {
    assigneeName: new Map(assignments.map((a) => [a.orderId, names.get(a.assigneeId) ?? "Former staff"])),
    risk: new Map(orderIds.map((id) => [id, flags.some((f) => f.orderId === id && f.status === "CONFIRMED") ? ("CONFIRMED" as const) : flags.some((f) => f.orderId === id) ? ("OPEN" as const) : null])),
  };
}
