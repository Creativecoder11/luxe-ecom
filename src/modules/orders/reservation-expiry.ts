import "server-only";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { DomainError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope } from "@/modules/identity/scope";
import { applyMovement, getDefaultWarehouseId, InsufficientStockError } from "@/modules/inventory/ledger";

/**
 * Reservation expiry (REQUIREMENTS_REVIEW, D-050). An unconfirmed order's ACTIVE reservations
 * become EXPIRED `reservationExpiryHours` after they were made, and their stock goes back to available, exactly
 * once (each reservation is moved ACTIVE → EXPIRED by a guarded update before its RELEASE
 * movement; a retry finds nothing ACTIVE and does nothing). The order is NOT cancelled (D-047): it
 * stays PENDING_CONFIRMATION with `reservationExpiredAt` set, and cannot be confirmed until staff
 * re-reserve its stock. Off by default; the owner switches it on in Settings.
 */
export async function expireReservations(businessId: string, now = new Date()) {
  const settings = await db.businessSettings.findUnique({ where: { businessId }, select: { reservationExpiryEnabled: true, reservationExpiryHours: true } });
  if (!settings?.reservationExpiryEnabled) return { skipped: "disabled" as const, expiredOrders: 0, releasedUnits: 0 };
  const cutoff = new Date(now.getTime() - settings.reservationExpiryHours * 3_600_000);
  const due = await db.order.findMany({
    // Measured from the reservation, not the order: re-reserved stock gets a full new period.
    where: { businessId, status: "PENDING_CONFIRMATION", reservationExpiredAt: null, reservations: { some: { status: "ACTIVE", createdAt: { lte: cutoff } } } },
    select: { id: true },
    orderBy: { placedAt: "asc" },
    take: 200,
  });
  let expiredOrders = 0;
  let releasedUnits = 0;
  for (const { id } of due) {
    const r = await db.$transaction(async (tx) => {
      // Lock the order: a staff confirmation racing this job either wins (and the order is no
      // longer pending) or waits and then sees the flag.
      const [row] = await tx.$queryRaw<{ status: string; reservationExpiredAt: Date | null; number: string }[]>`
        SELECT "status", "reservationExpiredAt", "number" FROM "orders" WHERE "id" = ${id} FOR UPDATE`;
      if (!row || row.status !== "PENDING_CONFIRMATION" || row.reservationExpiredAt) return null;
      const reservations = await tx.stockReservation.findMany({ where: { orderId: id, status: "ACTIVE", createdAt: { lte: cutoff } } });
      if (reservations.length === 0) return null;
      let units = 0;
      for (const res of reservations) {
        const moved = await tx.stockReservation.updateMany({ where: { id: res.id, status: "ACTIVE" }, data: { status: "EXPIRED", closedAt: now } });
        if (moved.count !== 1) continue; // already handled: never release twice
        await applyMovement(tx, {
          businessId,
          warehouseId: res.warehouseId,
          variantId: res.variantId,
          type: "RELEASE",
          onHandDelta: 0,
          reservedDelta: -res.quantity,
          sourceType: "Order",
          sourceId: id,
          reason: `Reservation expired after ${settings.reservationExpiryHours} h unconfirmed`,
          actor: { type: "SYSTEM", id: null },
        });
        units += res.quantity;
      }
      await tx.order.update({ where: { id }, data: { reservationExpiredAt: now } });
      await tx.orderNote.create({ data: { orderId: id, authorId: null, authorName: "System", body: `Stock reservation expired after ${settings.reservationExpiryHours} hours without confirmation; ${units} unit(s) went back to available. The order is not cancelled. Re-reserve stock before confirming.` } });
      await tx.auditLog.create({
        data: { businessId, actorType: "SYSTEM", actorId: null, action: "order.reservation_expired", entityType: "Order", entityId: id, reason: "reservation expiry job", after: { number: row.number, releasedUnits: units, reservations: reservations.length, hours: settings.reservationExpiryHours } },
      });
      return units;
    }, HEAVY_TRANSACTION);
    if (r !== null) {
      expiredOrders++;
      releasedUnits += r;
    }
  }
  return { skipped: null, expiredOrders, releasedUnits };
}

/**
 * Staff review of an expired order: reserve its stock again (all lines or nothing). Clears the
 * flag so the order can be confirmed. Fails with the short lines when stock is no longer there.
 */
export async function reReserveOrderStock(actor: StaffActor, orderId: string) {
  assertCan(actor, "orders.update");
  await assertOrderInScope(actor, orderId);
  return db.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ id: string; status: string; reservationExpiredAt: Date | null; number: string }[]>`
      SELECT "id", "status", "reservationExpiredAt", "number" FROM "orders" WHERE "id" = ${orderId} AND "businessId" = ${actor.businessId} FOR UPDATE`;
    if (!row) throw new NotFoundError("Order");
    if (!row.reservationExpiredAt) throw new DomainError("This order's reservation has not expired.", "NOT_EXPIRED");
    if (row.status !== "PENDING_CONFIRMATION") throw new DomainError("Only orders awaiting confirmation can be re-reserved.", "INVALID_STATUS");
    const warehouseId = await getDefaultWarehouseId(tx, actor.businessId);
    // Only the reservations of the latest expiry (same timestamp): earlier expired rows were already re-reserved.
    const lines = await tx.stockReservation.findMany({ where: { orderId, status: "EXPIRED", closedAt: row.reservationExpiredAt }, select: { variantId: true, quantity: true } });
    const short: string[] = [];
    for (const line of lines) {
      try {
        await applyMovement(tx, { businessId: actor.businessId, warehouseId, variantId: line.variantId, type: "RESERVE", onHandDelta: 0, reservedDelta: line.quantity, sourceType: "Order", sourceId: orderId, reason: "Re-reserved after expiry", actor: { type: "STAFF", id: actor.userId } });
        await tx.stockReservation.create({ data: { orderId, variantId: line.variantId, warehouseId, quantity: line.quantity } });
      } catch (error) {
        if (!(error instanceof InsufficientStockError)) throw error;
        const v = await tx.productVariant.findUnique({ where: { id: line.variantId }, select: { sku: true } });
        short.push(v?.sku ?? line.variantId);
      }
    }
    // All or nothing: the transaction rolls back every reservation made above.
    if (short.length) throw new DomainError(`Not enough stock to re-reserve: ${short.join(", ")}. Restock or edit the order with the customer.`, "INSUFFICIENT_STOCK");
    await tx.order.update({ where: { id: orderId }, data: { reservationExpiredAt: null } });
    await tx.orderNote.create({ data: { orderId, authorId: actor.userId, authorName: actor.name, body: "Stock re-reserved after the reservation expired." } });
    await recordAudit(tx, actor, { action: "order.stock_rereserved", entityType: "Order", entityId: orderId, after: { number: row.number, lines: lines.length } });
    return { lines: lines.length };
  }, HEAVY_TRANSACTION);
}
