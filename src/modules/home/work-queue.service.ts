import "server-only";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { countWaiting } from "@/modules/approvals/approvals.service";
import { countMyDueTasks } from "@/modules/crm/work.service";
import { quoteScope, repScope } from "@/modules/distribution/rep-scope";
import { enabledModuleKeys } from "@/modules/features/flags";
import { can, type StaffActor } from "@/modules/identity/actor";
import { assigneeScopeWhere, orderScopeWhere, relatedOrderScope, scopedWarehouseIds } from "@/modules/identity/scope";
import { getStockAlerts } from "@/modules/reports/dashboard";

export interface WorkItem {
  key: string;
  label: string;
  value: number;
  href: string;
  tone: "warning" | "danger";
}

type Source = Omit<WorkItem, "value"> & { show: boolean; count: () => Promise<number> };

/**
 * What waits for this staff member, from the records their role, scope and the switched-on modules let
 * them see. Every count uses the same filters as the page it links to.
 */
export async function getWorkQueue(actor: StaffActor): Promise<WorkItem[]> {
  const [enabled, orderScope, related, assignee, warehouseIds] = await Promise.all([
    enabledModuleKeys(actor.businessId),
    orderScopeWhere(actor),
    relatedOrderScope(actor),
    assigneeScopeWhere(actor),
    scopedWarehouseIds(actor),
  ]);
  const businessId = actor.businessId;
  const now = new Date();
  const ordersIn = (status: "PENDING_CONFIRMATION" | "CONFIRMED" | "PACKED") => () => db.order.count({ where: { AND: [orderScope], businessId, status } });
  const alerts = can(actor, "inventory.view") ? getStockAlerts(actor) : null;

  const sources: Source[] = [
    { key: "awaiting", label: "Awaiting confirmation", href: "/admin/orders?status=PENDING_CONFIRMATION", tone: "warning", show: can(actor, "orders.view"), count: ordersIn("PENDING_CONFIRMATION") },
    { key: "to-pack", label: "Confirmed, to process", href: "/admin/orders?status=CONFIRMED", tone: "warning", show: can(actor, "orders.update"), count: ordersIn("CONFIRMED") },
    { key: "to-ship", label: "Packed, to book", href: "/admin/orders?status=PACKED", tone: "warning", show: can(actor, "couriers.manage") && can(actor, "orders.view"), count: ordersIn("PACKED") },
    { key: "my-tasks", label: "My follow-ups due today", href: "/admin/crm/tasks", tone: "warning", show: can(actor, "customers.view"), count: () => countMyDueTasks(actor) },
    { key: "my-tickets", label: "My open tickets", href: "/admin/support?mine=1", tone: "warning", show: can(actor, "support.view"), count: () => db.supportTicket.count({ where: { businessId, assigneeId: actor.userId, status: { in: ["OPEN", "PENDING_CUSTOMER"] } } }) },
    { key: "late-tickets", label: "Tickets past their reply time", href: "/admin/support", tone: "danger", show: can(actor, "support.view"), count: () => db.supportTicket.count({ where: { businessId, ...assignee, status: "OPEN", firstResponseAt: null, slaDueAt: { lt: now } } }) },
    { key: "new-leads", label: "New leads", href: "/admin/crm/leads?stage=NEW", tone: "warning", show: can(actor, "customers.manage"), count: () => db.lead.count({ where: { businessId, ...assignee, stage: "NEW" } }) },
    { key: "returns", label: "Return requests", href: "/admin/returns?status=REQUESTED", tone: "warning", show: can(actor, "returns.manage"), count: () => db.returnRequest.count({ where: { AND: [related], businessId, status: "REQUESTED" } }) },
    { key: "exceptions", label: "Delivery exceptions", href: "/admin/couriers/exceptions", tone: "danger", show: can(actor, "couriers.view"), count: () => db.trackingException.count({ where: { status: "OPEN", shipment: { AND: [related], businessId } } }) },
    { key: "refunds", label: "Refunds to complete", href: "/admin/payments/refunds?status=PENDING", tone: "warning", show: can(actor, "payments.refund") && can(actor, "payments.view"), count: () => orIfTableMissing((c) => c.refund.count({ where: { businessId, status: "PENDING", order: { AND: [orderScope] } } }), 0) },
    { key: "out", label: "Out of stock", href: "/admin/inventory?filter=out", tone: "danger", show: alerts !== null, count: async () => (await alerts)?.outOfStock ?? 0 },
    { key: "low", label: "Low stock", href: "/admin/inventory?filter=low", tone: "warning", show: alerts !== null, count: async () => (await alerts)?.lowStock ?? 0 },
    { key: "po-drafts", label: "Purchase orders to place", href: "/admin/purchasing?status=DRAFT", tone: "warning", show: can(actor, "purchasing.approve") && can(actor, "purchasing.view"), count: () => db.purchaseOrder.count({ where: { businessId, status: "DRAFT", ...(warehouseIds ? { warehouseId: { in: warehouseIds } } : {}) } }) },
    { key: "reviews", label: "Reviews to moderate", href: "/admin/catalog/reviews?status=PENDING", tone: "warning", show: can(actor, "reviews.manage"), count: () => orIfTableMissing((c) => c.productReview.count({ where: { businessId, status: "PENDING" } }), 0) },
    { key: "approvals", label: "Approvals waiting for me", href: "/admin/approvals?view=waiting", tone: "warning", show: enabled.has("approvals") && can(actor, "approvals.decide"), count: () => countWaiting(actor) },
    { key: "leave", label: "Leave requests to decide", href: "/admin/hr/leave?status=PENDING", tone: "warning", show: enabled.has("hr") && can(actor, "hr.approve"), count: () => db.leaveRequest.count({ where: { businessId, status: "PENDING", employee: { OR: [{ userId: null }, { userId: { not: actor.userId } }] } } }) },
    { key: "quotes", label: "Quote requests", href: "/admin/wholesale/quotes?status=REQUESTED", tone: "warning", show: enabled.has("wholesale") && can(actor, "wholesale.view"), count: async () => db.quote.count({ where: { AND: [quoteScope(await repScope(actor))], businessId, status: "REQUESTED" } }) },
    { key: "transfers", label: "Transfers to receive", href: "/admin/inventory/transfers?status=IN_TRANSIT", tone: "warning", show: enabled.has("transfers") && can(actor, "inventory.transfer"), count: () => db.stockTransfer.count({ where: { businessId, status: "IN_TRANSIT", ...(warehouseIds ? { toWarehouseId: { in: warehouseIds } } : {}) } }) },
  ];
  const shown = sources.filter((s) => s.show);
  const values = await Promise.all(shown.map((s) => s.count()));
  return shown.map(({ key, label, href, tone }, i) => ({ key, label, href, tone, value: values[i]! }));
}
