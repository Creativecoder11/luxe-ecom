import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logging/logger";
import { effectiveApiStatus, getCourierAdapter, type CourierBooking, type CourierBookingRequest, type CourierCancelKind } from "@/integrations/courier";
import { CANCEL_NOT_SUPPORTED } from "@/integrations/courier/types";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope } from "@/modules/identity/scope";
import { courierCall } from "./provider-connection.service";
import { bookShipmentTx, recordShipmentEventTx } from "./shipment.service";
import { canShipmentTransition } from "./transitions";

export { pollShipments } from "./courier-updates.service";

type Tx = Prisma.TransactionClient;

/**
 * Booking through a courier's API. The network call happens outside any transaction, so a durable
 * marker is committed first: a NOT_BOOKED shipment, which the database allows once per order
 * (shipments_one_live_per_order). While it exists nobody can book the order again, by API or by hand.
 *
 *   marker → API call → rejected:  marker cancelled, staff may try again
 *                     → booked:    tracking saved on the marker, then marker replaced by the real
 *                                  shipment (bookShipmentTx) in one transaction
 *                     → unclear:   marker stays; staff check the courier's panel and say what happened
 *
 * If the courier booked but the second step failed, the marker keeps the tracking code; booking again
 * only finishes the record and never calls the courier.
 */

/** Connected couriers for the order page. Empty when none is connected (the normal state). */
export async function listApiBookableProviders(actor: StaffActor): Promise<{ id: string; name: string; sandbox: boolean }[]> {
  assertCan(actor, "couriers.manage");
  const rows = await db.courierProvider.findMany({
    where: { businessId: actor.businessId, active: true, manualEnabled: true, adapter: { not: null }, apiStatus: { in: ["SANDBOX", "ACTIVE"] } },
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, adapter: true, apiStatus: true },
  });
  return rows.filter((p) => courierCall(p) !== null).map((p) => ({ id: p.id, name: p.name, sandbox: p.apiStatus === "SANDBOX" }));
}

const bookSchema = z.object({
  providerId: z.string().trim().min(1, "Choose a courier"),
  note: z.string().trim().max(200).optional().default(""),
});

/** Cancel reason of a marker whose booking was recorded as a real shipment. */
const MARKER_REPLACED = "Replaced by the recorded booking";

interface Marker {
  id: string;
  providerId: string;
  trackingCode: string | null;
  consignmentId: string | null;
  chargeMinor: number | null;
  codAmountMinor: number;
  provider: { name: string };
}

const MARKER_SELECT = { id: true, providerId: true, trackingCode: true, consignmentId: true, chargeMinor: true, codAmountMinor: true, provider: { select: { name: true } } } as const;

export interface ApiBookingOutcome {
  shipmentId: string;
  trackingCode: string;
  /** True when an earlier API booking was only recorded now; the courier was not called again. */
  finishedEarlier: boolean;
}

async function lockOrder(tx: Tx, businessId: string, orderId: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "orders" WHERE "id" = ${orderId} AND "businessId" = ${businessId} FOR UPDATE`;
  if (rows.length === 0) throw new NotFoundError("Order");
}

/** Replaces the marker with the real shipment in one transaction. */
async function recordBooking(actor: StaffActor, orderId: string, marker: Marker, booking: { trackingCode: string; consignmentId: string | null; chargeMinor: number | null }, how: string) {
  return db.$transaction(async (tx) => {
    await lockOrder(tx, actor.businessId, orderId);
    const closed = await tx.shipment.updateMany({ where: { id: marker.id, status: "NOT_BOOKED", cancelledAt: null }, data: { cancelledAt: new Date(), cancelReason: MARKER_REPLACED } });
    if (closed.count !== 1) throw new ConflictError("This booking was just recorded or closed by someone else. Reload and check.");
    const { shipment } = await bookShipmentTx(tx, actor, orderId, {
      providerId: marker.providerId,
      trackingCode: booking.trackingCode,
      consignmentId: booking.consignmentId,
      // What the courier was told to collect, even if the order was paid online in the meantime.
      codAmountMinor: marker.codAmountMinor,
      chargeMinor: booking.chargeMinor,
      note: how,
    });
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { paymentStatus: true } });
    if (order.paymentStatus === "PAID" && marker.codAmountMinor > 0) {
      await tx.trackingException.createMany({ data: [{ shipmentId: shipment.id, kind: "OTHER", note: "The order was paid online while it was being booked with cash on delivery. Set the COD to 0 with the courier.", openedById: actor.userId }], skipDuplicates: true });
    }
    await recordAudit(tx, actor, { action: "shipment.api_booking_recorded", entityType: "Shipment", entityId: shipment.id, after: { markerId: marker.id, provider: marker.provider.name, trackingCode: booking.trackingCode, consignmentId: booking.consignmentId, how } });
    return shipment;
  }, HEAVY_TRANSACTION);
}

async function closeMarker(actor: StaffActor, markerId: string, reason: string, action: string) {
  await db.$transaction(async (tx) => {
    const closed = await tx.shipment.updateMany({ where: { id: markerId, businessId: actor.businessId, status: "NOT_BOOKED", cancelledAt: null }, data: { cancelledAt: new Date(), cancelReason: reason.slice(0, 300) } });
    if (closed.count !== 1) throw new ConflictError("This booking was just changed by someone else. Reload and check.");
    await recordAudit(tx, actor, { action, entityType: "Shipment", entityId: markerId, reason: reason.slice(0, 300) });
  });
}

export async function bookShipmentViaApi(actor: StaffActor, orderId: string, raw: unknown): Promise<ApiBookingOutcome> {
  assertCan(actor, "couriers.manage");
  const input = bookSchema.parse(raw);
  await assertOrderInScope(actor, orderId);

  const provider = await db.courierProvider.findFirst({ where: { id: input.providerId, businessId: actor.businessId } });
  if (!provider) throw new ValidationError("Choose a courier.", { providerId: "Choose a courier" });

  // 1. An unfinished API booking is finished (tracking known) or must be resolved (outcome unknown) first.
  const live = await db.shipment.findFirst({ where: { orderId, businessId: actor.businessId, cancelledAt: null }, select: { ...MARKER_SELECT, status: true } });
  if (live) {
    if (live.status !== "NOT_BOOKED") throw new DomainError("This order already has a shipment.", "ALREADY_BOOKED");
    if (!live.trackingCode) throw new DomainError(`A booking with ${live.provider.name} was already started and its result is not known. Open the shipment and say whether the courier has the parcel.`, "BOOKING_UNRESOLVED");
    const shipment = await recordBooking(actor, orderId, live, { trackingCode: live.trackingCode, consignmentId: live.consignmentId, chargeMinor: live.chargeMinor }, `Booked by ${live.provider.name} API`);
    return { shipmentId: shipment.id, trackingCode: live.trackingCode, finishedEarlier: true };
  }

  const connected = courierCall(provider);
  if (!connected) throw new DomainError(`${provider.name} is not connected. Book it manually.`, "UNCONFIGURED");
  if (!provider.active || !provider.manualEnabled) throw new ValidationError(`${provider.name} is turned off. Choose another courier.`, { providerId: "This courier is turned off" });

  // 2. The durable marker.
  const started = await startBooking(actor, orderId, provider);

  // 3. The call, outside any transaction.
  let result: Awaited<ReturnType<typeof connected.adapter.book>>;
  try {
    result = await connected.adapter.book({ ...started.request, note: input.note || undefined }, connected.call);
  } catch (error) {
    logger.error({ markerId: started.marker.id, adapter: connected.adapter.code, err: error instanceof Error ? error.name : "unknown" }, "courier.book_threw");
    result = { ok: false, reason: "FAILED", detail: "Unexpected error.", ambiguous: true };
  }
  if (!result.ok) {
    const detail = result.detail ?? "The courier did not accept the booking.";
    if (result.reason === "UNCONFIGURED" || result.ambiguous === false) {
      await closeMarker(actor, started.marker.id, `Rejected: ${detail}`, "shipment.api_booking_rejected");
      throw new DomainError(`${provider.name} did not accept the booking: ${detail} Nothing was booked.`, "BOOKING_REJECTED");
    }
    await db.$transaction((tx) => recordAudit(tx, actor, { action: "shipment.api_booking_unclear", entityType: "Shipment", entityId: started.marker.id, reason: detail }));
    throw new DomainError(`${provider.name} gave no clear answer (${detail}) and may have booked the parcel. Do not book again: check the courier's panel, then open the shipment and say what happened.`, "BOOKING_UNCLEAR");
  }

  // 4. Keep the courier's answer before anything else can fail.
  const booking: CourierBooking = result.value;
  const saved = { trackingCode: booking.trackingCode.slice(0, 80), consignmentId: booking.consignmentId?.slice(0, 80) ?? null, chargeMinor: booking.chargeMinor ?? null };
  try {
    await db.shipment.updateMany({ where: { id: started.marker.id, status: "NOT_BOOKED" }, data: saved });
    const shipment = await recordBooking(actor, orderId, started.marker, saved, `Booked by ${provider.name} API`);
    return { shipmentId: shipment.id, trackingCode: saved.trackingCode, finishedEarlier: false };
  } catch (error) {
    logger.error({ markerId: started.marker.id, orderId, adapter: connected.adapter.code, trackingCode: saved.trackingCode, err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "courier.booked_but_not_recorded");
    const why = error instanceof DomainError ? ` (${error.message})` : "";
    throw new DomainError(`${provider.name} booked the parcel with tracking code ${saved.trackingCode}, but it could not be recorded here${why}. Do not book it again with the courier. Open the shipment to finish recording it.`, "BOOKED_NOT_RECORDED");
  }
}

async function startBooking(actor: StaffActor, orderId: string, provider: { id: string; name: string }): Promise<{ marker: Marker; request: CourierBookingRequest }> {
  try {
    return await db.$transaction(async (tx) => {
      await lockOrder(tx, actor.businessId, orderId);
      const order = await tx.order.findFirstOrThrow({
        where: { id: orderId, businessId: actor.businessId },
        select: {
          number: true, status: true, currency: true, totalMinor: true, contactName: true, contactPhoneE164: true, shippingAddress: true,
          payments: { orderBy: { createdAt: "desc" }, take: 1, select: { status: true, amountMinor: true } },
          items: { select: { quantity: true } },
          _count: { select: { shipments: true } },
        },
      });
      if (order.status !== "PACKED") throw new DomainError("Only packed orders can be booked with a courier.", "INVALID_TRANSITION");
      if (order.currency !== "BDT") throw new DomainError("Courier APIs take taka only. Book this order manually.", "CURRENCY");
      if (await tx.shipment.findFirst({ where: { orderId, cancelledAt: null }, select: { id: true } })) throw new DomainError("This order already has a shipment.", "ALREADY_BOOKED");
      const payment = order.payments[0];
      const codAmountMinor = payment && (payment.status === "COD_UNPAID" || payment.status === "COD_COLLECTION_PENDING") ? payment.amountMinor : 0;
      const marker = await tx.shipment.create({
        data: { businessId: actor.businessId, orderId, providerId: provider.id, status: "NOT_BOOKED", currency: order.currency, codAmountMinor, bookedById: actor.userId },
        select: MARKER_SELECT,
      });
      await recordAudit(tx, actor, { action: "shipment.api_booking_started", entityType: "Shipment", entityId: marker.id, after: { orderNumber: order.number, provider: provider.name, codAmountMinor } });
      const a = order.shippingAddress as { recipientName?: string; phone?: string; addressLine?: string; area?: string | null; upazila?: string; districtName?: string };
      // A courier rejects a repeated merchant reference, so each attempt after the first is numbered.
      const attempt = order._count.shipments + 1;
      return {
        marker,
        request: {
          orderNumber: attempt === 1 ? order.number : `${order.number}-${attempt}`,
          recipientName: a.recipientName ?? order.contactName,
          recipientPhoneE164: a.phone ?? order.contactPhoneE164,
          address: [a.addressLine, a.area, a.upazila, a.districtName].filter(Boolean).join(", "),
          districtName: a.districtName,
          upazila: a.upazila,
          area: a.area ?? undefined,
          codAmountMinor,
          declaredValueMinor: order.totalMinor,
          itemCount: order.items.reduce((n, i) => n + i.quantity, 0),
        },
      };
    }, HEAVY_TRANSACTION);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("This order is being booked by someone else. Reload and check.");
    throw error;
  }
}

const resolveSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("booked"), trackingCode: z.string().trim().min(2, "Enter the tracking code").max(80), consignmentId: z.string().trim().max(80).optional().default("") }),
  z.object({ outcome: z.literal("not_booked"), reason: z.string().trim().min(3, "Say how you checked").max(200) }),
]);

/** Staff say what really happened to an API booking with an unknown result. Makes no network call. */
export async function resolveApiBooking(actor: StaffActor, shipmentId: string, raw: unknown) {
  assertCan(actor, "couriers.manage");
  const input = resolveSchema.parse(raw);
  const marker = await db.shipment.findFirst({ where: { id: shipmentId, businessId: actor.businessId, status: "NOT_BOOKED", cancelledAt: null }, select: { ...MARKER_SELECT, orderId: true, createdAt: true } });
  if (!marker) throw new NotFoundError("Unfinished booking");
  await assertOrderInScope(actor, marker.orderId);
  // The call itself may still be running in another request.
  if (!marker.trackingCode && Date.now() - marker.createdAt.getTime() < 2 * 60_000) throw new DomainError("The booking may still be running. Wait two minutes and try again.", "BOOKING_RUNNING");
  if (input.outcome === "booked") {
    const same = marker.trackingCode === input.trackingCode;
    const shipment = await recordBooking(actor, marker.orderId, marker, { trackingCode: input.trackingCode, consignmentId: input.consignmentId || (same ? marker.consignmentId : null), chargeMinor: marker.chargeMinor }, `Booked by ${marker.provider.name} API, confirmed by staff`);
    return { shipmentId: shipment.id };
  }
  // A cancelled order can no longer be shipped, so its marker may be closed once staff cancelled with the courier.
  const orderCancelled = (await db.order.findUniqueOrThrow({ where: { id: marker.orderId }, select: { status: true } })).status === "CANCELLED";
  if (marker.trackingCode && !orderCancelled) throw new DomainError(`${marker.provider.name} confirmed this booking (${marker.trackingCode}). Finish recording it, or cancel it with the courier and record the cancellation.`, "BOOKED_AT_COURIER");
  await closeMarker(actor, marker.id, `Not booked: ${input.reason}`, "shipment.api_booking_not_booked");
  return { shipmentId: null };
}

export interface ShipmentApiState {
  /** False for couriers without an adapter: booked by hand only. */
  hasAdapter: boolean;
  status: "UNCONFIGURED" | "SANDBOX" | "ACTIVE" | "DISABLED";
  reason: string | null;
  missingEnv: string[];
  verifiedAt: Date | null;
  lastCheckAt: Date | null;
  lastCheckError: string | null;
  /** Set only while the courier can really be asked. */
  cancelKind: Exclude<CourierCancelKind, "NONE"> | null;
  cancelNote: string;
}

/** The API connection of this shipment's courier and what its API can cancel. Makes no network call. */
export async function getShipmentApiState(actor: StaffActor, shipmentId: string): Promise<ShipmentApiState> {
  assertCan(actor, "couriers.view");
  const s = await db.shipment.findFirst({
    where: { id: shipmentId, businessId: actor.businessId },
    select: { orderId: true, provider: { select: { adapter: true, apiStatus: true, verifiedAt: true, lastCheckAt: true, lastCheckError: true } } },
  });
  if (!s) throw new NotFoundError("Shipment");
  await assertOrderInScope(actor, s.orderId);
  const { provider } = s;
  const adapter = getCourierAdapter(provider.adapter);
  const state = adapter?.state();
  const connected = courierCall(provider);
  return {
    hasAdapter: adapter !== null,
    status: effectiveApiStatus(provider),
    reason: !adapter ? "No API integration. Manual booking only." : state?.state === "UNCONFIGURED" ? state.reason : connected ? null : "The connection is not switched on.",
    missingEnv: state?.state === "UNCONFIGURED" ? state.missingEnv : [],
    verifiedAt: provider.verifiedAt,
    lastCheckAt: provider.lastCheckAt,
    lastCheckError: provider.lastCheckError,
    cancelKind: connected?.adapter.canCancel && connected.adapter.cancelKind !== "NONE" ? connected.adapter.cancelKind : null,
    cancelNote: adapter?.cancelNote ?? CANCEL_NOT_SUPPORTED,
  };
}

export interface ApiBookingAttempt {
  id: string;
  courier: string;
  startedAt: Date;
  trackingCode: string | null;
  /** OPEN: result unknown, or booked but not recorded here. CLOSED: nothing is booked. */
  state: "OPEN" | "CLOSED";
  note: string | null;
}

/** API booking attempts of one order that did not become a shipment (the recorded ones are shipments). */
export async function listApiBookingAttempts(actor: StaffActor, orderId: string): Promise<ApiBookingAttempt[]> {
  assertCan(actor, "couriers.view");
  await assertOrderInScope(actor, orderId);
  const rows = await db.shipment.findMany({
    where: { orderId, businessId: actor.businessId, status: "NOT_BOOKED", backfilled: false },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { id: true, createdAt: true, trackingCode: true, cancelledAt: true, cancelReason: true, provider: { select: { name: true } } },
  });
  return rows
    .filter((r) => r.cancelReason !== MARKER_REPLACED)
    .map((r) => ({ id: r.id, courier: r.provider.name, startedAt: r.createdAt, trackingCode: r.trackingCode, state: r.cancelledAt ? "CLOSED" : "OPEN", note: r.cancelReason }));
}

const cancelSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(160) });

/**
 * Asks the courier to cancel a parcel (or, where that is all its API has, to return it). Our order is not
 * cancelled or restocked: the shipment goes to EXCEPTION for staff, who record the courier's final answer
 * (recordCourierCancellation) and decide what happens to the goods.
 */
export async function cancelShipmentViaApi(actor: StaffActor, shipmentId: string, raw: unknown): Promise<{ courier: string; kind: CourierCancelKind }> {
  assertCan(actor, "couriers.manage");
  const { reason } = cancelSchema.parse(raw);
  const s = await db.shipment.findFirst({ where: { id: shipmentId, businessId: actor.businessId, cancelledAt: null }, include: { provider: true } });
  if (!s) throw new NotFoundError("Shipment");
  await assertOrderInScope(actor, s.orderId);
  if (s.status !== "BOOKED" || !s.trackingCode) throw new DomainError("Only a parcel the courier has not picked up can be cancelled.", "INVALID_TRANSITION");
  if (!canShipmentTransition(s.status, "EXCEPTION", s.statusBeforeException)) throw new DomainError("This shipment can no longer be cancelled.", "INVALID_TRANSITION");
  const connected = courierCall(s.provider);
  if (!connected) throw new DomainError(`${s.provider.name} is not connected. Cancel it in the courier's panel.`, "UNCONFIGURED");
  const kind = connected.adapter.cancelKind;
  if (!connected.adapter.canCancel || kind === "NONE") throw new DomainError(connected.adapter.cancelNote, "NOT_SUPPORTED");
  const result = await connected.adapter.cancel(s.trackingCode, connected.call, reason);
  if (!result.ok) throw new DomainError(`${s.provider.name} did not confirm the ${kind === "RETURN_REQUEST" ? "return request" : "cancellation"}: ${result.detail ?? "no answer."} Check the courier's panel.`, "CANCEL_FAILED");
  await db.$transaction(async (tx) => {
    await recordShipmentEventTx(tx, { kind: "staff", actor }, s.id, {
      to: "EXCEPTION",
      exceptionKind: "OTHER",
      occurredAt: new Date(),
      note: kind === "RETURN_REQUEST" ? `Return requested from ${s.provider.name} (waiting for its approval): ${reason}` : `Cancelled with ${s.provider.name}: ${reason}`,
      source: "MANUAL",
      dedupKey: `api-cancel:${s.id}`,
    });
    await recordAudit(tx, actor, { action: kind === "RETURN_REQUEST" ? "shipment.api_return_requested" : "shipment.api_cancelled", entityType: "Shipment", entityId: s.id, reason, after: { provider: s.provider.name, trackingCode: s.trackingCode } });
  }, HEAVY_TRANSACTION);
  return { courier: s.provider.name, kind };
}
