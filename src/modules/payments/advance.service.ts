import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { formatMoney, parseMajorToMinor } from "@/lib/money";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope } from "@/modules/identity/scope";
import { ADVANCE_METHODS, advanceBlockedReason, maxAdvanceMinor, readAdvanceConfig, type AdvanceConfig } from "./advance.rules";

type Tx = Prisma.TransactionClient;

export function advanceConfig(): AdvanceConfig {
  return readAdvanceConfig(process.env);
}

async function loadOrder(tx: Tx, businessId: string, orderId: string) {
  // Serializes with booking and online payments of the same order, so the COD amount is never stale.
  await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} AND "businessId" = ${businessId} FOR UPDATE`;
  const order = await tx.order.findFirst({
    where: { id: orderId, businessId },
    select: {
      id: true, number: true, status: true, paymentMethod: true, paymentStatus: true, totalMinor: true, currency: true,
      payments: { orderBy: { createdAt: "desc" }, select: { id: true, method: true, status: true, amountMinor: true, createdAt: true } },
      shipments: { where: { cancelledAt: null }, take: 1, select: { id: true } },
    },
  });
  if (!order) throw new NotFoundError("Order");
  return { ...order, hasLiveShipment: order.shipments.length > 0 };
}

const recordSchema = z.object({
  amount: z.string().trim().min(1, "Enter the amount"),
  method: z.enum(ADVANCE_METHODS, "Choose how it was paid"),
  reference: z.string().trim().max(120).optional().default(""),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/, "Please reload the page and try again"),
});

/** Records an advance and lowers what the courier collects by the same amount. Re-sending the same key changes nothing. */
export async function recordAdvance(actor: StaffActor, orderId: string, raw: unknown): Promise<{ existing: boolean }> {
  // D-074: Store admins and Order agents take advances (payments.advance); taking one back stays with payments.record.
  assertCan(actor, "payments.advance");
  const input = recordSchema.parse(raw);
  await assertOrderInScope(actor, orderId);
  const amountMinor = parseMajorToMinor(input.amount);
  if (amountMinor === null || amountMinor < 1) throw new ValidationError("Enter the amount received.", { amount: "Enter an amount like 500 or 500.50" });
  if (input.method === "BANK" && !input.reference) throw new ValidationError("Enter the transfer reference.", { reference: "Enter the transfer reference" });
  const paymentId = `adv_${createHash("sha256").update(`${orderId}:${input.idempotencyKey}`).digest("hex").slice(0, 28)}`;
  try {
    return await db.$transaction(async (tx) => {
      const order = await loadOrder(tx, actor.businessId, orderId);
      if (order.payments.some((p) => p.id === paymentId)) return { existing: true };
      const config = advanceConfig();
      const blocked = advanceBlockedReason(order, config);
      if (blocked) throw new DomainError(blocked, "ADVANCE_NOT_ALLOWED");
      const max = maxAdvanceMinor(order, config);
      if (amountMinor > max) throw new ValidationError(`At most ${formatMoney(max, order.currency)} can be taken in advance.`, { amount: `At most ${formatMoney(max, order.currency)}` });
      const cod = order.payments[0]!;
      const oldest = order.payments.at(-1)!;
      const lowered = await tx.payment.updateMany({ where: { id: cod.id, status: "COD_UNPAID", amountMinor: cod.amountMinor }, data: { amountMinor: cod.amountMinor - amountMinor } });
      if (lowered.count !== 1) throw new ConflictError("This payment was just changed by someone else. Reload and try again.");
      // Dated before the others, so the COD payment stays the order's current one (same rule as online attempts).
      const payment = await tx.payment.create({
        data: { id: paymentId, orderId: order.id, method: input.method, status: "PAID", amountMinor, collectedAt: new Date(), reference: input.reference || null, createdAt: new Date(oldest.createdAt.getTime() - 1000) },
      });
      await recordAudit(tx, actor, {
        action: "payment.advance_recorded",
        entityType: "Payment",
        entityId: payment.id,
        before: { codAmountMinor: cod.amountMinor },
        after: { orderNumber: order.number, amountMinor, method: input.method, reference: input.reference || null, codAmountMinor: cod.amountMinor - amountMinor },
      });
      await tx.outboxEvent.create({
        data: { businessId: actor.businessId, type: "payment.received", payload: { orderId: order.id, paymentId: payment.id, amountMinor, currency: order.currency }, idempotencyKey: `payment.received:${payment.id}` },
      });
      return { existing: false };
    }, HEAVY_TRANSACTION);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { existing: true };
    throw error;
  }
}

const voidSchema = z.object({ paymentId: z.string().min(1), reason: z.string().trim().min(3, "Give a reason").max(200) });

/** Takes back an advance recorded by mistake: the amount is collected on delivery again. Money that was really received is refunded instead. */
export async function voidAdvance(actor: StaffActor, orderId: string, raw: unknown): Promise<void> {
  assertCan(actor, "payments.record");
  const input = voidSchema.parse(raw);
  await assertOrderInScope(actor, orderId);
  const refunded = { paymentId: input.paymentId, status: { in: ["PENDING" as const, "SUCCEEDED" as const] } };
  const refunds = await orIfTableMissing((client) => client.refund.count({ where: refunded }), null);
  const assertNoRefund = (count: number | null) => {
    if (count) throw new DomainError("This advance has a refund, so it cannot be taken back.", "HAS_REFUND");
  };
  assertNoRefund(refunds);
  await db.$transaction(async (tx) => {
    const order = await loadOrder(tx, actor.businessId, orderId);
    // Again under the order's lock: a refund may have been started in between.
    if (refunds !== null) assertNoRefund(await tx.refund.count({ where: refunded }));
    const advance = order.payments.find((p) => p.id === input.paymentId && p.id.startsWith("adv_"));
    if (!advance) throw new NotFoundError("Advance payment");
    const cod = order.payments[0]!;
    if (advance.status !== "PAID" || order.hasLiveShipment || cod.method !== "COD" || cod.status !== "COD_UNPAID") throw new DomainError("This advance can no longer be taken back. Refund it instead.", "NOT_VOIDABLE");
    const voided = await tx.payment.updateMany({ where: { id: advance.id, status: "PAID" }, data: { status: "VOID" } });
    const raised = await tx.payment.updateMany({ where: { id: cod.id, status: "COD_UNPAID", amountMinor: cod.amountMinor }, data: { amountMinor: cod.amountMinor + advance.amountMinor } });
    if (voided.count !== 1 || raised.count !== 1) throw new ConflictError("This payment was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "payment.advance_voided", entityType: "Payment", entityId: advance.id, before: { status: "PAID", amountMinor: advance.amountMinor }, after: { status: "VOID", orderNumber: order.number, codAmountMinor: cod.amountMinor + advance.amountMinor }, reason: input.reason });
  }, HEAVY_TRANSACTION);
}
