import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Prisma, type ShipmentStatus, type TrackingExceptionKind } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { parseMajorToMinor } from "@/lib/money";
import { maskPhone } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { parseBusinessDateTime } from "@/modules/catalog/product.service";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope, relatedOrderScope } from "@/modules/identity/scope";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { applyOrderTransition, type WorkflowActor } from "@/modules/orders/order-workflow";
import { canTransition } from "@/modules/orders/transitions";
import { EXCEPTION_KIND_LABEL, MANUAL_EXCEPTION_KINDS, SHIPMENT_STATUS_LABEL } from "./labels";
import { ensureDefaultCourierProviders, resolveProviderForName } from "./providers";
import {
  AUTO_RESOLVED_BY_UPDATE,
  canShipmentTransition,
  exceptionForShipmentStatus,
  isTerminalShipment,
  orderStatusForShipment,
  SHIPMENT_STATUSES,
  shipmentTimestampFor,
  stuckExceptionKind,
  WATCHED_SHIPMENT_STATUSES,
} from "./transitions";

type Tx = Prisma.TransactionClient;
/** Shipment changes come from staff or from a system job (stuck detection, future courier sync). */
export type ShipmentActor = Extract<WorkflowActor, { kind: "staff" | "system" }>;

export const SHIPMENTS_PAGE_SIZE = 50;

const businessOf = (who: ShipmentActor) => (who.kind === "staff" ? who.actor.businessId : who.businessId);
const actorIdOf = (who: ShipmentActor) => (who.kind === "staff" ? who.actor.userId : null);

async function audit(tx: Tx, who: ShipmentActor, entry: { action: string; entityId: string; before?: unknown; after?: unknown }) {
  if (who.kind === "staff") return recordAudit(tx, who.actor, { ...entry, entityType: "Shipment" });
  await tx.auditLog.create({
    data: { businessId: who.businessId, actorType: "SYSTEM", actorId: null, action: entry.action, entityType: "Shipment", entityId: entry.entityId, reason: who.label, after: (entry.after ?? undefined) as Prisma.InputJsonValue | undefined },
  });
}

function isUniqueViolation(error: unknown, field?: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") return false;
  if (!field) return true;
  const target = (error.meta as { target?: unknown } | undefined)?.target;
  return Array.isArray(target) ? target.includes(field) : String(target ?? "").includes(field) || String(error.message).includes(field);
}

const minorAmount = (label: string) =>
  z
    .string()
    .trim()
    .optional()
    .default("")
    .transform((v, ctx) => {
      if (!v) return null;
      const minor = parseMajorToMinor(v);
      if (minor === null || minor < 0) {
        ctx.addIssue({ code: "custom", message: `Enter ${label} like 1200 or 1200.50` });
        return z.NEVER;
      }
      return minor;
    });

// ---------------------------------------------------------------------------
// Booking
// ---------------------------------------------------------------------------

export interface BookingInput {
  /** A provider from the courier list, or (order-page shipping) a typed courier name. */
  providerId?: string | null;
  courierName?: string | null;
  trackingCode?: string | null;
  consignmentId?: string | null;
  /** Null = the order's outstanding COD amount. */
  codAmountMinor?: number | null;
  chargeMinor?: number | null;
  note?: string | null;
}

/**
 * Manual booking inside the caller's transaction: creates the shipment (BOOKED) with its first
 * timeline event and moves the order PACKED → SHIPPED through the existing workflow (stock SALE,
 * COD collection pending). No courier API is called: none is configured (MVP 11).
 */
export async function bookShipmentTx(tx: Tx, actor: StaffActor, orderId: string, input: BookingInput) {
  const businessId = actor.businessId;
  const trackingCode = input.trackingCode?.trim() ?? "";
  const courierName = input.courierName?.trim() ?? "";
  const errors: Record<string, string> = {};
  if (!input.providerId && !courierName) errors.courierName = "Enter the courier";
  if (!trackingCode) errors.trackingCode = "Enter the tracking code";
  if (Object.keys(errors).length) throw new ValidationError("Enter the courier and tracking code to ship this order.", errors);

  // Serializes booking with an online payment of the same order, so the COD amount cannot be stale.
  await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${orderId} FOR UPDATE`;
  const order = await tx.order.findFirst({
    where: { id: orderId, businessId },
    select: { id: true, number: true, status: true, totalMinor: true, currency: true, payments: { orderBy: { createdAt: "desc" }, take: 1, select: { method: true, status: true, amountMinor: true } } },
  });
  if (!order) throw new NotFoundError("Order");
  if (order.status !== "PACKED") {
    throw new DomainError(`Only packed orders can be booked with a courier. This order is "${ORDER_STATUS_LABEL[order.status]}".`, "INVALID_TRANSITION");
  }
  const live = await tx.shipment.findFirst({ where: { orderId, cancelledAt: null }, select: { id: true } });
  if (live) throw new DomainError("This order already has a shipment.", "ALREADY_BOOKED");

  await ensureDefaultCourierProviders(tx, businessId);
  const provider = input.providerId
    ? await tx.courierProvider.findFirst({ where: { id: input.providerId, businessId } })
    : await resolveProviderForName(tx, businessId, courierName);
  if (!provider) throw new ValidationError("Choose a courier.", { providerId: "Choose a courier" });
  if (!provider.active || !provider.manualEnabled) throw new ValidationError(`${provider.name} is turned off. Choose another courier.`, { providerId: "This courier is turned off" });

  const duplicate = await tx.shipment.findFirst({ where: { providerId: provider.id, trackingCode, cancelledAt: null }, select: { order: { select: { number: true } } } });
  if (duplicate) throw new ValidationError(`Tracking code ${trackingCode} is already used for order ${duplicate.order.number}.`, { trackingCode: "Already used for another order" });

  const payment = order.payments[0];
  const outstanding = payment && (payment.status === "COD_UNPAID" || payment.status === "COD_COLLECTION_PENDING") ? payment.amountMinor : 0;
  const codAmountMinor = input.codAmountMinor ?? outstanding;
  if (payment && payment.method !== "COD" && codAmountMinor > 0) throw new ValidationError("This order is not paid on delivery, so the courier must not collect cash.", { codAmount: "Must be 0 for this order" });
  if (codAmountMinor > order.totalMinor) throw new ValidationError("The COD amount cannot be more than the order total.", { codAmount: "More than the order total" });
  // A smaller COD amount would settle the whole payment for less cash.
  if (codAmountMinor !== outstanding && !can(actor, "payments.record")) throw new ValidationError("The courier must collect what is still to pay. Only staff who record payments can change it.", { codAmount: "Must be the amount still to pay" });

  const now = new Date();
  const shipment = await tx.shipment.create({
    data: {
      businessId,
      orderId,
      providerId: provider.id,
      status: "BOOKED",
      trackingCode,
      consignmentId: input.consignmentId?.trim() || null,
      currency: order.currency,
      codAmountMinor,
      chargeMinor: input.chargeMinor ?? null,
      bookedAt: now,
      bookedById: actor.userId,
      lastEventAt: now,
    },
  });
  const event = await tx.shipmentEvent.create({
    data: {
      shipmentId: shipment.id,
      fromStatus: "NOT_BOOKED",
      status: "BOOKED",
      note: input.note?.trim().slice(0, 500) || "Booked manually",
      occurredAt: now,
      source: "MANUAL",
      actorId: actor.userId,
      dedupKey: `booking:${shipment.id}`,
    },
  });
  // Keeps orders.courierName/trackingCode in sync for existing readers (typed name kept when given).
  await applyOrderTransition(tx, { kind: "staff", actor }, orderId, { to: "SHIPPED", courierName: courierName || provider.name, trackingCode, note: input.note });
  await recordAudit(tx, actor, {
    action: "shipment.booked",
    entityType: "Shipment",
    entityId: shipment.id,
    after: { orderNumber: order.number, provider: provider.name, trackingCode, consignmentId: shipment.consignmentId, codAmountMinor, chargeMinor: shipment.chargeMinor, mode: "MANUAL" },
  });
  await tx.outboxEvent.create({
    data: { businessId, type: "shipment.status_changed", payload: { shipmentId: shipment.id, orderId, number: order.number, from: "NOT_BOOKED", to: "BOOKED" }, idempotencyKey: `shipment.status_changed:${event.id}` },
  });
  return { shipment, order: { from: "PACKED" as const, to: "SHIPPED" as const, number: order.number } };
}

const bookingSchema = z.object({
  providerId: z.string().trim().min(1, "Choose a courier"),
  trackingCode: z.string().trim().min(2, "Enter the tracking code").max(80),
  consignmentId: z.string().trim().max(80).optional().default(""),
  codAmount: minorAmount("the COD amount"),
  charge: minorAmount("the charge"),
  note: z.string().trim().max(300).optional().default(""),
});

/** Booking from the order page (couriers.manage). */
export async function bookShipment(actor: StaffActor, orderId: string, raw: unknown) {
  assertCan(actor, "couriers.manage");
  const input = bookingSchema.parse(raw);
  await assertOrderInScope(actor, orderId);
  try {
    return await db.$transaction(
      (tx) => bookShipmentTx(tx, actor, orderId, { providerId: input.providerId, trackingCode: input.trackingCode, consignmentId: input.consignmentId, codAmountMinor: input.codAmount, chargeMinor: input.charge, note: input.note }),
      HEAVY_TRANSACTION,
    );
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError("This order or tracking code was just booked by someone else. Reload and check.");
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Tracking events
// ---------------------------------------------------------------------------

export interface ShipmentEventInput {
  to: ShipmentStatus;
  occurredAt: Date;
  note?: string | null;
  location?: string | null;
  providerStatusRaw?: string | null;
  source: "MANUAL" | "WEBHOOK" | "POLL" | "SYSTEM";
  /** Same key twice = the same event: the second is ignored (double clicks, webhook retries). */
  dedupKey: string;
  exceptionKind?: TrackingExceptionKind | null;
}

export type ShipmentEventResult = { duplicate: true } | { duplicate: false; from: ShipmentStatus; to: ShipmentStatus; orderChanged: boolean };

/**
 * Records one validated tracking event inside the caller's transaction, and keeps the order in step:
 * the order's delivery status follows the shipment (D-052) through the existing order workflow, so
 * stock, COD and history side effects stay in one place. Exceptions are opened for staff review;
 * nothing is cancelled or refunded automatically.
 */
export async function recordShipmentEventTx(tx: Tx, who: ShipmentActor, shipmentId: string, input: ShipmentEventInput): Promise<ShipmentEventResult> {
  const businessId = businessOf(who);
  const shipment = await tx.shipment.findFirst({
    where: { id: shipmentId, businessId },
    include: { order: { select: { id: true, number: true, status: true } } },
  });
  if (!shipment) throw new NotFoundError("Shipment");
  // Same event recorded before (double click, webhook retry): a no-op, scoped to this shipment.
  if (await tx.shipmentEvent.findFirst({ where: { dedupKey: input.dedupKey, shipmentId: shipment.id }, select: { id: true } })) return { duplicate: true };
  if (shipment.cancelledAt) throw new DomainError("This shipment was cancelled.", "CANCELLED");
  const from = shipment.status;
  const to = input.to;
  if (!canShipmentTransition(from, to, shipment.statusBeforeException)) {
    throw new DomainError(
      isTerminalShipment(from)
        ? `This shipment is already "${SHIPMENT_STATUS_LABEL[from]}"; no more updates can be recorded.`
        : `A shipment that is "${SHIPMENT_STATUS_LABEL[from]}" cannot be marked "${SHIPMENT_STATUS_LABEL[to]}".`,
      "INVALID_TRANSITION",
    );
  }
  if (to === "EXCEPTION" && !input.exceptionKind) throw new ValidationError("Say what the problem is.", { exceptionKind: "Choose the problem" });
  if (input.occurredAt.getTime() > Date.now() + 5 * 60_000) throw new ValidationError("The update time cannot be in the future.", { occurredAt: "In the future" });

  // The order must be able to follow; checked before anything is written.
  const orderTarget = orderStatusForShipment(to);
  const orderChanges = orderTarget !== null && orderTarget !== shipment.order.status;
  if (orderChanges && !canTransition(shipment.order.status, orderTarget)) {
    throw new DomainError(
      `Order ${shipment.order.number} is "${ORDER_STATUS_LABEL[shipment.order.status]}", so its shipment cannot be marked "${SHIPMENT_STATUS_LABEL[to]}".`,
      "ORDER_OUT_OF_STEP",
    );
  }

  const stamp = shipmentTimestampFor(to);
  const lastEventAt = shipment.lastEventAt && shipment.lastEventAt > input.occurredAt ? shipment.lastEventAt : input.occurredAt;
  const updated = await tx.shipment.updateMany({
    where: { id: shipment.id, status: from },
    data: {
      status: to,
      statusBeforeException: to === "EXCEPTION" ? from : null,
      lastEventAt,
      ...(stamp && !shipment[stamp] ? { [stamp]: input.occurredAt } : {}),
    },
  });
  if (updated.count !== 1) throw new ConflictError("This shipment was just updated by someone else. Reload and try again.");

  const actorId = actorIdOf(who);
  const note = [input.exceptionKind && to === "EXCEPTION" ? EXCEPTION_KIND_LABEL[input.exceptionKind] : null, input.note?.trim()].filter(Boolean).join(" · ").slice(0, 500) || null;
  const event = await tx.shipmentEvent.create({
    data: {
      shipmentId: shipment.id,
      fromStatus: from,
      status: to,
      note,
      location: input.location?.trim().slice(0, 120) || null,
      providerStatusRaw: input.providerStatusRaw?.slice(0, 200) || null,
      occurredAt: input.occurredAt,
      source: input.source,
      actorId,
      dedupKey: input.dedupKey,
    },
  });

  if (orderChanges) {
    await applyOrderTransition(tx, who, shipment.order.id, { to: orderTarget, note: `Shipment ${SHIPMENT_STATUS_LABEL[to]?.toLowerCase()}${input.note?.trim() ? `: ${input.note.trim()}` : ""}` });
  }

  // The shipment moved again: "stuck" reviews settle themselves; everything else waits for staff.
  await tx.trackingException.updateMany({
    where: { shipmentId: shipment.id, status: "OPEN", kind: { in: [...AUTO_RESOLVED_BY_UPDATE] } },
    data: { status: "RESOLVED", resolvedAt: new Date(), resolution: "A new tracking update was recorded." },
  });
  const kind = to === "EXCEPTION" ? input.exceptionKind! : exceptionForShipmentStatus(to);
  if (kind) {
    // skipDuplicates: at most one OPEN exception per kind (partial unique index).
    await tx.trackingException.createMany({ data: [{ shipmentId: shipment.id, kind, note, openedById: actorId }], skipDuplicates: true });
  }

  await audit(tx, who, { action: "shipment.status_changed", entityId: shipment.id, before: { status: from }, after: { status: to, orderNumber: shipment.order.number, source: input.source, occurredAt: input.occurredAt, note } });
  await tx.outboxEvent.create({
    data: { businessId, type: "shipment.status_changed", payload: { shipmentId: shipment.id, orderId: shipment.order.id, number: shipment.order.number, from, to }, idempotencyKey: `shipment.status_changed:${event.id}` },
  });
  return { duplicate: false, from, to, orderChanged: orderChanges };
}

const eventSchema = z.object({
  to: z.enum(SHIPMENT_STATUSES as [ShipmentStatus, ...ShipmentStatus[]], { message: "Choose the new status" }),
  occurredAt: z.string().trim().optional().default(""),
  note: z.string().trim().max(300).optional().default(""),
  location: z.string().trim().max(120).optional().default(""),
  exceptionKind: z.string().trim().optional().default(""),
  idempotencyKey: z.string().trim().min(8).max(64),
});

/** A tracking update typed by staff from the courier's app, call or SMS (couriers.manage). */
export async function recordShipmentEvent(actor: StaffActor, shipmentId: string, raw: unknown) {
  assertCan(actor, "couriers.manage");
  const input = eventSchema.parse(raw);
  const occurredAt = parseBusinessDateTime(input.occurredAt);
  if (occurredAt === "invalid") throw new ValidationError("Enter the date and time of the update.", { occurredAt: "Enter a date and time" });
  const kind = input.exceptionKind ? (input.exceptionKind as TrackingExceptionKind) : null;
  if (kind && !(kind in EXCEPTION_KIND_LABEL)) throw new ValidationError("Choose the problem.", { exceptionKind: "Choose the problem" });
  await assertShipmentInScope(actor, shipmentId);
  try {
    return await db.$transaction(
      (tx) =>
        recordShipmentEventTx(tx, { kind: "staff", actor }, shipmentId, {
          to: input.to,
          occurredAt: occurredAt ?? new Date(),
          note: input.note,
          location: input.location,
          source: "MANUAL",
          exceptionKind: kind,
          dedupKey: `manual:${shipmentId}:${input.idempotencyKey}`,
        }),
      HEAVY_TRANSACTION,
    );
  } catch (error) {
    // Two identical submits raced: the first one won, so this one is a harmless repeat.
    if (isUniqueViolation(error, "dedupKey")) return { duplicate: true } as const;
    throw error;
  }
}

/** Called before the transaction: scope is read with the root client. */
async function assertShipmentInScope(actor: StaffActor, shipmentId: string) {
  const s = await db.shipment.findFirst({ where: { id: shipmentId, businessId: actor.businessId }, select: { orderId: true } });
  if (!s) throw new NotFoundError("Shipment");
  await assertOrderInScope(actor, s.orderId);
}

/** Order-page status changes for an order with a live shipment become shipment events (D-052). */
export async function liveShipmentId(tx: Tx, orderId: string): Promise<string | null> {
  return (await tx.shipment.findFirst({ where: { orderId, cancelledAt: null }, select: { id: true } }))?.id ?? null;
}

// ---------------------------------------------------------------------------
// Corrections and exceptions
// ---------------------------------------------------------------------------

const correctionSchema = z.object({
  trackingCode: z.string().trim().min(2, "Enter the tracking code").max(80),
  consignmentId: z.string().trim().max(80).optional().default(""),
  reason: z.string().trim().min(3, "Say why it changed").max(300),
});

/** Fixes a mistyped tracking code or consignment ID. Kept on the timeline and in the audit log. */
export async function correctShipmentTracking(actor: StaffActor, shipmentId: string, raw: unknown) {
  assertCan(actor, "couriers.manage");
  const input = correctionSchema.parse(raw);
  await assertShipmentInScope(actor, shipmentId);
  return db.$transaction(async (tx) => {
    const s = await tx.shipment.findFirst({ where: { id: shipmentId, businessId: actor.businessId }, include: { order: { select: { id: true, number: true, trackingCode: true } } } });
    if (!s) throw new NotFoundError("Shipment");
    if (s.cancelledAt) throw new DomainError("This shipment was cancelled.", "CANCELLED");
    const consignmentId = input.consignmentId || null;
    if (s.trackingCode === input.trackingCode && s.consignmentId === consignmentId) throw new ValidationError("Nothing changed.", { trackingCode: "Same as before" });
    if (s.trackingCode !== input.trackingCode) {
      const dup = await tx.shipment.findFirst({ where: { providerId: s.providerId, trackingCode: input.trackingCode, cancelledAt: null, id: { not: s.id } }, select: { order: { select: { number: true } } } });
      if (dup) throw new ValidationError(`Tracking code ${input.trackingCode} is already used for order ${dup.order.number}.`, { trackingCode: "Already used for another order" });
    }
    await tx.shipment.update({ where: { id: s.id }, data: { trackingCode: input.trackingCode, consignmentId } });
    await tx.order.update({ where: { id: s.order.id }, data: { trackingCode: input.trackingCode } });
    const change = [s.trackingCode !== input.trackingCode ? `tracking ${s.trackingCode ?? "—"} → ${input.trackingCode}` : null, s.consignmentId !== consignmentId ? `consignment ${s.consignmentId ?? "—"} → ${consignmentId ?? "—"}` : null].filter(Boolean).join(", ");
    await tx.shipmentEvent.create({
      data: { shipmentId: s.id, fromStatus: s.status, status: s.status, note: `Corrected ${change}: ${input.reason}`.slice(0, 500), occurredAt: new Date(), source: "MANUAL", actorId: actor.userId, dedupKey: `correction:${randomUUID()}` },
    });
    await recordAudit(tx, actor, {
      action: "shipment.tracking_corrected",
      entityType: "Shipment",
      entityId: s.id,
      reason: input.reason,
      before: { trackingCode: s.trackingCode, consignmentId: s.consignmentId },
      after: { trackingCode: input.trackingCode, consignmentId, orderNumber: s.order.number },
    });
  });
}

const openExceptionSchema = z.object({
  kind: z.enum(MANUAL_EXCEPTION_KINDS, { message: "Choose the problem" }),
  note: z.string().trim().min(3, "Describe the problem").max(300),
});

/** Flags a problem for review without changing the shipment status (e.g. customer unreachable). */
export async function openShipmentException(actor: StaffActor, shipmentId: string, raw: unknown) {
  assertCan(actor, "couriers.manage");
  const input = openExceptionSchema.parse(raw);
  await assertShipmentInScope(actor, shipmentId);
  return db.$transaction(async (tx) => {
    const s = await tx.shipment.findFirst({ where: { id: shipmentId, businessId: actor.businessId }, select: { id: true } });
    if (!s) throw new NotFoundError("Shipment");
    const created = await tx.trackingException.createMany({ data: [{ shipmentId: s.id, kind: input.kind, note: input.note, openedById: actor.userId }], skipDuplicates: true });
    if (created.count === 0) throw new DomainError(`There is already an open "${EXCEPTION_KIND_LABEL[input.kind]}" exception for this shipment.`, "ALREADY_OPEN");
    await recordAudit(tx, actor, { action: "shipment.exception_opened", entityType: "Shipment", entityId: s.id, after: { kind: input.kind, note: input.note } });
  });
}

const resolveSchema = z.object({ resolution: z.string().trim().min(3, "Say how it was resolved").max(300) });

/** Staff close a review item. Resolving never cancels, refunds or changes the order. */
export async function resolveShipmentException(actor: StaffActor, exceptionId: string, raw: unknown) {
  assertCan(actor, "couriers.manage");
  const { resolution } = resolveSchema.parse(raw);
  const target = await db.trackingException.findFirst({ where: { id: exceptionId, shipment: { businessId: actor.businessId } }, select: { shipmentId: true } });
  if (!target) throw new NotFoundError("Exception");
  await assertShipmentInScope(actor, target.shipmentId);
  return db.$transaction(async (tx) => {
    const e = await tx.trackingException.findFirst({ where: { id: exceptionId, shipment: { businessId: actor.businessId } } });
    if (!e) throw new NotFoundError("Exception");
    const done = await tx.trackingException.updateMany({ where: { id: e.id, status: "OPEN" }, data: { status: "RESOLVED", resolvedAt: new Date(), resolvedById: actor.userId, resolution } });
    if (done.count !== 1) throw new ConflictError("This exception was already resolved.");
    await recordAudit(tx, actor, { action: "shipment.exception_resolved", entityType: "Shipment", entityId: e.shipmentId, after: { exceptionId: e.id, kind: e.kind, resolution } });
  });
}

/**
 * Opens STUCK / MISSING_UPDATE exceptions for shipments with no tracking update for
 * `business_settings.stuckShipmentDays` days. Idempotent (one open exception per kind). Used by the
 * worker schedule (Phase 5) and by the "Check now" button.
 */
export async function detectStuckShipments(who: ShipmentActor, now = new Date()) {
  const businessId = businessOf(who);
  const settings = await db.businessSettings.findUniqueOrThrow({ where: { businessId }, select: { stuckShipmentDays: true } });
  const cutoff = new Date(now.getTime() - settings.stuckShipmentDays * 24 * 60 * 60 * 1000);
  const candidates = await db.shipment.findMany({
    where: { businessId, cancelledAt: null, status: { in: [...WATCHED_SHIPMENT_STATUSES] }, OR: [{ lastEventAt: { lte: cutoff } }, { lastEventAt: null, bookedAt: { lte: cutoff } }] },
    select: { id: true, status: true, lastEventAt: true, bookedAt: true },
    take: 1000,
  });
  const rows = candidates.flatMap((s) => {
    const kind = stuckExceptionKind(s, now, settings.stuckShipmentDays);
    return kind ? [{ shipmentId: s.id, kind, note: `No tracking update for ${settings.stuckShipmentDays}+ days` }] : [];
  });
  if (rows.length === 0) return { checked: candidates.length, opened: 0, days: settings.stuckShipmentDays };
  return db.$transaction(async (tx) => {
    const created = await tx.trackingException.createMany({ data: rows, skipDuplicates: true });
    if (created.count > 0) {
      const entry = { action: "shipment.stuck_detected", entityType: "Business", entityId: businessId, after: { opened: created.count, days: settings.stuckShipmentDays } };
      if (who.kind === "staff") await recordAudit(tx, who.actor, entry);
      else await tx.auditLog.create({ data: { businessId, actorType: "SYSTEM", actorId: null, reason: who.label, ...entry } });
    }
    return { checked: candidates.length, opened: created.count, days: settings.stuckShipmentDays };
  });
}

export async function runStuckCheck(actor: StaffActor) {
  assertCan(actor, "couriers.manage");
  return detectStuckShipments({ kind: "staff", actor });
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export interface ShipmentFilters {
  status?: string;
  provider?: string;
  q?: string;
  /** "open" = still with the courier; "exceptions" = has an open exception. */
  view?: string;
  page?: number;
}

export async function listShipments(actor: StaffActor, filters: ShipmentFilters) {
  assertCan(actor, "couriers.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const status = SHIPMENT_STATUSES.includes(filters.status as ShipmentStatus) ? (filters.status as ShipmentStatus) : undefined;
  const q = filters.q?.trim();
  const scope = await relatedOrderScope(actor);
  const where: Prisma.ShipmentWhereInput = {
    AND: [scope],
    businessId: actor.businessId,
    cancelledAt: null,
    ...(status ? { status } : filters.view === "open" ? { status: { in: [...WATCHED_SHIPMENT_STATUSES] } } : {}),
    ...(filters.provider ? { providerId: filters.provider } : {}),
    ...(filters.view === "exceptions" ? { exceptions: { some: { status: "OPEN" } } } : {}),
    ...(q ? { OR: [{ trackingCode: { contains: q, mode: "insensitive" } }, { consignmentId: { contains: q, mode: "insensitive" } }, { order: { number: { contains: q, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total, byStatus, openExceptions] = await Promise.all([
    db.shipment.findMany({
      where,
      orderBy: [{ lastEventAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      skip: (page - 1) * SHIPMENTS_PAGE_SIZE,
      take: SHIPMENTS_PAGE_SIZE,
      include: {
        provider: { select: { name: true } },
        order: { select: { id: true, number: true, status: true, contactName: true, contactPhoneE164: true } },
        _count: { select: { exceptions: { where: { status: "OPEN" } } } },
      },
    }),
    db.shipment.count({ where }),
    db.shipment.groupBy({ by: ["status"], where: { AND: [scope], businessId: actor.businessId, cancelledAt: null }, _count: { _all: true } }),
    db.trackingException.count({ where: { status: "OPEN", shipment: { AND: [scope], businessId: actor.businessId } } }),
  ]);
  const pii = can(actor, "customers.pii");
  return {
    rows: rows.map((s) => ({ ...s, phoneDisplay: pii ? s.order.contactPhoneE164 : maskPhone(s.order.contactPhoneE164) })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / SHIPMENTS_PAGE_SIZE)),
    counts: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])) as Partial<Record<ShipmentStatus, number>>,
    withCourier: byStatus.filter((s) => WATCHED_SHIPMENT_STATUSES.includes(s.status)).reduce((n, s) => n + s._count._all, 0),
    openExceptions,
  };
}

export async function getShipment(actor: StaffActor, id: string) {
  assertCan(actor, "couriers.view");
  await assertShipmentInScope(actor, id);
  const s = await db.shipment.findFirst({
    where: { id, businessId: actor.businessId },
    include: {
      provider: { select: { id: true, name: true, adapter: true } },
      order: { select: { id: true, number: true, status: true, paymentStatus: true, totalMinor: true, currency: true, contactName: true, contactPhoneE164: true, shippingZoneName: true, courierName: true } },
      events: { orderBy: [{ occurredAt: "desc" }, { recordedAt: "desc" }] },
      exceptions: { orderBy: [{ status: "asc" }, { openedAt: "desc" }] },
    },
  });
  if (!s) throw new NotFoundError("Shipment");
  const actorIds = [...new Set([...s.events.map((e) => e.actorId), ...s.exceptions.flatMap((e) => [e.openedById, e.resolvedById])].filter((v): v is string => !!v))];
  const users = actorIds.length ? await db.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } }) : [];
  const pii = can(actor, "customers.pii");
  return {
    ...s,
    phoneDisplay: pii ? s.order.contactPhoneE164 : maskPhone(s.order.contactPhoneE164),
    actorNames: Object.fromEntries(users.map((u) => [u.id, u.name])) as Record<string, string>,
  };
}

export interface ExceptionFilters {
  status?: string;
  kind?: string;
  page?: number;
}

export async function listShipmentExceptions(actor: StaffActor, filters: ExceptionFilters) {
  assertCan(actor, "couriers.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const status = filters.status === "RESOLVED" ? "RESOLVED" : filters.status === "ALL" ? undefined : "OPEN";
  const kind = filters.kind && filters.kind in EXCEPTION_KIND_LABEL ? (filters.kind as TrackingExceptionKind) : undefined;
  const scope = await relatedOrderScope(actor);
  const where: Prisma.TrackingExceptionWhereInput = { shipment: { AND: [scope], businessId: actor.businessId }, ...(status ? { status } : {}), ...(kind ? { kind } : {}) };
  const [rows, total, byKind] = await Promise.all([
    db.trackingException.findMany({
      where,
      orderBy: [{ status: "asc" }, { openedAt: "asc" }],
      skip: (page - 1) * SHIPMENTS_PAGE_SIZE,
      take: SHIPMENTS_PAGE_SIZE,
      include: { shipment: { select: { id: true, status: true, trackingCode: true, lastEventAt: true, provider: { select: { name: true } }, order: { select: { id: true, number: true } } } } },
    }),
    db.trackingException.count({ where }),
    db.trackingException.groupBy({ by: ["kind"], where: { status: "OPEN", shipment: { AND: [scope], businessId: actor.businessId } }, _count: { _all: true } }),
  ]);
  return {
    rows,
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / SHIPMENTS_PAGE_SIZE)),
    openByKind: Object.fromEntries(byKind.map((k) => [k.kind, k._count._all])) as Partial<Record<TrackingExceptionKind, number>>,
  };
}
