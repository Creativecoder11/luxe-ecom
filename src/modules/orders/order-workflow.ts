import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { OrderStatus, Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope, orderScopeWhere } from "@/modules/identity/scope";
import { applyMovement } from "@/modules/inventory/ledger";
// Function-level cycle with the shipment service (it calls applyOrderTransition); no top-level use.
import { bookShipmentTx, liveShipmentId, recordShipmentEventTx } from "@/modules/shipments/shipment.service";
import { SHIPMENT_DRIVEN_ORDER_STATUSES, shipmentStatusForOrder } from "@/modules/shipments/transitions";
import { reverseCreditForOrderTx } from "@/modules/wholesale/credit.service";
import { ORDER_STATUS_LABEL } from "./labels";
import { customerCanCancel, isStaffTransition, paymentEffect, requiresTracking, stockEffect, timestampFor } from "./transitions";

type Tx = Prisma.TransactionClient;

/** Who changed the order: staff (audited with permissions), the customer, or a system job. */
export type WorkflowActor =
  | { kind: "staff"; actor: StaffActor }
  | { kind: "customer"; userId: string; businessId: string }
  | { kind: "system"; businessId: string; label: string };

function actorRef(a: WorkflowActor): { type: "STAFF" | "CUSTOMER" | "SYSTEM"; id: string | null } {
  if (a.kind === "staff") return { type: "STAFF", id: a.actor.userId };
  if (a.kind === "customer") return { type: "CUSTOMER", id: a.userId };
  return { type: "SYSTEM", id: null };
}

function businessOf(a: WorkflowActor): string {
  return a.kind === "staff" ? a.actor.businessId : a.businessId;
}

export interface TransitionInput {
  to: OrderStatus;
  note?: string | null;
  /** Required when shipping (manual courier booking). */
  courierName?: string | null;
  trackingCode?: string | null;
  /** Required when cancelling. */
  cancelReason?: string | null;
}

/**
 * Applies one status change inside the caller's transaction: guarded status update (a concurrent
 * change to the same order fails with a conflict), stock effect, automatic COD payment change,
 * workflow timestamps, history, audit and an outbox event. Validates the transition itself; the
 * caller decides which transitions its actor may request (staff vs return-driven vs customer).
 */
export async function applyOrderTransition(tx: Tx, who: WorkflowActor, orderId: string, input: TransitionInput) {
  const businessId = businessOf(who);
  // Serializes with online payment verification and advances, which lock the same row: a cancellation never
  // works from a payment state that is being changed.
  await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} AND "businessId" = ${businessId} FOR UPDATE`;
  const order = await tx.order.findFirst({ where: { id: orderId, businessId }, include: { reservations: true, payments: { orderBy: { createdAt: "desc" }, take: 1 } } });
  if (!order) throw new NotFoundError("Order");
  const from = order.status;
  const to = input.to;
  // Gate 6 (D-050): an order whose reservation expired has no stock held; staff re-reserve first.
  if (to === "CONFIRMED" && order.reservationExpiredAt) {
    throw new DomainError("This order's stock reservation expired. Re-reserve the stock on the order page before confirming.", "RESERVATION_EXPIRED");
  }

  const data: Prisma.OrderUpdateManyMutationInput = { status: to };
  const stamp = timestampFor(to);
  if (stamp && !order[stamp]) data[stamp] = new Date();
  if (requiresTracking(to)) {
    const courierName = input.courierName?.trim() || order.courierName;
    const trackingCode = input.trackingCode?.trim() || order.trackingCode;
    const errors: Record<string, string> = {};
    if (!courierName) errors.courierName = "Enter the courier";
    if (!trackingCode) errors.trackingCode = "Enter the tracking code";
    if (Object.keys(errors).length) throw new ValidationError("Enter the courier and tracking code to ship this order.", errors);
    data.courierName = courierName;
    data.trackingCode = trackingCode;
  }
  if (to === "CANCELLED") {
    const reason = input.cancelReason?.trim();
    if (!reason) throw new ValidationError("Give a reason for the cancellation.", { cancelReason: "Enter a reason" });
    data.cancelReason = reason.slice(0, 300);
  }
  const nextPayment = paymentEffect(to, order.paymentStatus);
  if (nextPayment) data.paymentStatus = nextPayment;

  // Optimistic concurrency: only succeeds if nobody changed the status since we read it.
  const updated = await tx.order.updateMany({ where: { id: order.id, status: from }, data });
  if (updated.count !== 1) throw new ConflictError("This order was just changed by someone else. Reload and try again.");

  const ref = actorRef(who);
  const effect = stockEffect(from, to);
  if (effect === "release" || effect === "consume") {
    for (const r of order.reservations.filter((r) => r.status === "ACTIVE")) {
      await applyMovement(tx, {
        businessId,
        warehouseId: r.warehouseId,
        variantId: r.variantId,
        type: effect === "release" ? "RELEASE" : "SALE",
        onHandDelta: effect === "release" ? 0 : -r.quantity,
        reservedDelta: -r.quantity,
        sourceType: "Order",
        sourceId: order.id,
        reason: effect === "release" ? "Order cancelled" : "Order shipped",
        actor: ref,
      });
      await tx.stockReservation.update({ where: { id: r.id }, data: { status: effect === "release" ? "RELEASED" : "CONSUMED", closedAt: new Date() } });
    }
  } else if (effect === "restock_all") {
    // Failed delivery returned to origin: every shipped unit is back on the shelf.
    for (const r of order.reservations.filter((r) => r.status === "CONSUMED")) {
      await applyMovement(tx, {
        businessId,
        warehouseId: r.warehouseId,
        variantId: r.variantId,
        type: "RETURN_RESTOCK",
        onHandDelta: r.quantity,
        sourceType: "Order",
        sourceId: order.id,
        reason: "Returned to origin after failed delivery",
        actor: ref,
      });
    }
  }

  const payment = order.payments[0];
  if (nextPayment && payment) await tx.payment.update({ where: { id: payment.id }, data: { status: nextPayment } });
  // Wholesale on account: a cancelled or returned-to-origin order is credited back to the account.
  if (order.paymentMethod === "CREDIT" && (to === "CANCELLED" || (to === "RETURNED" && from === "DELIVERY_FAILED"))) {
    await reverseCreditForOrderTx(tx, order.id, null, `${order.number} ${to === "CANCELLED" ? "cancelled" : "returned to origin"}`, who);
  }

  const note = [input.note?.trim(), to === "CANCELLED" ? input.cancelReason?.trim() : null, requiresTracking(to) ? `${data.courierName} · ${data.trackingCode}` : null]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 500);
  const history = await tx.orderStatusHistory.create({ data: { orderId: order.id, fromStatus: from, toStatus: to, actorType: ref.type, actorId: ref.id, note: note || null } });

  const audit = { action: "order.status_changed", entityType: "Order", entityId: order.id, before: { status: from, paymentStatus: order.paymentStatus }, after: { status: to, paymentStatus: nextPayment ?? order.paymentStatus, note: note || null } };
  if (who.kind === "staff") await recordAudit(tx, who.actor, audit);
  else await tx.auditLog.create({ data: { businessId, actorType: ref.type, actorId: ref.id, ...audit } });

  await tx.outboxEvent.create({
    data: { businessId, type: "order.status_changed", payload: { orderId: order.id, number: order.number, from, to }, idempotencyKey: `order.status_changed:${history.id}` },
  });
  return { from, to, number: order.number };
}

export const statusChangeSchema = z.object({
  to: z.string().min(1, "Choose the next status"),
  note: z.string().trim().max(300).optional().default(""),
  courierName: z.string().trim().max(80).optional().default(""),
  trackingCode: z.string().trim().max(80).optional().default(""),
  cancelReason: z.string().trim().max(300).optional().default(""),
});

/**
 * Staff status change (order page). Return states are refused here; they come from the returns service.
 * Gate 6: shipping books a shipment (couriers.manage, D-051), and once a live shipment exists the
 * delivery statuses are recorded as validated shipment events that move the order (D-052).
 */
export async function changeOrderStatus(actor: StaffActor, orderId: string, raw: unknown) {
  const input = statusChangeSchema.parse(raw);
  const to = input.to as OrderStatus;
  if (!(to in ORDER_STATUS_LABEL)) throw new ValidationError("Choose a valid status.", { to: "Choose a valid status" });
  assertCan(actor, to === "CANCELLED" ? "orders.cancel" : "orders.update");
  if (to === "SHIPPED") assertCan(actor, "couriers.manage");
  await assertOrderInScope(actor, orderId);
  return db.$transaction(async (tx) => {
    const current = await tx.order.findFirst({ where: { id: orderId, businessId: actor.businessId }, select: { status: true, number: true } });
    if (!current) throw new NotFoundError("Order");
    if (!isStaffTransition(current.status, to)) {
      throw new DomainError(`An order that is "${ORDER_STATUS_LABEL[current.status]}" cannot be moved to "${ORDER_STATUS_LABEL[to]}".`, "INVALID_TRANSITION");
    }
    if (to === "SHIPPED") {
      const booked = await bookShipmentTx(tx, actor, orderId, { courierName: input.courierName, trackingCode: input.trackingCode, note: input.note });
      return booked.order;
    }
    const shipmentStatus = SHIPMENT_DRIVEN_ORDER_STATUSES.has(to) ? shipmentStatusForOrder(to) : null;
    const shipmentId = shipmentStatus ? await liveShipmentId(tx, orderId) : null;
    if (shipmentStatus && shipmentId) {
      assertCan(actor, "couriers.manage");
      await recordShipmentEventTx(tx, { kind: "staff", actor }, shipmentId, {
        to: shipmentStatus,
        occurredAt: new Date(),
        note: input.note || "Recorded from the order page",
        source: "MANUAL",
        dedupKey: `order-page:${orderId}:${randomUUID()}`,
      });
      return { from: current.status, to, number: current.number };
    }
    return applyOrderTransition(tx, { kind: "staff", actor }, orderId, { ...input, to });
  }, HEAVY_TRANSACTION);
}

export interface BulkResult {
  changed: string[];
  failed: { number: string; reason: string }[];
}

/** Moves several orders to the same status; each order commits (or fails) on its own. */
export async function bulkChangeOrderStatus(actor: StaffActor, orderIds: string[], raw: unknown): Promise<BulkResult> {
  const ids = [...new Set(orderIds)].slice(0, 100);
  if (ids.length === 0) throw new ValidationError("Select at least one order.");
  const input = statusChangeSchema.parse(raw);
  // Fail fast: a missing permission is not a per-order failure.
  assertCan(actor, input.to === "CANCELLED" ? "orders.cancel" : "orders.update");
  const orders = await db.order.findMany({ where: { AND: [{ id: { in: ids }, businessId: actor.businessId }, await orderScopeWhere(actor)] }, select: { id: true, number: true } });
  const result: BulkResult = { changed: [], failed: [] };
  for (const o of orders) {
    try {
      await changeOrderStatus(actor, o.id, input);
      result.changed.push(o.number);
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      result.failed.push({ number: o.number, reason: error.message });
    }
  }
  return result;
}

const noteSchema = z.object({ body: z.string().trim().min(1, "Write a note").max(2000) });

/** Internal note (never shown to the customer). */
export async function addOrderNote(actor: StaffActor, orderId: string, raw: unknown) {
  assertCan(actor, "orders.update");
  const { body } = noteSchema.parse(raw);
  await assertOrderInScope(actor, orderId);
  const order = await db.order.findFirst({ where: { id: orderId, businessId: actor.businessId }, select: { id: true } });
  if (!order) throw new NotFoundError("Order");
  return db.$transaction(async (tx) => {
    const note = await tx.orderNote.create({ data: { orderId, authorId: actor.userId, authorName: actor.name, body } });
    await recordAudit(tx, actor, { action: "order.note_added", entityType: "Order", entityId: orderId, after: { noteId: note.id } });
    return note;
  });
}

const trackingSchema = z.object({
  courierName: z.string().trim().min(2, "Enter the courier").max(80),
  trackingCode: z.string().trim().min(2, "Enter the tracking code").max(80),
});

/**
 * Corrects the courier or tracking code of an order that is already with the courier. Orders with a
 * shipment are corrected on the shipment instead (one source of truth, kept on its timeline).
 */
export async function updateTracking(actor: StaffActor, orderId: string, raw: unknown) {
  assertCan(actor, "orders.update");
  const input = trackingSchema.parse(raw);
  await assertOrderInScope(actor, orderId);
  return db.$transaction(async (tx) => {
    const order = await tx.order.findFirst({ where: { id: orderId, businessId: actor.businessId }, select: { id: true, courierName: true, trackingCode: true } });
    if (!order) throw new NotFoundError("Order");
    if (await liveShipmentId(tx, order.id)) {
      throw new DomainError("This order has a shipment. Correct the tracking code on the shipment page.", "HAS_SHIPMENT");
    }
    await tx.order.update({ where: { id: order.id }, data: input });
    await recordAudit(tx, actor, { action: "order.tracking_updated", entityType: "Order", entityId: order.id, before: { courierName: order.courierName, trackingCode: order.trackingCode }, after: input });
  });
}

/** The signed-in customer cancels their own order before staff confirm it (WP4.5). */
export async function cancelOwnOrder(businessId: string, userId: string, orderNumber: string, rawReason: unknown) {
  const reason = z.string().trim().max(300).optional().default("").parse(rawReason) || "Cancelled by the customer";
  return db.$transaction(async (tx) => {
    // IDOR-safe: only orders the user placed (D-033).
    const order = await tx.order.findFirst({ where: { businessId, number: orderNumber, placedByUserId: userId }, select: { id: true, status: true } });
    if (!order) throw new NotFoundError("Order");
    if (!customerCanCancel(order.status)) throw new DomainError("This order is already being prepared and can no longer be cancelled online. Please contact us.", "NOT_CANCELLABLE");
    return applyOrderTransition(tx, { kind: "customer", userId, businessId }, order.id, { to: "CANCELLED", cancelReason: reason });
  }, HEAVY_TRANSACTION);
}
