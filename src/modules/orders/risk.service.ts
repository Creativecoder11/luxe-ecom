import "server-only";
import { z } from "zod";
import type { OrderStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { ConflictError, DomainError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope } from "@/modules/identity/scope";
import { assessOrderRisk } from "./risk-rules";

const OPEN_STATUSES: OrderStatus[] = ["PENDING_CONFIRMATION", "CONFIRMED", "PROCESSING", "PACKED", "SHIPPED", "OUT_FOR_DELIVERY"];

/** The order's flags, newest first. `available` is false until the Gate 7–10 migration is applied. */
export async function listOrderRiskFlags(actor: StaffActor, orderId: string) {
  assertCan(actor, "orders.view");
  await assertOrderInScope(actor, orderId);
  const flags = await orIfTableMissing(
    (client) => client.orderRiskFlag.findMany({ where: { orderId, businessId: actor.businessId }, orderBy: [{ status: "asc" }, { createdAt: "desc" }], select: { id: true, kind: true, note: true, status: true, resolvedAt: true, createdAt: true } }),
    null,
  );
  return { available: flags !== null, flags: flags ?? [] };
}

/**
 * Explicit "Check risk" on the order page: compares the order with the shop's own records for the same
 * phone number and opens a flag per finding. A kind staff already cleared or confirmed stays decided.
 * The order itself is never changed.
 */
export async function checkOrderRisk(actor: StaffActor, orderId: string) {
  assertCan(actor, "orders.update");
  await assertOrderInScope(actor, orderId);
  const order = await db.order.findFirst({ where: { id: orderId, businessId: actor.businessId }, select: { id: true, number: true, contactPhoneE164: true, totalMinor: true, paymentMethod: true } });
  if (!order) throw new NotFoundError("Order");
  const others = { businessId: actor.businessId, contactPhoneE164: order.contactPhoneE164, id: { not: order.id } };
  const [cancelledOrders, failedDeliveries, otherOpenOrders, delivered, settings] = await Promise.all([
    db.order.count({ where: { ...others, status: "CANCELLED" } }),
    // Counted from the history, so a failed delivery still counts after the parcel came back.
    db.order.count({ where: { ...others, history: { some: { toStatus: "DELIVERY_FAILED" } } } }),
    db.order.count({ where: { ...others, status: { in: OPEN_STATUSES } } }),
    db.order.aggregate({ where: { ...others, status: "DELIVERED" }, _count: { _all: true }, _sum: { totalMinor: true } }),
    db.businessSettings.findUniqueOrThrow({ where: { businessId: actor.businessId }, select: { codMaxOrderMinor: true } }),
  ]);
  const findings = assessOrderRisk({
    totalMinor: order.totalMinor,
    cashOnDelivery: order.paymentMethod === "COD",
    codMaxOrderMinor: settings.codMaxOrderMinor,
    cancelledOrders,
    failedDeliveries,
    otherOpenOrders,
    deliveredOrders: delivered._count._all,
    deliveredTotalMinor: delivered._sum.totalMinor ?? 0,
  });
  await db.$transaction(async (tx) => {
    if (findings.length) {
      await tx.orderRiskFlag.createMany({ data: findings.map((f) => ({ businessId: actor.businessId, orderId: order.id, kind: f.kind, note: f.note })), skipDuplicates: true });
      for (const f of findings) await tx.orderRiskFlag.updateMany({ where: { orderId: order.id, kind: f.kind, status: "OPEN" }, data: { note: f.note } });
    }
    await recordAudit(tx, actor, { action: "order.risk_checked", entityType: "Order", entityId: order.id, after: { number: order.number, findings: findings.map((f) => f.kind) } });
  });
  return findings.length;
}

const flagSchema = z.object({ note: z.string().trim().min(3, "Say what looks wrong").max(500) });

/** Manual flag. One per order: flagging again reopens it with the new note. */
export async function flagOrder(actor: StaffActor, orderId: string, raw: unknown) {
  assertCan(actor, "orders.update");
  const { note } = flagSchema.parse(raw);
  await assertOrderInScope(actor, orderId);
  await db.$transaction(async (tx) => {
    const order = await tx.order.findFirst({ where: { id: orderId, businessId: actor.businessId }, select: { id: true } });
    if (!order) throw new NotFoundError("Order");
    const key = { orderId_kind: { orderId, kind: "MANUAL" } };
    const before = await tx.orderRiskFlag.findUnique({ where: key, select: { status: true, note: true } });
    if (before?.status === "OPEN") throw new DomainError("This order is already flagged. Clear or confirm that flag first.", "ALREADY_FLAGGED");
    const flag = await tx.orderRiskFlag.upsert({
      where: key,
      create: { businessId: actor.businessId, orderId, kind: "MANUAL", note },
      update: { note, status: "OPEN", resolvedAt: null, resolvedById: null },
    });
    await recordAudit(tx, actor, { action: "order.risk_flagged", entityType: "Order", entityId: orderId, before: before ?? undefined, after: { flagId: flag.id, note } });
  });
}

const resolveSchema = z.object({
  status: z.enum(["CLEARED", "CONFIRMED"]),
  note: z.string().trim().min(3, "Say what you checked").max(500),
});

/** Clears (no problem) or confirms (real problem) an open flag. The order itself is not changed. */
export async function resolveRiskFlag(actor: StaffActor, orderId: string, flagId: string, raw: unknown) {
  assertCan(actor, "orders.assign");
  const input = resolveSchema.parse(raw);
  await assertOrderInScope(actor, orderId);
  await db.$transaction(async (tx) => {
    const flag = await tx.orderRiskFlag.findFirst({ where: { id: flagId, orderId, businessId: actor.businessId }, select: { id: true, orderId: true, kind: true, note: true, status: true } });
    if (!flag) throw new NotFoundError("Risk flag");
    const updated = await tx.orderRiskFlag.updateMany({
      where: { id: flag.id, status: "OPEN" },
      data: {
        status: input.status,
        resolvedById: actor.userId,
        resolvedAt: new Date(),
        note: [flag.note, `${input.status === "CLEARED" ? "Cleared" : "Confirmed"} by ${actor.name}: ${input.note}`].filter(Boolean).join("\n"),
      },
    });
    if (updated.count !== 1) throw new ConflictError("This flag was already resolved. Reload and try again.");
    await recordAudit(tx, actor, { action: input.status === "CLEARED" ? "order.risk_cleared" : "order.risk_confirmed", entityType: "Order", entityId: flag.orderId, before: { status: flag.status }, after: { flagId: flag.id, kind: flag.kind, status: input.status }, reason: input.note });
  });
}
