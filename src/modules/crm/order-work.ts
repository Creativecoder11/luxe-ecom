import "server-only";
import { db } from "@/lib/db/client";
import { can, assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope, assigneeScopeWhere } from "@/modules/identity/scope";

const LIMIT = 20;

/** Tickets and follow-ups about one order, each list only for staff who may open them and within their scope. */
export async function getOrderWork(actor: StaffActor, orderId: string) {
  assertCan(actor, "orders.view");
  await assertOrderInScope(actor, orderId);
  const scope = await assigneeScopeWhere(actor);
  const where = { orderId, businessId: actor.businessId, ...scope };
  const [tickets, tasks] = await Promise.all([
    can(actor, "support.view") ? db.supportTicket.findMany({ where, orderBy: { createdAt: "desc" }, take: LIMIT, select: { id: true, number: true, subject: true, status: true } }) : null,
    can(actor, "customers.view") ? db.followUpTask.findMany({ where, orderBy: { dueAt: "asc" }, take: LIMIT, select: { id: true, title: true, status: true, dueAt: true, assignee: { select: { name: true } } } }) : null,
  ]);
  return { tickets, tasks };
}
