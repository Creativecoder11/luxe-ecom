import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope } from "@/modules/identity/scope";
import { BOOKING_RUNNING_MS, cancellationNote, cancellationPath, type CancellationPath } from "./cancellation.rules";
import { recordShipmentEventTx } from "./shipment.service";

const schema = z.object({
  reason: z.string().trim().min(3, "Give a reason").max(160),
  reference: z.string().trim().max(80).optional().default(""),
  /** Booked parcels only: the goods are in the warehouse now, so the return is recorded too. */
  goodsHere: z.string().optional().default("").transform((v) => v === "on"),
});

export interface CancellationOutcome {
  path: CancellationPath;
  orderId: string;
  returned: boolean;
}

/**
 * Staff cancelled a parcel with the courier (panel, phone or an approved request) and record it here.
 * Makes no network call; works for manual and API bookings. See cancellation.rules.ts for what happens.
 */
export async function recordCourierCancellation(actor: StaffActor, shipmentId: string, raw: unknown): Promise<CancellationOutcome> {
  assertCan(actor, "couriers.manage");
  const input = schema.parse(raw);
  const s = await db.shipment.findFirst({
    where: { id: shipmentId, businessId: actor.businessId },
    select: { id: true, orderId: true, status: true, statusBeforeException: true, trackingCode: true, createdAt: true, cancelledAt: true, provider: { select: { name: true } }, order: { select: { number: true } } },
  });
  if (!s) throw new NotFoundError("Shipment");
  await assertOrderInScope(actor, s.orderId);
  if (s.cancelledAt) throw new DomainError("This shipment is already cancelled.", "CANCELLED");
  const path = cancellationPath(s.status, s.statusBeforeException);
  if (!path) throw new DomainError("Only a parcel the courier has not picked up can be cancelled.", "INVALID_TRANSITION");
  const note = cancellationNote(s.provider.name, input.reason, input.reference);
  const facts = { orderNumber: s.order.number, provider: s.provider.name, trackingCode: s.trackingCode, reference: input.reference || null };

  if (path === "CLOSE_BOOKING") {
    // The API call itself, or the recording of its answer, may still be running in another request.
    if (Date.now() - s.createdAt.getTime() < BOOKING_RUNNING_MS) throw new DomainError("The booking may still be running. Wait two minutes and try again.", "BOOKING_RUNNING");
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${s.orderId} AND "businessId" = ${actor.businessId} FOR UPDATE`;
      const now = new Date();
      const closed = await tx.shipment.updateMany({ where: { id: s.id, businessId: actor.businessId, status: "NOT_BOOKED", cancelledAt: null, trackingCode: s.trackingCode }, data: { cancelledAt: now, cancelReason: note } });
      if (closed.count !== 1) throw new ConflictError("This booking was just changed by someone else. Reload and check.");
      const event = await tx.shipmentEvent.create({
        data: { shipmentId: s.id, fromStatus: "NOT_BOOKED", status: "NOT_BOOKED", note, occurredAt: now, source: "MANUAL", actorId: actor.userId, dedupKey: `courier-cancel:${s.id}` },
      });
      await recordAudit(tx, actor, { action: "shipment.courier_cancelled", entityType: "Shipment", entityId: s.id, reason: input.reason, before: { status: "NOT_BOOKED", cancelled: false }, after: { ...facts, status: "NOT_BOOKED", cancelled: true } });
      await tx.outboxEvent.create({
        data: { businessId: actor.businessId, type: "shipment.status_changed", payload: { shipmentId: s.id, orderId: s.orderId, number: s.order.number, from: "NOT_BOOKED", to: "NOT_BOOKED", cancelled: true }, idempotencyKey: `shipment.status_changed:${event.id}` },
      });
    }, HEAVY_TRANSACTION);
    return { path, orderId: s.orderId, returned: false };
  }

  try {
    await db.$transaction(async (tx) => {
      const who = { kind: "staff", actor } as const;
      const now = new Date();
      // Guarded inside: the event fails when the shipment moved (for example, was picked up) meanwhile.
      const still = await tx.shipment.findFirst({ where: { id: s.id, status: s.status, statusBeforeException: s.statusBeforeException, cancelledAt: null }, select: { id: true } });
      if (!still) throw new ConflictError("This shipment was just updated by someone else. Reload and check.");
      const failed = await recordShipmentEventTx(tx, who, s.id, { to: "FAILED", occurredAt: now, note, source: "MANUAL", dedupKey: `courier-cancel:${s.id}` });
      if (failed.duplicate) throw new ConflictError("This cancellation was already recorded.");
      if (input.goodsHere) {
        await recordShipmentEventTx(tx, who, s.id, { to: "RETURNED_TO_ORIGIN", occurredAt: now, note: "Cancelled before pick-up; the parcel is in our warehouse", source: "MANUAL", dedupKey: `courier-cancel-return:${s.id}` });
      }
      await recordAudit(tx, actor, { action: "shipment.courier_cancelled", entityType: "Shipment", entityId: s.id, reason: input.reason, before: { status: s.status }, after: { ...facts, status: input.goodsHere ? "RETURNED_TO_ORIGIN" : "FAILED" } });
    }, HEAVY_TRANSACTION);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("This cancellation was just recorded by someone else. Reload and check.");
    throw error;
  }
  return { path, orderId: s.orderId, returned: input.goodsHere };
}
