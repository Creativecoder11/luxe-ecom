import "server-only";
import { z } from "zod";
import type { PaymentStatus, Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError } from "@/lib/errors";
import { maskPhone } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { OUTSTANDING_PAYMENT, paymentOperationError, paymentTarget, type PaymentOperation } from "./transitions";

export const PAYMENTS_PAGE_SIZE = 50;

const operationSchema = z.object({
  op: z.enum(["collect", "remit", "fail", "reopen"]),
  reference: z.string().trim().max(120).optional().default(""),
});

/**
 * Records a COD collection event for an order's payment (FR-PAY-01). Collection, failure and
 * reopening need payments.record; marking cash as remitted to the business needs payments.reconcile.
 * The order's status is never changed here, and delivery never implies collection.
 */
export async function recordPaymentOperation(actor: StaffActor, orderId: string, raw: unknown) {
  const { op, reference } = operationSchema.parse(raw);
  assertCan(actor, op === "remit" ? "payments.reconcile" : "payments.record");
  return db.$transaction(async (tx) => {
    const order = await tx.order.findFirst({
      where: { id: orderId, businessId: actor.businessId },
      select: { id: true, number: true, status: true, paymentStatus: true, payments: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
    if (!order) throw new NotFoundError("Order");
    const payment = order.payments[0];
    if (!payment) throw new DomainError("This order has no payment record.", "NO_PAYMENT");
    const problem = paymentOperationError(op as PaymentOperation, payment.status, order.status);
    if (problem) throw new DomainError(problem, "INVALID_PAYMENT_CHANGE");
    const to = paymentTarget(op as PaymentOperation);
    const now = new Date();
    const updated = await tx.order.updateMany({ where: { id: order.id, paymentStatus: payment.status }, data: { paymentStatus: to } });
    if (updated.count !== 1) throw new ConflictError("This payment was just changed by someone else. Reload and try again.");
    await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: to,
        ...(op === "collect" ? { collectedAt: now } : {}),
        ...(op === "remit" ? { remittedAt: now } : {}),
        ...(op === "reopen" ? { collectedAt: null } : {}),
        ...(reference ? { reference } : {}),
      },
    });
    await recordAudit(tx, actor, {
      action: `payment.${op}`,
      entityType: "Payment",
      entityId: payment.id,
      before: { status: payment.status },
      after: { status: to, orderNumber: order.number, reference: reference || null },
    });
    return { from: payment.status, to };
  });
}

export interface PaymentFilters {
  status?: string;
  q?: string;
  page?: number;
}

const STATUSES: PaymentStatus[] = ["COD_UNPAID", "COD_COLLECTION_PENDING", "COD_COLLECTED", "REMITTED", "FAILED_COLLECTION", "VOID"];

export async function listPayments(actor: StaffActor, filters: PaymentFilters) {
  assertCan(actor, "payments.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const status = STATUSES.includes(filters.status as PaymentStatus) ? (filters.status as PaymentStatus) : undefined;
  const q = filters.q?.trim();
  const where: Prisma.PaymentWhereInput = {
    order: { businessId: actor.businessId, ...(q ? { OR: [{ number: { contains: q, mode: "insensitive" } }, { contactName: { contains: q, mode: "insensitive" } }] } : {}) },
    ...(status ? { status } : {}),
  };
  const businessPayments = { order: { businessId: actor.businessId } };
  const [rows, total, sums] = await Promise.all([
    db.payment.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAYMENTS_PAGE_SIZE,
      take: PAYMENTS_PAGE_SIZE,
      include: { order: { select: { id: true, number: true, status: true, contactName: true, contactPhoneE164: true, currency: true, courierName: true } } },
    }),
    db.payment.count({ where }),
    db.payment.groupBy({ by: ["status"], where: businessPayments, _sum: { amountMinor: true }, _count: { _all: true } }),
  ]);
  const pii = can(actor, "customers.pii");
  const sum = (statuses: readonly PaymentStatus[]) => sums.filter((s) => statuses.includes(s.status)).reduce((n, s) => n + (s._sum.amountMinor ?? 0), 0);
  return {
    rows: rows.map((p) => ({ ...p, phoneDisplay: pii ? p.order.contactPhoneE164 : maskPhone(p.order.contactPhoneE164) })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / PAYMENTS_PAGE_SIZE)),
    summary: {
      /** Cash in the field: with the courier, or collected but not yet remitted. */
      outstandingMinor: sum(OUTSTANDING_PAYMENT),
      /** COD on orders that have not shipped (or were never marked shipped/collected). */
      unpaidMinor: sum(["COD_UNPAID"]),
      withCourierMinor: sum(["COD_COLLECTION_PENDING"]),
      collectedNotRemittedMinor: sum(["COD_COLLECTED"]),
      remittedMinor: sum(["REMITTED"]),
      failedMinor: sum(["FAILED_COLLECTION"]),
      counts: Object.fromEntries(sums.map((s) => [s.status, s._count._all])) as Partial<Record<PaymentStatus, number>>,
    },
  };
}
