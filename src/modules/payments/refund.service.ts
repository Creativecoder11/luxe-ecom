import "server-only";
import { z } from "zod";
import type { Prisma, RefundStatus } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { formatMoney, parseMajorToMinor } from "@/lib/money";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type Actor, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope, orderScopeWhere } from "@/modules/identity/scope";
import { recordCreditPayoutTx } from "@/modules/wholesale/credit.service";
import { becomesRefunded, isPaid, payoutReferenceError, paymentRefundableMinor, REFUND_METHODS, refundMethodError, type RefundMethod } from "./refund.rules";

type Tx = Prisma.TransactionClient;

export const REFUNDS_PAGE_SIZE = 50;

/** Serializes every refund change of one order, so limits are checked against a stable total. */
async function lockOrder(tx: Tx, orderId: string) {
  await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
}

async function loadOrderMoney(tx: Tx, orderId: string, businessId: string) {
  const order = await tx.order.findFirst({
    where: { id: orderId, businessId },
    select: {
      id: true, number: true, currency: true, paymentStatus: true,
      payments: { orderBy: { createdAt: "desc" }, select: { id: true, method: true, status: true, amountMinor: true } },
      refunds: { select: { id: true, paymentId: true, returnId: true, status: true, amountMinor: true } },
      returns: { where: { status: "COMPLETED", resolution: "REFUND" }, select: { id: true, number: true, refundMinor: true } },
    },
  });
  if (!order) throw new NotFoundError("Order");
  return order;
}

const requestSchema = z.object({
  paymentId: z.string().min(1, "Choose the payment"),
  returnId: z.string().optional().default(""),
  method: z.enum(REFUND_METHODS, { message: "Choose how the money goes back" }),
  amount: z.string().trim().min(1, "Enter an amount"),
  reason: z.string().trim().min(3, "Say why the money goes back").max(300),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, "Please reload the page and try again"),
});

/**
 * Requests a refund. It stays PENDING until staff record the payout (cash, bank) or the gateway
 * confirms it. PENDING and SUCCEEDED refunds together never exceed what the customer actually paid.
 */
export async function requestRefund(actor: StaffActor, orderId: string, raw: unknown) {
  assertCan(actor, "payments.refund");
  const input = requestSchema.parse(raw);
  const amountMinor = parseMajorToMinor(input.amount);
  if (amountMinor === null || amountMinor <= 0) throw new ValidationError("Enter an amount like 495 or 495.50.", { amount: "Enter an amount like 495 or 495.50" });
  await assertOrderInScope(actor, orderId);
  return db.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    const order = await loadOrderMoney(tx, orderId, actor.businessId);
    const idempotencyKey = `refund:${order.id}:${input.idempotencyKey}`;
    const previous = await tx.refund.findUnique({ where: { idempotencyKey }, select: { id: true, number: true } });
    if (previous) return { ...previous, created: false };

    const payment = order.payments.find((p) => p.id === input.paymentId);
    if (!payment) throw new ValidationError("Choose one of this order's payments.", { paymentId: "Choose a payment" });
    if (!isPaid(payment.status)) throw new DomainError("This payment has not been collected, so there is nothing to refund.", "NOT_PAID");
    const methodProblem = refundMethodError(input.method, payment);
    if (methodProblem) throw new ValidationError(methodProblem, { method: methodProblem });
    const left = paymentRefundableMinor(payment, order.payments, order.refunds);
    if (amountMinor > left) {
      const message = left === 0 ? "Everything paid is already refunded or waiting to be paid out." : `At most ${formatMoney(left, order.currency)} can still be refunded.`;
      throw new ValidationError(message, { amount: message });
    }
    if (input.returnId) {
      const ret = order.returns.find((r) => r.id === input.returnId);
      if (!ret) throw new ValidationError("Choose a completed return of this order.", { returnId: "Choose a completed return" });
      const held = order.refunds.filter((r) => r.returnId === ret.id && (r.status === "PENDING" || r.status === "SUCCEEDED")).reduce((n, r) => n + r.amountMinor, 0);
      const returnLeft = Math.max(0, (ret.refundMinor ?? 0) - held);
      if (amountMinor > returnLeft) {
        const message = `Return ${ret.number} has ${formatMoney(returnLeft, order.currency)} left to refund.`;
        throw new ValidationError(message, { amount: message });
      }
    }
    const number = formatDocumentNumber("RFD", await nextSequenceValue(tx, actor.businessId, "REFUND"));
    const refund = await tx.refund.create({
      data: {
        businessId: actor.businessId,
        number,
        orderId: order.id,
        paymentId: payment.id,
        returnId: input.returnId || null,
        method: input.method,
        currency: order.currency,
        amountMinor,
        reason: input.reason,
        idempotencyKey,
        requestedById: actor.userId,
      },
    });
    await recordAudit(tx, actor, { action: "refund.requested", entityType: "Refund", entityId: refund.id, after: { number, orderNumber: order.number, amountMinor, method: input.method, returnId: input.returnId || null }, reason: input.reason });
    return { id: refund.id, number, created: true };
  }, HEAVY_TRANSACTION);
}

async function loadRefundForChange(tx: Tx, businessId: string, refundId: string) {
  const found = await tx.refund.findFirst({ where: { id: refundId, businessId }, select: { orderId: true } });
  if (!found) throw new NotFoundError("Refund");
  await lockOrder(tx, found.orderId);
  return tx.refund.findUniqueOrThrow({ where: { id: refundId } });
}

/** Moves a PENDING refund on; a concurrent change fails with a conflict. */
async function guardedUpdate(tx: Tx, refundId: string, data: Prisma.RefundUpdateManyMutationInput) {
  const updated = await tx.refund.updateMany({ where: { id: refundId, status: "PENDING" }, data });
  if (updated.count !== 1) throw new ConflictError("This refund was already paid out, failed or cancelled. Reload and try again.");
}

/** A PAID payment whose whole amount was paid out becomes REFUNDED; so does its order when no paid payment is left. */
async function applyFullRefund(tx: Tx, actor: Actor, refund: { orderId: string; paymentId: string | null; businessId: string }) {
  if (!refund.paymentId) return;
  const order = await loadOrderMoney(tx, refund.orderId, refund.businessId);
  const payment = order.payments.find((p) => p.id === refund.paymentId);
  if (!payment || !becomesRefunded(payment, order.refunds)) return;
  const updated = await tx.payment.updateMany({ where: { id: payment.id, status: "PAID" }, data: { status: "REFUNDED" } });
  if (updated.count !== 1) throw new ConflictError("This payment was just changed by someone else. Reload and try again.");
  const othersPaid = order.payments.some((p) => p.id !== payment.id && p.status === "PAID");
  const orderChanged = !othersPaid && (await tx.order.updateMany({ where: { id: order.id, paymentStatus: "PAID" }, data: { paymentStatus: "REFUNDED" } })).count === 1;
  await recordAudit(tx, actor, { action: "payment.refunded", entityType: "Payment", entityId: payment.id, before: { status: "PAID" }, after: { status: "REFUNDED", orderNumber: order.number, orderPaymentStatus: orderChanged ? "REFUNDED" : order.paymentStatus } });
}

const payoutSchema = z.object({ reference: z.string().trim().max(120).optional().default("") });

/** Staff record that cash was handed over or a bank transfer was made. Gateway refunds are confirmed by the gateway only. */
export async function markRefundPaidOut(actor: StaffActor, refundId: string, raw: unknown) {
  assertCan(actor, "payments.refund");
  const { reference } = payoutSchema.parse(raw);
  await assertRefundInScope(actor, refundId);
  return db.$transaction(async (tx) => {
    const refund = await loadRefundForChange(tx, actor.businessId, refundId);
    if (refund.method === "GATEWAY") throw new DomainError("The payment gateway confirms this refund; it cannot be marked by hand.", "GATEWAY_REFUND");
    const problem = payoutReferenceError(refund.method, reference);
    if (problem) throw new ValidationError(`${problem}.`, { reference: problem });
    await guardedUpdate(tx, refund.id, { status: "SUCCEEDED", completedAt: new Date(), completedById: actor.userId, providerRef: reference || null });
    await recordAudit(tx, actor, { action: "refund.paid_out", entityType: "Refund", entityId: refund.id, before: { status: refund.status }, after: { number: refund.number, amountMinor: refund.amountMinor, method: refund.method, reference: reference || null } });
    await applyFullRefund(tx, actor, refund);
    await recordCreditPayoutTx(tx, actor, refund);
    await announceRefund(tx, refund);
  }, HEAVY_TRANSACTION);
}

/** Tells the customer once per refund (through the outbox, after the commit). Refunds paid from a till are handed over in person. */
async function announceRefund(tx: Tx, refund: { id: string; orderId: string; businessId: string; amountMinor: number; currency: string; posShiftId: string | null }) {
  if (refund.posShiftId) return;
  await tx.outboxEvent.createMany({
    data: [{ businessId: refund.businessId, type: "payment.refunded", payload: { orderId: refund.orderId, refundId: refund.id, amountMinor: refund.amountMinor, currency: refund.currency }, idempotencyKey: `payment.refunded:${refund.id}` }],
    skipDuplicates: true,
  });
}

const closeSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(300) });

/** Marks a payout as failed, or cancels the request. The amount can be refunded again afterwards. */
export async function closeRefund(actor: StaffActor, refundId: string, to: "FAILED" | "CANCELLED", raw: unknown) {
  assertCan(actor, "payments.refund");
  const { reason } = closeSchema.parse(raw);
  await assertRefundInScope(actor, refundId);
  return db.$transaction(async (tx) => {
    const refund = await loadRefundForChange(tx, actor.businessId, refundId);
    if (refund.method === "GATEWAY") {
      // Once the gateway was asked, only its answer may close the refund: cancelling here could pay twice.
      const sent = await tx.paymentTransaction.findFirst({ where: { paymentId: refund.paymentId ?? "", kind: "REFUND", createdAt: { gte: refund.createdAt } }, select: { id: true } });
      if (sent || refund.providerRef || to === "FAILED") throw new DomainError("This refund is with the payment gateway; wait for its answer.", "GATEWAY_REFUND");
    }
    await guardedUpdate(tx, refund.id, { status: to, failure: reason });
    await recordAudit(tx, actor, { action: to === "FAILED" ? "refund.failed" : "refund.cancelled", entityType: "Refund", entityId: refund.id, before: { status: refund.status }, after: { number: refund.number, status: to }, reason });
  }, HEAVY_TRANSACTION);
}

async function assertRefundInScope(actor: StaffActor, refundId: string) {
  const refund = await db.refund.findFirst({ where: { id: refundId, businessId: actor.businessId }, select: { orderId: true } });
  if (!refund) throw new NotFoundError("Refund");
  await assertOrderInScope(actor, refund.orderId);
}

// ---------------------------------------------------------------------------
// Gateway hooks: called by the payment integration inside its own transaction.
// ---------------------------------------------------------------------------

/**
 * The gateway confirmed a refund (verified webhook or verified query). Safe to call again with the same
 * reference. The integration must write its REFUND payment transaction before asking the gateway.
 */
export async function completeGatewayRefundTx(tx: Tx, input: { refundId: string; providerRef: string }): Promise<{ changed: boolean }> {
  const providerRef = input.providerRef.trim();
  if (!providerRef) throw new DomainError("The gateway gave no refund reference.", "NO_PROVIDER_REF");
  const found = await tx.refund.findUnique({ where: { id: input.refundId }, select: { businessId: true } });
  if (!found) throw new NotFoundError("Refund");
  const refund = await loadRefundForChange(tx, found.businessId, input.refundId);
  if (refund.method !== "GATEWAY") throw new DomainError("This refund is not a gateway refund.", "NOT_GATEWAY_REFUND");
  if (refund.status === "SUCCEEDED" && refund.providerRef === providerRef) return { changed: false };
  const actor: Actor = { kind: "system", businessId: refund.businessId, label: "payment-gateway" };
  await guardedUpdate(tx, refund.id, { status: "SUCCEEDED", completedAt: new Date(), providerRef });
  await recordAudit(tx, actor, { action: "refund.paid_out", entityType: "Refund", entityId: refund.id, before: { status: refund.status }, after: { number: refund.number, amountMinor: refund.amountMinor, method: "GATEWAY", reference: providerRef } });
  await applyFullRefund(tx, actor, refund);
  await recordCreditPayoutTx(tx, actor, refund);
  await announceRefund(tx, refund);
  return { changed: true };
}

/** The gateway refused or failed a refund. Safe to call again. */
export async function failGatewayRefundTx(tx: Tx, input: { refundId: string; failure: string }): Promise<{ changed: boolean }> {
  const found = await tx.refund.findUnique({ where: { id: input.refundId }, select: { businessId: true } });
  if (!found) throw new NotFoundError("Refund");
  const refund = await loadRefundForChange(tx, found.businessId, input.refundId);
  if (refund.method !== "GATEWAY") throw new DomainError("This refund is not a gateway refund.", "NOT_GATEWAY_REFUND");
  // Already closed (failed, paid out or cancelled): a late or repeated failure notice changes nothing.
  if (refund.status !== "PENDING") return { changed: false };
  await guardedUpdate(tx, refund.id, { status: "FAILED", failure: input.failure.slice(0, 300) });
  await recordAudit(tx, { kind: "system", businessId: refund.businessId, label: "payment-gateway" }, { action: "refund.failed", entityType: "Refund", entityId: refund.id, before: { status: refund.status }, after: { number: refund.number, status: "FAILED" }, reason: input.failure.slice(0, 300) });
  return { changed: true };
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** Refunds of one order and what may still be refunded. `available` is false until the migration is applied. */
export async function getOrderRefunds(actor: StaffActor, orderId: string) {
  assertCan(actor, "payments.view");
  await assertOrderInScope(actor, orderId);
  const refunds = await orIfTableMissing(
    (client) =>
      client.refund.findMany({
        where: { orderId, businessId: actor.businessId },
        orderBy: { createdAt: "desc" },
        select: { id: true, number: true, method: true, status: true, amountMinor: true, currency: true, reason: true, providerRef: true, failure: true, paymentId: true, createdAt: true, completedAt: true },
      }),
    null,
  );
  if (!refunds) return { available: false as const, refunds: [], payments: [], returns: [] };
  const order = await db.order.findFirst({
    where: { id: orderId, businessId: actor.businessId },
    select: {
      payments: { orderBy: { createdAt: "desc" }, select: { id: true, method: true, status: true, amountMinor: true } },
      returns: { where: { status: "COMPLETED", resolution: "REFUND", refundMinor: { gt: 0 } }, select: { id: true, number: true, refundMinor: true } },
    },
  });
  if (!order) throw new NotFoundError("Order");
  return {
    available: true as const,
    refunds,
    payments: order.payments
      .map((p) => ({ id: p.id, method: p.method, refundableMinor: paymentRefundableMinor(p, order.payments, refunds) }))
      .filter((p) => p.refundableMinor > 0),
    returns: order.returns,
  };
}

export interface RefundFilters {
  status?: string;
  q?: string;
  page?: number;
}

const STATUSES: RefundStatus[] = ["PENDING", "SUCCEEDED", "FAILED", "CANCELLED"];

export async function listRefunds(actor: StaffActor, filters: RefundFilters) {
  assertCan(actor, "payments.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const status = STATUSES.includes(filters.status as RefundStatus) ? (filters.status as RefundStatus) : undefined;
  const q = filters.q?.trim();
  const order: Prisma.OrderWhereInput = { AND: [{ businessId: actor.businessId }, await orderScopeWhere(actor)] };
  const where: Prisma.RefundWhereInput = {
    businessId: actor.businessId,
    order,
    ...(status ? { status } : {}),
    ...(q ? { OR: [{ number: { contains: q, mode: "insensitive" } }, { order: { number: { contains: q, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total, groups] = await Promise.all([
    db.refund.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * REFUNDS_PAGE_SIZE,
      take: REFUNDS_PAGE_SIZE,
      include: { order: { select: { id: true, number: true, contactName: true } }, return: { select: { id: true, number: true } } },
    }),
    db.refund.count({ where }),
    db.refund.groupBy({ by: ["status"], where: { businessId: actor.businessId, order }, _count: { _all: true }, _sum: { amountMinor: true } }),
  ]);
  const userIds = [...new Set(rows.flatMap((r) => [r.requestedById, r.completedById]).filter((id): id is string => !!id))];
  const users = userIds.length ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  return {
    rows: rows.map((r) => ({ ...r, requestedBy: r.requestedById ? (names.get(r.requestedById) ?? null) : null, completedBy: r.completedById ? (names.get(r.completedById) ?? null) : null })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / REFUNDS_PAGE_SIZE)),
    counts: Object.fromEntries(groups.map((g) => [g.status, g._count._all])) as Partial<Record<RefundStatus, number>>,
    pendingMinor: groups.find((g) => g.status === "PENDING")?._sum.amountMinor ?? 0,
  };
}

export type { RefundMethod };
