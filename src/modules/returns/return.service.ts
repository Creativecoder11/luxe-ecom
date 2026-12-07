import "server-only";
import { z } from "zod";
import type { OrderStatus, Prisma, ReturnCondition, ReturnStatus } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { maskPhone } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope, relatedOrderScope } from "@/modules/identity/scope";
import { isNonReturnable } from "@/modules/catalog/restriction-rules";
import { getProductRestrictions } from "@/modules/catalog/restriction.service";
import { applyMovement, getDefaultWarehouseId } from "@/modules/inventory/ledger";
import { loadStockComposition } from "@/modules/inventory/stock-lines";
import { issueCreditNoteTx } from "@/modules/invoices/invoice.service";
import { applyOrderTransition, type WorkflowActor } from "@/modules/orders/order-workflow";
import { reverseCreditForOrderTx } from "@/modules/wholesale/credit.service";
import {
  canReturnTransition,
  OPEN_RETURN,
  orderStatusAfterReturn,
  RETURNABLE_ORDER,
  shouldRestock,
  suggestedRefundMinor,
  validateReturnLines,
  withinReturnWindow,
} from "./rules";

type Tx = Prisma.TransactionClient;

export const RETURNS_PAGE_SIZE = 50;

export const RETURN_STATUS_LABEL: Record<ReturnStatus, string> = {
  REQUESTED: "Requested",
  APPROVED: "Approved · awaiting parcel",
  REJECTED: "Rejected",
  RECEIVED: "Received · awaiting inspection",
  COMPLETED: "Completed",
};

export const RETURN_STATUS_TONE: Record<ReturnStatus, "neutral" | "warning" | "info" | "success" | "danger"> = {
  REQUESTED: "warning",
  APPROVED: "info",
  RECEIVED: "info",
  REJECTED: "danger",
  COMPLETED: "success",
};

export const RETURN_REASONS = ["Wrong item delivered", "Wrong size or colour", "Damaged on arrival", "Not as described", "Changed my mind", "Other"] as const;

const lineSchema = z.object({ orderItemId: z.string().min(1), quantity: z.coerce.number() });
export const returnRequestSchema = z.object({
  reason: z.string().trim().min(3, "Tell us why").max(200),
  note: z.string().trim().max(1000).optional().default(""),
  lines: z.array(lineSchema).max(100),
});

/** Units of each order line already held by open or completed returns (rejected ones release theirs). */
async function returnedSoFar(tx: Tx, orderId: string, excludeReturnId?: string) {
  const rows = await tx.returnItem.findMany({
    where: { returnRequest: { orderId, status: { in: [...OPEN_RETURN, "COMPLETED"] }, ...(excludeReturnId ? { id: { not: excludeReturnId } } : {}) } },
    select: { orderItemId: true, quantity: true },
  });
  const map = new Map<string, number>();
  for (const r of rows) map.set(r.orderItemId, (map.get(r.orderItemId) ?? 0) + r.quantity);
  return map;
}

async function createReturnTx(tx: Tx, who: WorkflowActor, orderId: string, input: z.output<typeof returnRequestSchema>) {
  const businessId = who.kind === "staff" ? who.actor.businessId : who.businessId;
  const order = await tx.order.findFirst({ where: { id: orderId, businessId }, include: { items: true } });
  if (!order) throw new NotFoundError("Order");
  if (!RETURNABLE_ORDER.has(order.status)) {
    throw new DomainError(order.status === "RETURN_REQUESTED" || order.status === "RETURN_APPROVED" ? "This order already has a return in progress." : "Only delivered orders can be returned.", "NOT_RETURNABLE");
  }
  const already = await returnedSoFar(tx, order.id);
  const lines = order.items.map((i) => ({ orderItemId: i.id, ordered: i.quantity, alreadyReturned: already.get(i.id) ?? 0 }));
  const errors = validateReturnLines(lines, input.lines);
  if (Object.keys(errors).length) {
    throw new ValidationError(errors._ ?? "Check the quantities to return.", Object.fromEntries(Object.entries(errors).map(([k, v]) => [k === "_" ? "lines" : `qty.${k}`, v])));
  }
  const number = formatDocumentNumber("RMA", await nextSequenceValue(tx, businessId, "RETURN"));
  const requestedBy = who.kind === "staff" ? "STAFF" : who.kind === "customer" ? "CUSTOMER" : "SYSTEM";
  const created = await tx.returnRequest.create({
    data: {
      businessId,
      number,
      orderId: order.id,
      reason: input.reason,
      resolutionNote: null,
      requestedBy,
      requestedById: who.kind === "staff" ? who.actor.userId : who.kind === "customer" ? who.userId : null,
      items: { create: input.lines.filter((l) => l.quantity > 0).map((l) => ({ orderItemId: l.orderItemId, quantity: l.quantity })) },
    },
  });
  await applyOrderTransition(tx, who, order.id, { to: "RETURN_REQUESTED", note: `${number}: ${input.reason}${input.note ? ` · ${input.note}` : ""}` });
  return created;
}

/** Staff open a return for a delivered order (e.g. after a phone call). */
export async function createReturn(actor: StaffActor, orderId: string, raw: unknown) {
  assertCan(actor, "returns.manage");
  const input = returnRequestSchema.parse(raw);
  await assertOrderInScope(actor, orderId);
  return db.$transaction((tx) => createReturnTx(tx, { kind: "staff", actor }, orderId, input), HEAVY_TRANSACTION);
}

/** The signed-in customer requests a return within the configured window (WP4.5). */
export async function requestReturnAsCustomer(businessId: string, userId: string, orderNumber: string, raw: unknown) {
  const input = returnRequestSchema.parse(raw);
  // Products marked non-returnable (SRS §3): customers cannot ask; staff still can (e.g. a wrong item was sent).
  const chosen = input.lines.filter((l) => l.quantity > 0).map((l) => l.orderItemId);
  const items = await db.orderItem.findMany({
    where: { id: { in: chosen }, order: { businessId, number: orderNumber, placedByUserId: userId } },
    select: { id: true, productId: true },
  });
  const rules = await getProductRestrictions(businessId, items.map((i) => i.productId));
  const refused = items.filter((i) => isNonReturnable(i.productId, rules));
  if (refused.length) {
    throw new ValidationError("Some of these items cannot be returned. Please contact us if something is wrong with them.", Object.fromEntries(refused.map((i) => [`qty.${i.id}`, "Cannot be returned"])));
  }
  return db.$transaction(async (tx) => {
    const order = await tx.order.findFirst({ where: { businessId, number: orderNumber, placedByUserId: userId }, select: { id: true, deliveredAt: true } });
    if (!order) throw new NotFoundError("Order");
    const settings = await tx.businessSettings.findUnique({ where: { businessId }, select: { returnWindowDays: true } });
    if (!withinReturnWindow(order.deliveredAt, settings?.returnWindowDays ?? 7)) {
      throw new DomainError("The return window for this order has closed. Please contact us if something is wrong.", "RETURN_WINDOW_CLOSED");
    }
    return createReturnTx(tx, { kind: "customer", userId, businessId }, order.id, input);
  }, HEAVY_TRANSACTION);
}

/** Called before the transaction: scope is read with the root client. */
async function assertReturnInScope(actor: StaffActor, id: string) {
  const ret = await db.returnRequest.findFirst({ where: { id, businessId: actor.businessId }, select: { orderId: true } });
  if (!ret) throw new NotFoundError("Return");
  await assertOrderInScope(actor, ret.orderId);
}

async function loadForDecision(tx: Tx, actor: StaffActor, id: string, to: ReturnStatus) {
  const ret = await tx.returnRequest.findFirst({ where: { id, businessId: actor.businessId }, include: { order: { select: { id: true, status: true } } } });
  if (!ret) throw new NotFoundError("Return");
  if (!canReturnTransition(ret.status, to)) throw new DomainError(`A return that is "${RETURN_STATUS_LABEL[ret.status]}" cannot become "${RETURN_STATUS_LABEL[to]}".`, "INVALID_RETURN_TRANSITION");
  return ret;
}

async function guardedReturnUpdate(tx: Tx, id: string, from: ReturnStatus, data: Prisma.ReturnRequestUpdateManyMutationInput) {
  const updated = await tx.returnRequest.updateMany({ where: { id, status: from }, data });
  if (updated.count !== 1) throw new ConflictError("This return was just changed by someone else. Reload and try again.");
  // Gate 6: the customer is told about return decisions (transactional message via the outbox worker).
  const to = typeof data.status === "string" ? data.status : null;
  if (to) {
    const ret = await tx.returnRequest.findUniqueOrThrow({ where: { id }, select: { businessId: true, orderId: true, number: true } });
    await tx.outboxEvent.create({
      data: { businessId: ret.businessId, type: "return.status_changed", payload: { returnId: id, orderId: ret.orderId, number: ret.number, from, to }, idempotencyKey: `return.status_changed:${id}:${from}:${to}` },
    });
  }
}

const decisionSchema = z.object({ note: z.string().trim().max(500).optional().default("") });

export async function approveReturn(actor: StaffActor, id: string, raw: unknown) {
  assertCan(actor, "returns.manage");
  const { note } = decisionSchema.parse(raw);
  await assertReturnInScope(actor, id);
  return db.$transaction(async (tx) => {
    const ret = await loadForDecision(tx, actor, id, "APPROVED");
    await guardedReturnUpdate(tx, ret.id, ret.status, { status: "APPROVED", decidedById: actor.userId, decidedAt: new Date(), ...(note ? { resolutionNote: note } : {}) });
    await applyOrderTransition(tx, { kind: "staff", actor }, ret.orderId, { to: "RETURN_APPROVED", note: `${ret.number} approved${note ? ` · ${note}` : ""}` });
    await recordAudit(tx, actor, { action: "return.approved", entityType: "ReturnRequest", entityId: ret.id, after: { number: ret.number, note: note || null } });
  }, HEAVY_TRANSACTION);
}

export async function rejectReturn(actor: StaffActor, id: string, raw: unknown) {
  assertCan(actor, "returns.manage");
  const { note } = decisionSchema.parse(raw);
  if (!note) throw new ValidationError("Explain why the return is rejected.", { note: "Enter a reason" });
  await assertReturnInScope(actor, id);
  return db.$transaction(async (tx) => {
    const ret = await loadForDecision(tx, actor, id, "REJECTED");
    await guardedReturnUpdate(tx, ret.id, ret.status, { status: "REJECTED", decidedById: actor.userId, decidedAt: new Date(), closedAt: new Date(), resolutionNote: note, refundMinor: 0 });
    // Back to where the order was: partially returned if an earlier return completed, else delivered.
    const earlier = await tx.returnRequest.count({ where: { orderId: ret.orderId, status: "COMPLETED" } });
    const back: OrderStatus = earlier > 0 ? "PARTIALLY_RETURNED" : "DELIVERED";
    await applyOrderTransition(tx, { kind: "staff", actor }, ret.orderId, { to: back, note: `${ret.number} rejected · ${note}` });
    await recordAudit(tx, actor, { action: "return.rejected", entityType: "ReturnRequest", entityId: ret.id, after: { number: ret.number, note } });
  }, HEAVY_TRANSACTION);
}

export async function markReturnReceived(actor: StaffActor, id: string) {
  assertCan(actor, "returns.manage");
  await assertReturnInScope(actor, id);
  return db.$transaction(async (tx) => {
    const ret = await loadForDecision(tx, actor, id, "RECEIVED");
    await guardedReturnUpdate(tx, ret.id, ret.status, { status: "RECEIVED", receivedAt: new Date() });
    await recordAudit(tx, actor, { action: "return.received", entityType: "ReturnRequest", entityId: ret.id, after: { number: ret.number } });
  });
}

export const completeReturnSchema = z.object({
  /** orderItemId → inspected condition */
  conditions: z.record(z.string(), z.enum(["RESALEABLE", "DAMAGED", "MISSING"])),
  // D-079: no store-credit balance exists in Release 1, so money goes back to the original payment method.
  // STORE_CREDIT stays in the database enum for history only and is refused here.
  resolution: z.enum(["REFUND", "EXCHANGE", "NO_REFUND"], "Choose a refund to the original payment method, an exchange or no refund"),
  /** Major units as typed ("495" or "495.50"); empty = suggested amount. */
  refund: z.string().trim().max(20).optional().default(""),
  note: z.string().trim().max(500).optional().default(""),
});

/**
 * Inspection and close-out (MVP criterion 7): each returned line gets a condition; RESALEABLE units
 * are restocked with a RETURN_RESTOCK ledger movement, damaged/missing ones are not. A refund or
 * store credit amount is recorded (and a credit note issued when the order was invoiced); the
 * order becomes RETURNED or PARTIALLY_RETURNED depending on what has come back overall.
 */
export async function completeReturn(actor: StaffActor, id: string, raw: unknown) {
  assertCan(actor, "returns.manage");
  const input = completeReturnSchema.parse(raw);
  await assertReturnInScope(actor, id);
  return db.$transaction(async (tx) => {
    const ret = await tx.returnRequest.findFirst({
      where: { id, businessId: actor.businessId },
      include: { items: { include: { orderItem: true } }, order: { include: { items: true, invoice: true, reservations: true } } },
    });
    if (!ret) throw new NotFoundError("Return");
    if (!canReturnTransition(ret.status, "COMPLETED")) throw new DomainError("Approve the return before completing it.", "INVALID_RETURN_TRANSITION");

    const errors: Record<string, string> = {};
    for (const item of ret.items) if (!input.conditions[item.orderItemId]) errors[`condition.${item.orderItemId}`] = "Choose the condition";
    const suggested = suggestedRefundMinor(ret.items.map((i) => ({ lineTotalMinor: i.orderItem.lineTotalMinor, orderedQuantity: i.orderItem.quantity, returnedQuantity: i.quantity })));
    let refundMinor = 0;
    if (input.resolution === "REFUND") {
      if (input.refund) {
        const n = Number(input.refund);
        refundMinor = Number.isFinite(n) && n >= 0 && /^\d+(\.\d{1,2})?$/.test(input.refund) ? Math.round(n * 100) : -1;
        if (refundMinor < 0) errors.refund = "Enter an amount like 495 or 495.50";
      } else refundMinor = suggested;
      const refundedBefore = (await tx.returnRequest.aggregate({ where: { orderId: ret.orderId, status: "COMPLETED", id: { not: ret.id } }, _sum: { refundMinor: true } }))._sum.refundMinor ?? 0;
      if (refundMinor > ret.order.totalMinor - refundedBefore) errors.refund = "The refund cannot exceed what is left of the order total";
      // Store credit is worth money too.
      if (refundMinor > 0 && !can(actor, "payments.refund")) throw new ForbiddenError("payments.refund");
    }
    if (Object.keys(errors).length) throw new ValidationError("Please complete the inspection.", errors);

    await guardedReturnUpdate(tx, ret.id, ret.status, {
      status: "COMPLETED",
      resolution: input.resolution,
      refundMinor,
      closedAt: new Date(),
      ...(ret.receivedAt ? {} : { receivedAt: new Date() }),
      ...(input.note ? { resolutionNote: input.note } : {}),
    });

    const warehouseId = await getDefaultWarehouseId(tx, actor.businessId);
    const restocked: { sku: string; quantity: number }[] = [];
    const reservationOf = (variantId: string) => ret.order.reservations.find((r) => r.variantId === variantId);
    // A bundle line has no reservation of its own: its components were reserved and are restocked.
    const unreserved = ret.items.map((i) => i.orderItem.variantId).filter((v): v is string => !!v && !reservationOf(v));
    const composition = await loadStockComposition(tx, actor.businessId, unreserved);
    for (const item of ret.items) {
      const condition = input.conditions[item.orderItemId] as ReturnCondition;
      const variantId = item.orderItem.variantId;
      const parts = !variantId || !shouldRestock(condition)
        ? []
        : reservationOf(variantId)
          ? [{ variantId, sku: item.orderItem.sku, quantity: item.quantity }]
          : composition.get(variantId)?.isBundle
            ? composition.get(variantId)!.components.map((c) => ({ variantId: c.variantId, sku: c.sku, quantity: c.quantity * item.quantity }))
            : [];
      // Untracked items (no reservation was ever made) have no stock balance to restore.
      const tracked = parts.filter((p) => !!reservationOf(p.variantId));
      for (const part of tracked) {
        await applyMovement(tx, {
          businessId: actor.businessId,
          warehouseId: reservationOf(part.variantId)!.warehouseId || warehouseId,
          variantId: part.variantId,
          type: "RETURN_RESTOCK",
          onHandDelta: part.quantity,
          sourceType: "ReturnRequest",
          sourceId: ret.id,
          reason: `Return ${ret.number} inspected as resaleable`,
          actor: { type: "STAFF", id: actor.userId },
        });
        restocked.push({ sku: part.sku, quantity: part.quantity });
      }
      await tx.returnItem.update({ where: { id: item.id }, data: { condition, restock: tracked.length > 0 } });
    }

    let creditNoteNumber: string | null = null;
    if (refundMinor > 0 && ret.order.invoice) {
      const note = await issueCreditNoteTx(tx, actor, { invoiceId: ret.order.invoice.id, returnId: ret.id, amountMinor: refundMinor, reason: `Return ${ret.number} (${input.resolution === "REFUND" ? "refund" : "store credit"})` });
      creditNoteNumber = note.number;
    }

    // Wholesale on account: the returned amount comes off what the account owes.
    if (refundMinor > 0 && ret.order.paymentMethod === "CREDIT") {
      await reverseCreditForOrderTx(tx, ret.orderId, refundMinor, `Return ${ret.number}`, { kind: "staff", actor }, ret.id);
    }

    // Overall outcome across every completed return of the order (including this one).
    const completedOnly = await tx.returnItem.findMany({ where: { returnRequest: { orderId: ret.orderId, status: "COMPLETED" } }, select: { orderItemId: true, quantity: true } });
    const doneByLine = new Map<string, number>();
    for (const c of completedOnly) doneByLine.set(c.orderItemId, (doneByLine.get(c.orderItemId) ?? 0) + c.quantity);
    const outcome = orderStatusAfterReturn(ret.order.items.map((i) => ({ ordered: i.quantity, returnedTotal: doneByLine.get(i.id) ?? 0 })));
    await applyOrderTransition(tx, { kind: "staff", actor }, ret.orderId, { to: outcome, note: `${ret.number} completed${restocked.length ? ` · restocked ${restocked.map((r) => `${r.quantity}× ${r.sku}`).join(", ")}` : " · nothing restocked"}` });

    await recordAudit(tx, actor, {
      action: "return.completed",
      entityType: "ReturnRequest",
      entityId: ret.id,
      after: { number: ret.number, resolution: input.resolution, refundMinor, restocked, creditNote: creditNoteNumber, conditions: input.conditions },
    });
    return { outcome, refundMinor, restocked, creditNoteNumber };
  }, HEAVY_TRANSACTION);
}

export interface ReturnFilters {
  status?: string;
  q?: string;
  page?: number;
}

const RETURN_STATUSES = Object.keys(RETURN_STATUS_LABEL) as ReturnStatus[];

export async function listReturns(actor: StaffActor, filters: ReturnFilters) {
  assertCan(actor, "returns.manage");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const status = RETURN_STATUSES.includes(filters.status as ReturnStatus) ? (filters.status as ReturnStatus) : undefined;
  const q = filters.q?.trim();
  const scope = await relatedOrderScope(actor);
  const where: Prisma.ReturnRequestWhereInput = {
    AND: [scope],
    businessId: actor.businessId,
    ...(status ? { status } : {}),
    ...(q ? { OR: [{ number: { contains: q, mode: "insensitive" } }, { order: { number: { contains: q, mode: "insensitive" } } }, { order: { contactName: { contains: q, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total, groups] = await Promise.all([
    db.returnRequest.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * RETURNS_PAGE_SIZE,
      take: RETURNS_PAGE_SIZE,
      include: { order: { select: { id: true, number: true, contactName: true, currency: true } }, items: { select: { quantity: true } } },
    }),
    db.returnRequest.count({ where }),
    db.returnRequest.groupBy({ by: ["status"], where: { AND: [scope], businessId: actor.businessId }, _count: { _all: true } }),
  ]);
  return {
    rows,
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / RETURNS_PAGE_SIZE)),
    counts: Object.fromEntries(groups.map((g) => [g.status, g._count._all])) as Partial<Record<ReturnStatus, number>>,
  };
}

export async function getReturn(actor: StaffActor, id: string) {
  assertCan(actor, "returns.manage");
  await assertReturnInScope(actor, id);
  const ret = await db.returnRequest.findFirst({
    where: { id, businessId: actor.businessId },
    include: {
      items: { include: { orderItem: true }, orderBy: { id: "asc" } },
      order: { select: { id: true, number: true, status: true, customerId: true, contactName: true, contactPhoneE164: true, currency: true, totalMinor: true, deliveredAt: true, invoice: { select: { id: true, number: true } } } },
      creditNote: true,
    },
  });
  if (!ret) throw new NotFoundError("Return");
  const suggestedRefund = suggestedRefundMinor(ret.items.map((i) => ({ lineTotalMinor: i.orderItem.lineTotalMinor, orderedQuantity: i.orderItem.quantity, returnedQuantity: i.quantity })));
  const pii = can(actor, "customers.pii");
  return { ...ret, suggestedRefund, phoneDisplay: pii ? ret.order.contactPhoneE164 : maskPhone(ret.order.contactPhoneE164) };
}

/** Lines of an order with what can still be returned (return form). Pass the staff actor on admin pages. */
export async function getReturnableLines(businessId: string, orderId: string, actor?: StaffActor) {
  if (actor) await assertOrderInScope(actor, orderId);
  const order = await db.order.findFirst({ where: { id: orderId, businessId }, include: { items: { orderBy: { id: "asc" } } } });
  if (!order) throw new NotFoundError("Order");
  const already = await db.$transaction((tx) => returnedSoFar(tx, order.id));
  return {
    order,
    lines: order.items.map((i) => ({ ...i, returnable: Math.max(0, i.quantity - (already.get(i.id) ?? 0)) })),
  };
}

/** Returns of orders the account placed itself (D-033), never through the customer record. */
export async function listReturnsForUser(businessId: string, userId: string) {
  return db.returnRequest.findMany({
    where: { businessId, order: { placedByUserId: userId } },
    orderBy: { createdAt: "desc" },
    take: 100,
    include: { order: { select: { number: true, currency: true } }, items: { select: { quantity: true } } },
  });
}

/** Days after delivery in which customers may request a return (Settings, default 7). */
export async function getReturnWindowDays(businessId: string): Promise<number> {
  const s = await db.businessSettings.findUnique({ where: { businessId }, select: { returnWindowDays: true } });
  return s?.returnWindowDays ?? 7;
}
