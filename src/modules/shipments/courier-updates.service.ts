import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { DomainError } from "@/lib/errors";
import { logger } from "@/lib/logging/logger";
import type { CourierTrackingUpdate } from "@/integrations/courier";
import { courierCall } from "./provider-connection.service";
import { recordShipmentEventTx, type ShipmentActor } from "./shipment.service";
import { canShipmentTransition, WATCHED_SHIPMENT_STATUSES } from "./transitions";

export type CourierUpdateOutcome = "recorded" | "duplicate" | "no_change" | "not_allowed";

/**
 * Records one update the courier reported (poll or verified webhook) as a validated shipment event.
 * A status we do not know, or one the state machine does not allow from here, changes nothing.
 */
export async function applyCourierUpdate(businessId: string, shipmentId: string, adapterCode: string, update: CourierTrackingUpdate, source: "POLL" | "WEBHOOK"): Promise<CourierUpdateOutcome> {
  const to = update.status;
  if (!to) return "no_change";
  const shipment = await db.shipment.findFirst({
    where: { id: shipmentId, businessId, cancelledAt: null },
    select: {
      status: true,
      statusBeforeException: true,
      events: { orderBy: [{ recordedAt: "desc" }, { id: "desc" }], take: 50, select: { id: true, source: true, providerStatusRaw: true } },
    },
  });
  if (!shipment || shipment.status === "NOT_BOOKED" || shipment.status === to) return "no_change";
  if (update.snapshot) {
    // A snapshot repeats until the courier changes it: only a change of the courier's own status counts,
    // so a correction made by staff in between is not undone.
    const lastFromCourier = shipment.events.find((e) => (e.source === "POLL" || e.source === "WEBHOOK") && e.providerStatusRaw !== null);
    if (lastFromCourier?.providerStatusRaw === update.providerStatusRaw.slice(0, 200)) return "no_change";
  }
  const who: ShipmentActor = { kind: "system", businessId, label: `courier ${source.toLowerCase()}: ${adapterCode}` };
  const key = `${source.toLowerCase()}:${adapterCode}:${update.externalId}${update.snapshot ? `:${shipment.events[0]?.id ?? "first"}` : ""}`;
  const base = { occurredAt: update.occurredAt, location: update.location, providerStatusRaw: update.providerStatusRaw, source };
  // A courier can start a return without reporting the failed attempt first; our state machine needs both.
  const viaFailed = to === "RTO_INITIATED" && !canShipmentTransition(shipment.status, to, shipment.statusBeforeException) && canShipmentTransition(shipment.status, "FAILED", shipment.statusBeforeException);
  if (!viaFailed && !canShipmentTransition(shipment.status, to, shipment.statusBeforeException)) return "not_allowed";
  try {
    return await db.$transaction(async (tx): Promise<CourierUpdateOutcome> => {
      if (viaFailed) await recordShipmentEventTx(tx, who, shipmentId, { ...base, to: "FAILED", note: "The courier reported a return", dedupKey: `${key}:failed` });
      const result = await recordShipmentEventTx(tx, who, shipmentId, { ...base, to, dedupKey: key, exceptionKind: to === "EXCEPTION" ? (update.exceptionKind ?? "OTHER") : null });
      return result.duplicate ? "duplicate" : "recorded";
    }, HEAVY_TRANSACTION);
  } catch (error) {
    // The same event raced (poll and webhook, or two workers): the first one won.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return "duplicate";
    if (error instanceof DomainError && error.code !== "CONFLICT") return "not_allowed";
    throw error;
  }
}

const POLL_BATCH = 100;

export interface PollResult {
  skipped: boolean;
  checked: number;
  recorded: number;
  notAllowed: number;
  failed: number;
}

/**
 * Scheduled job: asks connected couriers for the status of parcels they hold. `skipped` when no courier
 * is connected (the normal state), in which case no network call is made. The oldest-updated parcels
 * come first; a rate-limited or failing courier is left for the next run after five failures in a row.
 */
export async function pollShipments(businessId: string): Promise<PollResult> {
  const result: PollResult = { skipped: true, checked: 0, recorded: 0, notAllowed: 0, failed: 0 };
  const providers = await db.courierProvider.findMany({ where: { businessId, adapter: { not: null }, apiStatus: { in: ["SANDBOX", "ACTIVE"] } }, select: { id: true, adapter: true, apiStatus: true } });
  for (const provider of providers) {
    const connected = courierCall(provider);
    if (!connected) continue;
    result.skipped = false;
    const shipments = await db.shipment.findMany({
      where: { businessId, providerId: provider.id, cancelledAt: null, backfilled: false, trackingCode: { not: null }, status: { in: [...WATCHED_SHIPMENT_STATUSES] } },
      // Rows are touched after each poll, so a batch larger than POLL_BATCH rotates.
      orderBy: { updatedAt: "asc" },
      take: POLL_BATCH,
      select: { id: true, trackingCode: true, consignmentId: true },
    });
    let failuresInARow = 0;
    for (const shipment of shipments) {
      if (!shipment.trackingCode) continue;
      if (failuresInARow >= 5) break;
      const tracked = await connected.adapter.track(shipment.trackingCode, connected.call, shipment.consignmentId);
      result.checked++;
      await db.shipment.updateMany({ where: { id: shipment.id }, data: { updatedAt: new Date() } });
      if (!tracked.ok) {
        result.failed++;
        failuresInARow++;
        continue;
      }
      failuresInARow = 0;
      try {
        for (const update of tracked.value) {
          const outcome = await applyCourierUpdate(businessId, shipment.id, connected.adapter.code, update, "POLL");
          if (outcome === "recorded") result.recorded++;
          if (outcome === "not_allowed") result.notAllowed++;
        }
      } catch (error) {
        result.failed++;
        logger.error({ shipmentId: shipment.id, adapter: connected.adapter.code, err: error instanceof Error ? error.name : "unknown" }, "courier.poll_failed");
      }
    }
  }
  return result;
}
