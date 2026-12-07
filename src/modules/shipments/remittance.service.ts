import "server-only";
import { z } from "zod";
import { Prisma, type CourierChargeKind } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { parseMajorToMinor } from "@/lib/money";
import { recordAudit } from "@/modules/audit/service";
import { assertBusinessWide, assertNotLocationLimited } from "@/modules/finance/scope";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { relatedOrderScope } from "@/modules/identity/scope";
import { applyPaymentOperationTx } from "@/modules/payments/payment.service";
import { classifyRemittanceLine, reconcileOutcome, remittablePaymentError, remittanceDifference, remittanceTotals } from "./remittance-rules";

type Tx = Prisma.TransactionClient;

export const REMITTANCES_PAGE_SIZE = 50;

const amount = (label: string, { required }: { required: boolean }) =>
  z
    .string()
    .trim()
    .optional()
    .default("")
    .transform((v, ctx) => {
      if (!v) {
        if (!required) return 0;
        ctx.addIssue({ code: "custom", message: `Enter ${label}` });
        return z.NEVER;
      }
      const minor = parseMajorToMinor(v);
      if (minor === null || minor < 0) {
        ctx.addIssue({ code: "custom", message: `Enter ${label} like 1200 or 1200.50` });
        return z.NEVER;
      }
      return minor;
    });

/** Statements mix every order of a courier, so staff limited to assigned records cannot use them (SRS §5). */
async function assertStatements(actor: StaffActor) {
  assertCan(actor, "couriers.reconcile");
  await assertBusinessWide(actor);
  await assertNotLocationLimited(actor);
}

async function assertChargeInScope(actor: StaffActor, shipment: Prisma.ShipmentWhereInput) {
  const found = await db.shipment.findFirst({ where: { AND: [shipment, await relatedOrderScope(actor)], businessId: actor.businessId }, select: { id: true } });
  if (!found) throw new NotFoundError("Shipment");
}

async function draftOrThrow(tx: Tx, actor: StaffActor, remittanceId: string) {
  const r = await tx.codRemittance.findFirst({ where: { id: remittanceId, businessId: actor.businessId } });
  if (!r) throw new NotFoundError("Remittance");
  if (r.status !== "DRAFT") throw new DomainError(`Remittance ${r.number} is final and can no longer change. Record a new statement for corrections.`, "FINAL");
  return r;
}

/** Keeps the stored totals equal to the lines (and the CHECK: difference = received + charges − expected). */
async function refreshTotals(tx: Tx, remittanceId: string, receivedMinor?: number) {
  const r = await tx.codRemittance.findUniqueOrThrow({ where: { id: remittanceId }, select: { receivedMinor: true } });
  const lines = await tx.codRemittanceItem.findMany({ where: { remittanceId }, select: { expectedMinor: true, collectedMinor: true, chargeMinor: true } });
  const totals = remittanceTotals(lines);
  const received = receivedMinor ?? r.receivedMinor;
  return tx.codRemittance.update({
    where: { id: remittanceId },
    data: { expectedMinor: totals.expectedMinor, chargesMinor: totals.chargesMinor, receivedMinor: received, differenceMinor: remittanceDifference(received, totals) },
  });
}

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

const createSchema = z.object({
  providerId: z.string().trim().min(1, "Choose the courier"),
  statementRef: z.string().trim().min(2, "Enter the statement or invoice number").max(80),
  statementDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the statement date"),
  received: amount("the amount received", { required: false }),
  note: z.string().trim().max(300).optional().default(""),
});

export async function createRemittance(actor: StaffActor, raw: unknown) {
  await assertStatements(actor);
  const input = createSchema.parse(raw);
  const statementDate = new Date(`${input.statementDate}T00:00:00Z`);
  if (Number.isNaN(statementDate.getTime()) || statementDate.getTime() > Date.now() + 86_400_000) throw new ValidationError("Enter a valid statement date (not in the future).", { statementDate: "Not a valid date" });
  try {
    return await db.$transaction(async (tx) => {
      const provider = await tx.courierProvider.findFirst({ where: { id: input.providerId, businessId: actor.businessId } });
      if (!provider) throw new ValidationError("Choose the courier.", { providerId: "Choose the courier" });
      const existing = await tx.codRemittance.findFirst({
        where: { providerId: provider.id, statementRef: { equals: input.statementRef, mode: "insensitive" }, status: { not: "VOID" } },
        select: { number: true },
      });
      if (existing) throw new ValidationError(`Statement ${input.statementRef} from ${provider.name} is already entered as ${existing.number}.`, { statementRef: "Already entered" });
      const number = formatDocumentNumber("REM", await nextSequenceValue(tx, actor.businessId, "REMITTANCE"));
      const r = await tx.codRemittance.create({
        data: {
          businessId: actor.businessId,
          number,
          providerId: provider.id,
          statementRef: input.statementRef,
          statementDate,
          receivedMinor: input.received,
          differenceMinor: input.received,
          note: input.note || null,
          createdById: actor.userId,
        },
      });
      await recordAudit(tx, actor, { action: "remittance.created", entityType: "CodRemittance", entityId: r.id, after: { number, provider: provider.name, statementRef: input.statementRef, statementDate: input.statementDate, receivedMinor: input.received } });
      return r;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("This statement was just entered by someone else.");
    throw error;
  }
}

const receivedSchema = z.object({ received: amount("the amount received", { required: true }), note: z.string().trim().max(300).optional().default("") });

/** The cash/bank amount the courier actually paid for this statement. */
export async function updateRemittanceReceived(actor: StaffActor, remittanceId: string, raw: unknown) {
  await assertStatements(actor);
  const input = receivedSchema.parse(raw);
  return db.$transaction(async (tx) => {
    const r = await draftOrThrow(tx, actor, remittanceId);
    await tx.codRemittance.update({ where: { id: r.id }, data: { note: input.note || r.note } });
    const after = await refreshTotals(tx, r.id, input.received);
    await recordAudit(tx, actor, { action: "remittance.received_updated", entityType: "CodRemittance", entityId: r.id, before: { receivedMinor: r.receivedMinor }, after: { receivedMinor: after.receivedMinor, differenceMinor: after.differenceMinor } });
  });
}

const lineSchema = z.object({
  trackingCode: z.string().trim().min(2, "Enter the tracking code").max(80),
  orderNumber: z.string().trim().max(40).optional().default(""),
  collected: amount("the COD collected", { required: true }),
  charge: amount("the charge", { required: false }),
  note: z.string().trim().max(300).optional().default(""),
});

/**
 * Adds one statement line. The expected amount always comes from our shipment, never from the
 * statement; the line is classified (MATCHED/SHORT/OVER/NOT_DELIVERED/UNKNOWN_PARCEL). A parcel
 * already remitted, or already on another open statement, is refused (no double remittance).
 */
export async function addRemittanceLine(actor: StaffActor, remittanceId: string, raw: unknown) {
  await assertStatements(actor);
  const input = lineSchema.parse(raw);
  return db.$transaction(async (tx) => {
    const r = await draftOrThrow(tx, actor, remittanceId);
    const candidates = await tx.shipment.findMany({
      where: { providerId: r.providerId, trackingCode: input.trackingCode, cancelledAt: null, ...(input.orderNumber ? { order: { number: input.orderNumber } } : {}) },
      include: { order: { select: { id: true, number: true, payments: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true, status: true } } } } },
    });
    if (candidates.length > 1) throw new ValidationError(`Tracking code ${input.trackingCode} belongs to ${candidates.length} orders (${candidates.map((c) => c.order.number).join(", ")}). Enter the order number.`, { orderNumber: "Enter the order number" });
    const shipment = candidates[0] ?? null;
    let paymentId: string | null = null;
    if (shipment) {
      const settled = await tx.codRemittanceItem.findFirst({ where: { shipmentId: shipment.id, settledAt: { not: null } }, select: { remittance: { select: { number: true } } } });
      if (settled) throw new ValidationError(`Order ${shipment.order.number} was already remitted in ${settled.remittance.number}.`, { trackingCode: "Already remitted" });
      const open = await tx.codRemittanceItem.findFirst({ where: { shipmentId: shipment.id, remittance: { status: "DRAFT", id: { not: r.id } } }, select: { remittance: { select: { number: true } } } });
      if (open) throw new ValidationError(`Order ${shipment.order.number} is already on draft ${open.remittance.number}.`, { trackingCode: "On another draft" });
      const payment = shipment.order.payments[0] ?? null;
      if (shipment.status === "DELIVERED") {
        const problem = remittablePaymentError(payment?.status ?? null);
        if (problem) throw new ValidationError(`Order ${shipment.order.number}: ${problem}`, { trackingCode: "Payment cannot be remitted" });
      }
      paymentId = payment?.id ?? null;
    }
    const expectedMinor = shipment?.codAmountMinor ?? 0;
    const result = classifyRemittanceLine({ shipmentStatus: shipment?.status ?? null, expectedMinor, collectedMinor: input.collected });
    try {
      const line = await tx.codRemittanceItem.create({
        data: { remittanceId: r.id, shipmentId: shipment?.id ?? null, paymentId, trackingCode: input.trackingCode, expectedMinor, collectedMinor: input.collected, chargeMinor: input.charge, result, note: input.note || null },
      });
      await refreshTotals(tx, r.id);
      await recordAudit(tx, actor, { action: "remittance.line_added", entityType: "CodRemittance", entityId: r.id, after: { lineId: line.id, trackingCode: input.trackingCode, orderNumber: shipment?.order.number ?? null, expectedMinor, collectedMinor: input.collected, chargeMinor: input.charge, result } });
      return line;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ValidationError(`Tracking code ${input.trackingCode} is already on this statement.`, { trackingCode: "Already on this statement" });
      throw error;
    }
  });
}

/** Removes a line from a draft (audited). Final statements cannot change (database trigger). */
export async function removeRemittanceLine(actor: StaffActor, lineId: string) {
  await assertStatements(actor);
  return db.$transaction(async (tx) => {
    const line = await tx.codRemittanceItem.findFirst({ where: { id: lineId, remittance: { businessId: actor.businessId } } });
    if (!line) throw new NotFoundError("Statement line");
    await draftOrThrow(tx, actor, line.remittanceId);
    await tx.codRemittanceItem.delete({ where: { id: line.id } });
    await refreshTotals(tx, line.remittanceId);
    await recordAudit(tx, actor, { action: "remittance.line_removed", entityType: "CodRemittance", entityId: line.remittanceId, before: { trackingCode: line.trackingCode, expectedMinor: line.expectedMinor, collectedMinor: line.collectedMinor, chargeMinor: line.chargeMinor, result: line.result } });
  });
}

/**
 * Reconciles a draft in one transaction (row-locked, so two clicks cannot reconcile twice):
 * every MATCHED line settles its payment through the Gate 4 payment ledger (collect first when
 * still with the courier, then remit; both audited), line charges become courier_charges, and the
 * statement becomes RECONCILED (all matched, difference 0) or DISPUTED. Both are final.
 */
export async function reconcileRemittance(actor: StaffActor, remittanceId: string) {
  await assertStatements(actor);
  return db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "cod_remittances" WHERE "id" = ${remittanceId} AND "businessId" = ${actor.businessId} FOR UPDATE`;
    if (locked.length === 0) throw new NotFoundError("Remittance");
    const r = await draftOrThrow(tx, actor, remittanceId);
    const lines = await tx.codRemittanceItem.findMany({ where: { remittanceId: r.id }, include: { shipment: { select: { id: true, status: true, orderId: true } } } });
    if (lines.length === 0) throw new ValidationError("Add the statement's parcels before reconciling.");
    const now = new Date();
    const reference = `${r.number} / ${r.statementRef}`;
    let settled = 0;
    for (const line of lines) {
      if (line.result !== "MATCHED" || !line.shipment || !line.paymentId) continue;
      // Re-check at reconcile time: the payment may have changed since the line was added.
      const payment = await tx.payment.findUniqueOrThrow({ where: { id: line.paymentId }, select: { status: true, amountMinor: true } });
      const problem =
        line.shipment.status !== "DELIVERED"
          ? "The parcel is no longer marked delivered."
          : line.expectedMinor !== payment.amountMinor
            ? "The COD amount of the parcel is not the amount of the payment, so it cannot settle it."
            : remittablePaymentError(payment.status);
      if (problem) throw new DomainError(`${line.trackingCode}: ${problem} Remove the line or fix the order, then reconcile again.`, "LINE_CHANGED");
      if (payment.status === "COD_COLLECTION_PENDING") await applyPaymentOperationTx(tx, actor, line.shipment.orderId, "collect", reference);
      await applyPaymentOperationTx(tx, actor, line.shipment.orderId, "remit", reference);
      await tx.codRemittanceItem.update({ where: { id: line.id }, data: { settledAt: now } });
      settled++;
    }
    for (const line of lines) {
      if (line.chargeMinor > 0 && line.shipment) {
        await tx.courierCharge.create({
          data: { shipmentId: line.shipment.id, remittanceId: r.id, kind: "DELIVERY", amountMinor: line.chargeMinor, currency: r.currency, note: `Deducted on ${reference}`, recordedById: actor.userId, idempotencyKey: `remittance:${r.id}:${line.id}` },
        });
      }
    }
    const status = reconcileOutcome(lines.map((l) => l.result), r.differenceMinor);
    await tx.codRemittance.update({ where: { id: r.id }, data: { status, reconciledAt: now, reconciledById: actor.userId } });
    await recordAudit(tx, actor, {
      action: "remittance.reconciled",
      entityType: "CodRemittance",
      entityId: r.id,
      after: { number: r.number, status, lines: lines.length, settled, expectedMinor: r.expectedMinor, receivedMinor: r.receivedMinor, chargesMinor: r.chargesMinor, differenceMinor: r.differenceMinor },
    });
    return { status, settled, lines: lines.length };
  }, HEAVY_TRANSACTION);
}

const voidSchema = z.object({ reason: z.string().trim().min(3, "Say why").max(300) });

/** Abandons a draft (kept for history). Reconciled statements can never be voided. */
export async function voidRemittance(actor: StaffActor, remittanceId: string, raw: unknown) {
  await assertStatements(actor);
  const { reason } = voidSchema.parse(raw);
  return db.$transaction(async (tx) => {
    const r = await draftOrThrow(tx, actor, remittanceId);
    await tx.codRemittance.update({ where: { id: r.id }, data: { status: "VOID", voidedAt: new Date(), voidedById: actor.userId, voidReason: reason } });
    await recordAudit(tx, actor, { action: "remittance.voided", entityType: "CodRemittance", entityId: r.id, reason, after: { number: r.number } });
  });
}

// ---------------------------------------------------------------------------
// Courier charges outside a statement (e.g. a return charge billed separately)
// ---------------------------------------------------------------------------

const chargeSchema = z.object({
  kind: z.enum(["DELIVERY", "COD_FEE", "RETURN", "OTHER"], { message: "Choose the kind of charge" }),
  amount: amount("the charge", { required: true }),
  note: z.string().trim().max(300).optional().default(""),
  idempotencyKey: z.string().trim().min(8).max(64),
});

export async function recordCourierCharge(actor: StaffActor, shipmentId: string, raw: unknown) {
  assertCan(actor, "couriers.reconcile");
  const input = chargeSchema.parse(raw);
  if (input.amount === 0) throw new ValidationError("Enter a charge greater than zero.", { amount: "Must be more than zero" });
  await assertChargeInScope(actor, { id: shipmentId });
  try {
    return await db.$transaction(async (tx) => {
      const s = await tx.shipment.findFirst({ where: { id: shipmentId, businessId: actor.businessId }, select: { id: true, currency: true, order: { select: { number: true } } } });
      if (!s) throw new NotFoundError("Shipment");
      const charge = await tx.courierCharge.create({
        data: { shipmentId: s.id, kind: input.kind as CourierChargeKind, amountMinor: input.amount, currency: s.currency, note: input.note || null, recordedById: actor.userId, idempotencyKey: `manual:${shipmentId}:${input.idempotencyKey}` },
      });
      await recordAudit(tx, actor, { action: "courier_charge.recorded", entityType: "CourierCharge", entityId: charge.id, after: { shipmentId: s.id, orderNumber: s.order.number, kind: input.kind, amountMinor: input.amount, note: input.note || null } });
      return { duplicate: false as const };
    });
  } catch (error) {
    // Same form submitted twice: the first one was recorded.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { duplicate: true as const };
    throw error;
  }
}

/** Voids a wrong charge once (the row stays; the database refuses edits and deletes). */
export async function voidCourierCharge(actor: StaffActor, chargeId: string, raw: unknown) {
  assertCan(actor, "couriers.reconcile");
  const { reason } = voidSchema.parse(raw);
  await assertChargeInScope(actor, { charges: { some: { id: chargeId } } });
  return db.$transaction(async (tx) => {
    const c = await tx.courierCharge.findFirst({ where: { id: chargeId, shipment: { businessId: actor.businessId } } });
    if (!c) throw new NotFoundError("Charge");
    if (c.voidedAt) throw new ConflictError("This charge was already voided.");
    await tx.courierCharge.update({ where: { id: c.id }, data: { voidedAt: new Date(), voidedById: actor.userId, voidReason: reason } });
    await recordAudit(tx, actor, { action: "courier_charge.voided", entityType: "CourierCharge", entityId: c.id, reason, before: { amountMinor: c.amountMinor, kind: c.kind } });
  });
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function listRemittances(actor: StaffActor, filters: { status?: string; provider?: string; page?: number }) {
  await assertStatements(actor);
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const status = ["DRAFT", "RECONCILED", "DISPUTED", "VOID"].includes(filters.status ?? "") ? (filters.status as "DRAFT" | "RECONCILED" | "DISPUTED" | "VOID") : undefined;
  const where: Prisma.CodRemittanceWhereInput = { businessId: actor.businessId, ...(status ? { status } : {}), ...(filters.provider ? { providerId: filters.provider } : {}) };
  const [rows, total] = await Promise.all([
    db.codRemittance.findMany({ where, orderBy: [{ statementDate: "desc" }, { createdAt: "desc" }], skip: (page - 1) * REMITTANCES_PAGE_SIZE, take: REMITTANCES_PAGE_SIZE, include: { provider: { select: { name: true } }, _count: { select: { items: true } } } }),
    db.codRemittance.count({ where }),
  ]);
  return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / REMITTANCES_PAGE_SIZE)) };
}

/** Expected vs received per courier: delivered COD parcels not yet remitted (still owed to us). */
export async function codAwaitingRemittance(actor: StaffActor) {
  await assertStatements(actor);
  const rows = await db.shipment.findMany({
    where: {
      businessId: actor.businessId,
      cancelledAt: null,
      status: "DELIVERED",
      codAmountMinor: { gt: 0 },
      order: { paymentStatus: { in: ["COD_COLLECTION_PENDING", "COD_COLLECTED"] } },
      remittanceItems: { none: { settledAt: { not: null } } },
    },
    select: { providerId: true, codAmountMinor: true, provider: { select: { name: true } } },
  });
  const byProvider = new Map<string, { providerId: string; name: string; parcels: number; expectedMinor: number }>();
  for (const r of rows) {
    const entry = byProvider.get(r.providerId) ?? { providerId: r.providerId, name: r.provider.name, parcels: 0, expectedMinor: 0 };
    entry.parcels++;
    entry.expectedMinor += r.codAmountMinor;
    byProvider.set(r.providerId, entry);
  }
  // Delivered COD parcels whose payment is not with the courier (legacy data): shown, never auto-fixed.
  const unpaidDelivered = await db.shipment.count({ where: { businessId: actor.businessId, cancelledAt: null, status: "DELIVERED", codAmountMinor: { gt: 0 }, order: { paymentStatus: "COD_UNPAID" } } });
  return { couriers: [...byProvider.values()].sort((a, b) => b.expectedMinor - a.expectedMinor), unpaidDelivered };
}

export async function getRemittance(actor: StaffActor, id: string) {
  await assertStatements(actor);
  const r = await db.codRemittance.findFirst({
    where: { id, businessId: actor.businessId },
    include: {
      provider: { select: { id: true, name: true } },
      items: { orderBy: { createdAt: "asc" }, include: { shipment: { select: { id: true, status: true, order: { select: { id: true, number: true, paymentStatus: true } } } } } },
      charges: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!r) throw new NotFoundError("Remittance");
  const totals = remittanceTotals(r.items);
  return { ...r, totals, payoutGapMinor: r.receivedMinor - totals.netDueMinor };
}

export async function listShipmentCharges(actor: StaffActor, shipmentId: string) {
  assertCan(actor, "couriers.view");
  return db.courierCharge.findMany({ where: { shipmentId, shipment: { AND: [await relatedOrderScope(actor)], businessId: actor.businessId } }, orderBy: { createdAt: "asc" } });
}
