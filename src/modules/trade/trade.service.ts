import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { displayMinor } from "@/lib/big-minor";
import { addDays, businessToday, dateToDay, dayToDate } from "@/lib/calendar-day";
import { optionalDay } from "@/lib/day-schema";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { MAX_STORED_MINOR, parseMajorToMinor } from "@/lib/money";
import { approvalRequired, assertApprovedTx } from "@/modules/approvals/requirement";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertWholeBusiness } from "@/modules/finance/scope";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertWarehouseAllowed, scopedWarehouseIds } from "@/modules/identity/scope";
import { lockVariantCost } from "@/modules/inventory/variant-cost";
import { allocateLandedCost, DOCUMENT_KINDS, LANDED_COST_KINDS, landedCostUpdate, LC_WARNING_DAYS, lcExpiry, nextDocumentStatuses, nextLcStatuses, nextTradeStatuses, parseFxRate, toBdtMinor, TRADE_CURRENCIES } from "./rules";

type Tx = Prisma.TransactionClient;

export const TRADE_PAGE_SIZE = 50;

const LANDED_AUDIT = "trade.landed_cost_applied";

async function allow(actor: StaffActor, permission: "trade.view" | "trade.manage") {
  assertCan(actor, permission);
  await assertModuleEnabled(actor.businessId, "import-export");
  await assertWholeBusiness(actor);
}

const dateOrNull = (value: string) => (value ? dayToDate(value) : null);

/** A typed amount in minor units of its currency. */
function amountMinor(value: string, currency: string, field: string, { positive }: { positive: boolean }): bigint {
  const minor = value.trim() ? parseMajorToMinor(value, currency) : positive ? null : 0;
  if (minor === null || minor < 0 || (positive && minor === 0)) throw new ValidationError("Enter a valid amount.", { [field]: "Enter an amount like 1200 or 1200.50" });
  return BigInt(minor);
}

// ---------- Shipments ----------

const shipmentSchema = z.object({
  direction: z.enum(["IMPORT", "EXPORT"]),
  supplierId: z.string().trim().optional().default(""),
  purchaseOrderId: z.string().trim().optional().default(""),
  counterparty: z.string().trim().max(160).optional().default(""),
  expectedOn: optionalDay(),
  currency: z.enum(TRADE_CURRENCIES, "Choose a currency"),
  goodsValue: z.string().trim().max(30).optional().default(""),
  fxRate: z.string().trim().max(30).optional().default(""),
  note: z.string().trim().max(1000).optional().default(""),
});

async function shipmentData(actor: StaffActor, raw: unknown) {
  const input = shipmentSchema.parse(raw);
  if (input.direction === "EXPORT" && (input.supplierId || input.purchaseOrderId)) throw new ValidationError("Suppliers and purchase orders are for imports only.", { supplierId: "Imports only" });
  let supplierId = input.supplierId || null;
  if (input.purchaseOrderId) {
    const po = await db.purchaseOrder.findFirst({ where: { id: input.purchaseOrderId, businessId: actor.businessId }, select: { supplierId: true, status: true, warehouseId: true } });
    if (!po || po.status === "CANCELLED") throw new ValidationError("Choose a valid purchase order.", { purchaseOrderId: "Choose a purchase order" });
    await assertWarehouseAllowed(actor, po.warehouseId);
    if (supplierId && supplierId !== po.supplierId) throw new ValidationError("The purchase order belongs to another supplier.", { purchaseOrderId: "Another supplier's order" });
    supplierId = po.supplierId;
  } else if (supplierId) {
    const supplier = await db.supplier.findFirst({ where: { id: supplierId, businessId: actor.businessId }, select: { id: true } });
    if (!supplier) throw new ValidationError("Choose a valid supplier.", { supplierId: "Choose a supplier" });
  }
  let fxRate: string | null = null;
  if (input.fxRate) {
    if (input.currency === "BDT") throw new ValidationError("BDT needs no exchange rate.", { fxRate: "Leave blank for BDT" });
    fxRate = parseFxRate(input.fxRate);
    if (!fxRate) throw new ValidationError("Enter the exchange rate as BDT per 1 unit.", { fxRate: "Enter a rate like 121.50" });
  }
  return {
    direction: input.direction,
    supplierId,
    purchaseOrderId: input.purchaseOrderId || null,
    counterparty: input.counterparty || null,
    expectedOn: dateOrNull(input.expectedOn),
    currency: input.currency,
    goodsValueMinor: amountMinor(input.goodsValue, input.currency, "goodsValue", { positive: false }),
    fxRate,
    note: input.note || null,
  };
}

export async function listShipments(actor: StaffActor, filters: { direction?: string; status?: string; page?: number }) {
  await allow(actor, "trade.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const direction = (["IMPORT", "EXPORT"] as const).find((d) => d === filters.direction);
  const status = (["DRAFT", "IN_PROGRESS", "COMPLETED", "CANCELLED"] as const).find((s) => s === filters.status);
  const where: Prisma.ImportExportShipmentWhereInput = { businessId: actor.businessId, ...(direction ? { direction } : {}), ...(status ? { status } : {}) };
  const [rows, total] = await Promise.all([
    db.importExportShipment.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * TRADE_PAGE_SIZE,
      take: TRADE_PAGE_SIZE,
      select: { id: true, number: true, direction: true, status: true, counterparty: true, expectedOn: true, currency: true, goodsValueMinor: true, landedAppliedAt: true, supplier: { select: { name: true } }, purchaseOrder: { select: { number: true } } },
    }),
    db.importExportShipment.count({ where }),
  ]);
  return { rows: rows.map((r) => ({ ...r, goodsValueMinor: displayMinor(r.goodsValueMinor) })), total, page, pageCount: Math.max(1, Math.ceil(total / TRADE_PAGE_SIZE)) };
}

/** Supplier and purchase-order pickers. */
export async function listTradeOptions(actor: StaffActor) {
  await allow(actor, "trade.manage");
  const allowed = await scopedWarehouseIds(actor);
  const [suppliers, orders] = await Promise.all([
    db.supplier.findMany({ where: { businessId: actor.businessId, isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.purchaseOrder.findMany({
      where: { businessId: actor.businessId, status: { in: ["ORDERED", "PARTIALLY_RECEIVED", "RECEIVED"] }, ...(allowed ? { warehouseId: { in: allowed } } : {}) },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { id: true, number: true, supplier: { select: { name: true } } },
    }),
  ]);
  return { suppliers, orders: orders.map((o) => ({ id: o.id, label: `${o.number} · ${o.supplier.name}` })) };
}

export async function createShipment(actor: StaffActor, raw: unknown) {
  await allow(actor, "trade.manage");
  const data = await shipmentData(actor, raw);
  return db.$transaction(async (tx) => {
    const prefix = data.direction === "IMPORT" ? "IMP" : "EXP";
    const number = formatDocumentNumber(prefix, await nextSequenceValue(tx, actor.businessId, prefix));
    const shipment = await tx.importExportShipment.create({ data: { ...data, businessId: actor.businessId, number, createdById: actor.userId } });
    await recordAudit(tx, actor, { action: "trade.shipment_created", entityType: "ImportExportShipment", entityId: shipment.id, after: { number, ...data } });
    return { id: shipment.id };
  });
}

/** Locks the shipment row: cost items, the rate and "apply landed cost" never interleave. */
async function lockedShipment(tx: Tx, actor: StaffActor, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "import_export_shipments" WHERE "id" = ${id} AND "businessId" = ${actor.businessId} FOR UPDATE`;
  const shipment = await tx.importExportShipment.findFirst({ where: { id, businessId: actor.businessId } });
  if (!shipment) throw new NotFoundError("Shipment");
  return shipment;
}

export async function updateShipment(actor: StaffActor, id: string, raw: unknown) {
  await allow(actor, "trade.manage");
  const data = await shipmentData(actor, raw);
  await db.$transaction(async (tx) => {
    const before = await lockedShipment(tx, actor, id);
    if (before.status === "COMPLETED" || before.status === "CANCELLED") throw new ConflictError("Finished shipments cannot be edited.");
    if (before.landedAppliedAt) throw new ConflictError("Landed cost was already applied, so this shipment can no longer be edited.");
    if (before.direction !== data.direction) throw new ValidationError("The direction cannot change.", { direction: "Cannot change" });
    if (before.currency !== data.currency) {
      const foreign = await tx.landedCostItem.count({ where: { shipmentId: id, currency: { not: "BDT" } } });
      if (foreign > 0) throw new ValidationError("Remove the cost items in the old currency first.", { currency: "Cost items use the old currency" });
    }
    const updated = await tx.importExportShipment.updateMany({ where: { id, status: before.status, landedAppliedAt: null }, data });
    if (updated.count !== 1) throw new ConflictError("This shipment changed. Reload the page.");
    await recordAudit(tx, actor, { action: "trade.shipment_updated", entityType: "ImportExportShipment", entityId: id, before: { ...before, fxRate: before.fxRate?.toString() ?? null }, after: data });
  });
}

const moveSchema = z.object({ to: z.enum(["IN_PROGRESS", "COMPLETED", "CANCELLED"]), reason: z.string().trim().max(300).optional().default("") });

export async function moveShipment(actor: StaffActor, id: string, raw: unknown) {
  await allow(actor, "trade.manage");
  const input = moveSchema.parse(raw);
  if (input.to === "CANCELLED" && input.reason.length < 3) throw new ValidationError("Say why the shipment is cancelled.", { reason: "Enter a reason" });
  const required = input.to === "IN_PROGRESS" && (await approvalRequired(actor.businessId, "ImportExportShipment"));
  await db.$transaction(async (tx) => {
    const before = await lockedShipment(tx, actor, id);
    if (!nextTradeStatuses(before.status).includes(input.to)) throw new ConflictError("This shipment cannot move to that status.");
    await assertApprovedTx(tx, required, actor.businessId, "ImportExportShipment", before);
    if (input.to === "CANCELLED" && before.landedAppliedAt) throw new ConflictError("Landed cost was applied, so this shipment cannot be cancelled.");
    if (input.to === "COMPLETED" && before.currency !== "BDT" && !before.fxRate) throw new ValidationError("Enter the exchange rate before completing: it cannot be changed afterwards.");
    const updated = await tx.importExportShipment.updateMany({ where: { id, status: before.status }, data: { status: input.to } });
    if (updated.count !== 1) throw new ConflictError("This shipment changed. Reload the page.");
    await recordAudit(tx, actor, { action: "trade.shipment_status_changed", entityType: "ImportExportShipment", entityId: id, before: { status: before.status }, after: { status: input.to }, reason: input.reason || null });
  });
}

const appliedSchema = z.object({
  totalMinor: z.string(),
  lines: z.array(z.object({ sku: z.string(), receivedQty: z.number(), onHand: z.number(), unitsCarrying: z.number(), allocatedMinor: z.string(), appliedMinor: z.string(), costBeforeMinor: z.number().nullable(), costAfterMinor: z.number().nullable() })),
});

export interface LandedLine {
  sku: string;
  label: string;
  receivedQty: number;
  unitCostMinor: number;
  valueMinor: number;
  allocatedMinor: number;
}

export async function getShipment(actor: StaffActor, id: string) {
  await allow(actor, "trade.view");
  const found = await db.importExportShipment.findFirst({
    where: { id, businessId: actor.businessId },
    include: {
      supplier: { select: { name: true } },
      purchaseOrder: {
        select: {
          id: true,
          number: true,
          status: true,
          items: { orderBy: { variant: { sku: "asc" } }, select: { variantId: true, quantityOrdered: true, quantityReceived: true, unitCostMinor: true, variant: { select: { sku: true, title: true, product: { select: { title: true, productType: true } } } } } },
        },
      },
      tradeDocuments: { orderBy: { createdAt: "asc" } },
      lcDocumentReferences: { orderBy: { createdAt: "asc" } },
      landedCostItems: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!found) throw new NotFoundError("Shipment");
  const fxRate = found.fxRate?.toString() ?? null;
  const today = businessToday();
  const costItems = found.landedCostItems.map((c) => {
    const bdt = toBdtMinor(c.amountMinor, c.currency, fxRate);
    return { id: c.id, kind: c.kind, currency: c.currency, note: c.note, amountMinor: displayMinor(c.amountMinor), bdt };
  });
  const missingRate = costItems.some((c) => c.bdt === null);
  const total = costItems.reduce((sum, c) => sum + (c.bdt ?? BigInt(0)), BigInt(0));
  const received = (found.purchaseOrder?.items ?? []).filter((i) => i.quantityReceived > 0);
  // Allocated in the same order as applyLandedCost (by variant), so a rounding remainder lands on the same line the
  // owner was shown; the lines are still listed by SKU.
  const byVariant = [...received].sort((a, b) => (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0));
  const allocated = missingRate || total === BigInt(0) ? null : allocateLandedCost(total, byVariant);
  const parts = allocated ? received.map((i) => allocated[byVariant.indexOf(i)]!) : null;
  const lines: LandedLine[] = received.map((i, index) => ({
    sku: i.variant.sku,
    label: i.variant.product.productType === "SIMPLE" ? i.variant.product.title : `${i.variant.product.title} · ${i.variant.title}`,
    receivedQty: i.quantityReceived,
    unitCostMinor: i.unitCostMinor,
    valueMinor: displayMinor(BigInt(i.quantityReceived) * BigInt(i.unitCostMinor)),
    allocatedMinor: displayMinor(parts?.[index] ?? BigInt(0)),
  }));
  const blocked =
    found.direction !== "IMPORT" ? "Landed cost applies to imports only."
    : found.status !== "IN_PROGRESS" && found.status !== "COMPLETED" ? "Start the shipment first."
    : !found.purchaseOrder ? "Link a purchase order first."
    : costItems.length === 0 ? "Add at least one cost."
    : missingRate ? "Enter the exchange rate: some costs are in foreign currency."
    : received.length === 0 ? "Nothing on the purchase order has been received yet."
    : !parts ? "The received goods have no value to allocate by."
    : null;

  let applied: { totalMinor: number; lines: { sku: string; receivedQty: number; unitsCarrying: number; allocatedMinor: number; appliedMinor: number; costBeforeMinor: number | null; costAfterMinor: number | null }[] } | null = null;
  if (found.landedAppliedAt) {
    const log = await db.auditLog.findFirst({ where: { businessId: actor.businessId, entityType: "ImportExportShipment", entityId: id, action: LANDED_AUDIT }, orderBy: { createdAt: "desc" }, select: { after: true } });
    const parsed = appliedSchema.safeParse(log?.after);
    if (parsed.success) applied = { totalMinor: displayMinor(BigInt(parsed.data.totalMinor)), lines: parsed.data.lines.map((l) => ({ ...l, allocatedMinor: displayMinor(BigInt(l.allocatedMinor)), appliedMinor: displayMinor(BigInt(l.appliedMinor)) })) };
  }
  const goodsBdt = toBdtMinor(found.goodsValueMinor, found.currency, fxRate);
  return {
    id: found.id,
    number: found.number,
    direction: found.direction,
    status: found.status,
    supplierId: found.supplierId,
    supplier: found.supplier,
    purchaseOrder: found.purchaseOrder ? { id: found.purchaseOrder.id, number: found.purchaseOrder.number, status: found.purchaseOrder.status } : null,
    counterparty: found.counterparty,
    expectedOn: found.expectedOn,
    currency: found.currency,
    goodsValueMinor: displayMinor(found.goodsValueMinor),
    goodsValueBdtMinor: goodsBdt === null ? null : displayMinor(goodsBdt),
    fxRate,
    landedAppliedAt: found.landedAppliedAt,
    note: found.note,
    documents: found.tradeDocuments,
    lcs: found.lcDocumentReferences.map((l) => ({ ...l, amountMinor: displayMinor(l.amountMinor), expiry: lcExpiry({ status: l.status, expiresOn: l.expiresOn ? dateToDay(l.expiresOn) : null }, today) })),
    costItems: costItems.map(({ bdt, ...c }) => ({ ...c, bdtMinor: bdt === null ? null : displayMinor(bdt) })),
    landed: { totalMinor: displayMinor(total), lines, blocked, fullyReceived: (found.purchaseOrder?.items ?? []).every((i) => i.quantityReceived >= i.quantityOrdered), applied },
  };
}

// ---------- Trade documents ----------

const documentSchema = z.object({
  kind: z.enum(DOCUMENT_KINDS, "Choose the document"),
  reference: z.string().trim().max(120).optional().default(""),
  documentDate: optionalDay(),
  note: z.string().trim().max(500).optional().default(""),
});

export async function addTradeDocument(actor: StaffActor, shipmentId: string, raw: unknown) {
  await allow(actor, "trade.manage");
  const input = documentSchema.parse(raw);
  await db.$transaction(async (tx) => {
    const shipment = await lockedShipment(tx, actor, shipmentId);
    if (shipment.status === "CANCELLED") throw new ConflictError("This shipment is cancelled.");
    const doc = await tx.tradeDocument.create({ data: { businessId: actor.businessId, shipmentId, kind: input.kind, reference: input.reference || null, documentDate: dateOrNull(input.documentDate), note: input.note || null } });
    await recordAudit(tx, actor, { action: "trade.document_added", entityType: "ImportExportShipment", entityId: shipmentId, after: { documentId: doc.id, ...input } });
  });
}

const documentMoveSchema = z.object({ to: z.enum(["RECEIVED", "VERIFIED", "REJECTED"], "Choose a status"), reference: z.string().trim().max(120).optional().default("") });

/** Records our own check of a document; it certifies nothing outside this business. */
export async function moveTradeDocument(actor: StaffActor, documentId: string, raw: unknown) {
  await allow(actor, "trade.manage");
  const input = documentMoveSchema.parse(raw);
  await db.$transaction(async (tx) => {
    const doc = await tx.tradeDocument.findFirst({ where: { id: documentId, businessId: actor.businessId } });
    if (!doc) throw new NotFoundError("Document");
    if (!nextDocumentStatuses(doc.status).includes(input.to)) throw new ConflictError("This document cannot move to that status.");
    const reference = input.reference || doc.reference;
    const updated = await tx.tradeDocument.updateMany({ where: { id: doc.id, status: doc.status }, data: { status: input.to, reference } });
    if (updated.count !== 1) throw new ConflictError("This document changed. Reload the page.");
    await recordAudit(tx, actor, { action: "trade.document_status_changed", entityType: "ImportExportShipment", entityId: doc.shipmentId, before: { documentId, kind: doc.kind, status: doc.status, reference: doc.reference }, after: { documentId, status: input.to, reference } });
  });
}

// ---------- LC references ----------

const lcSchema = z.object({
  lcNumber: z.string().trim().min(2, "Enter the LC number").max(80),
  bankName: z.string().trim().min(2, "Enter the bank").max(120),
  currency: z.enum(TRADE_CURRENCIES, "Choose a currency"),
  amount: z.string().trim().max(30),
  issuedOn: optionalDay(),
  expiresOn: optionalDay(),
  shipmentId: z.string().trim().optional().default(""),
  note: z.string().trim().max(500).optional().default(""),
});

export async function saveLc(actor: StaffActor, id: string | null, raw: unknown) {
  await allow(actor, "trade.manage");
  const input = lcSchema.parse(raw);
  if (input.issuedOn && input.expiresOn && input.expiresOn < input.issuedOn) throw new ValidationError("The expiry date cannot be before the issue date.", { expiresOn: "Choose a later date" });
  const data = {
    lcNumber: input.lcNumber,
    bankName: input.bankName,
    currency: input.currency,
    amountMinor: amountMinor(input.amount, input.currency, "amount", { positive: true }),
    issuedOn: dateOrNull(input.issuedOn),
    expiresOn: dateOrNull(input.expiresOn),
    shipmentId: input.shipmentId || null,
    note: input.note || null,
  };
  try {
    await db.$transaction(async (tx) => {
      const before = id ? await tx.lcDocumentReference.findFirst({ where: { id, businessId: actor.businessId } }) : null;
      if (id && !before) throw new NotFoundError("LC reference");
      if (before && before.status !== "REQUESTED" && before.status !== "OPENED") throw new ConflictError("Closed and cancelled LC references cannot be edited.");
      if (before?.status === "OPENED" && !data.issuedOn) throw new ValidationError("An opened LC needs its issue date.", { issuedOn: "Enter the issue date" });
      if (data.shipmentId && data.shipmentId !== before?.shipmentId) {
        const shipment = await tx.importExportShipment.findFirst({ where: { id: data.shipmentId, businessId: actor.businessId, status: { not: "CANCELLED" } }, select: { id: true } });
        if (!shipment) throw new ValidationError("Choose a valid shipment.", { shipmentId: "Choose a shipment" });
      }
      let savedId: string;
      if (before) {
        const updated = await tx.lcDocumentReference.updateMany({ where: { id: before.id, status: before.status }, data });
        if (updated.count !== 1) throw new ConflictError("This LC reference changed. Reload the page.");
        savedId = before.id;
      } else {
        savedId = (await tx.lcDocumentReference.create({ data: { ...data, businessId: actor.businessId } })).id;
      }
      await recordAudit(tx, actor, { action: before ? "trade.lc_updated" : "trade.lc_created", entityType: "LcDocumentReference", entityId: savedId, before: before ?? undefined, after: data });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ValidationError("This LC number is already recorded.", { lcNumber: "Already recorded" });
    throw error;
  }
}

const lcMoveSchema = z.object({ to: z.enum(["OPENED", "CLOSED", "CANCELLED"], "Choose a status") });

export async function moveLc(actor: StaffActor, id: string, raw: unknown) {
  await allow(actor, "trade.manage");
  const { to } = lcMoveSchema.parse(raw);
  await db.$transaction(async (tx) => {
    const lc = await tx.lcDocumentReference.findFirst({ where: { id, businessId: actor.businessId } });
    if (!lc) throw new NotFoundError("LC reference");
    if (!nextLcStatuses(lc.status).includes(to)) throw new ConflictError("This LC reference cannot move to that status.");
    if (to === "OPENED" && !lc.issuedOn) throw new ValidationError("Enter the issue date before marking the LC as opened.");
    const updated = await tx.lcDocumentReference.updateMany({ where: { id, status: lc.status }, data: { status: to } });
    if (updated.count !== 1) throw new ConflictError("This LC reference changed. Reload the page.");
    await recordAudit(tx, actor, { action: "trade.lc_status_changed", entityType: "LcDocumentReference", entityId: id, before: { status: lc.status }, after: { status: to } });
  });
}

export async function listLcs(actor: StaffActor) {
  await allow(actor, "trade.view");
  const rows = await db.lcDocumentReference.findMany({ where: { businessId: actor.businessId }, orderBy: [{ status: "asc" }, { expiresOn: "asc" }, { createdAt: "desc" }], take: 300, include: { shipment: { select: { id: true, number: true } } } });
  const today = businessToday();
  return rows.map((l) => ({ ...l, amountMinor: displayMinor(l.amountMinor), expiry: lcExpiry({ status: l.status, expiresOn: l.expiresOn ? dateToDay(l.expiresOn) : null }, today) }));
}

/**
 * Open or requested LCs that have expired or expire within LC_WARNING_DAYS.
 * Those still to expire come first, soonest first, then the most recently expired,
 * so long-expired references cannot push upcoming expiries off the list.
 */
export async function listExpiringLcs(actor: StaffActor) {
  await allow(actor, "trade.view");
  const today = businessToday();
  const base = { businessId: actor.businessId, status: { in: ["REQUESTED" as const, "OPENED" as const] } };
  const select = { id: true, lcNumber: true, bankName: true, expiresOn: true, status: true, shipment: { select: { id: true, number: true } } } as const;
  const [upcoming, expired] = await Promise.all([
    db.lcDocumentReference.findMany({ where: { ...base, expiresOn: { gte: dayToDate(today), lte: dayToDate(addDays(today, LC_WARNING_DAYS)) } }, orderBy: { expiresOn: "asc" }, take: 200, select }),
    db.lcDocumentReference.findMany({ where: { ...base, expiresOn: { lt: dayToDate(today) } }, orderBy: { expiresOn: "desc" }, take: 50, select }),
  ]);
  return [...upcoming, ...expired].map((l) => ({ ...l, expiry: lcExpiry({ status: l.status, expiresOn: l.expiresOn ? dateToDay(l.expiresOn) : null }, today) }));
}

/** Shipments an LC can be attached to. */
export async function listShipmentOptions(actor: StaffActor) {
  await allow(actor, "trade.manage");
  return db.importExportShipment.findMany({ where: { businessId: actor.businessId, status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, take: 200, select: { id: true, number: true } });
}

// ---------- Landed cost ----------

const costSchema = z.object({
  kind: z.enum(LANDED_COST_KINDS, "Choose the cost"),
  currency: z.enum(TRADE_CURRENCIES, "Choose a currency"),
  amount: z.string().trim().max(30),
  note: z.string().trim().max(300).optional().default(""),
});

async function costsOpen(tx: Tx, actor: StaffActor, shipmentId: string) {
  const shipment = await lockedShipment(tx, actor, shipmentId);
  if (shipment.landedAppliedAt) throw new ConflictError("Landed cost was already applied, so its items are fixed.");
  if (shipment.status === "CANCELLED") throw new ConflictError("This shipment is cancelled.");
  return shipment;
}

export async function addLandedCost(actor: StaffActor, shipmentId: string, raw: unknown) {
  await allow(actor, "trade.manage");
  const input = costSchema.parse(raw);
  const amount = amountMinor(input.amount, input.currency, "amount", { positive: true });
  await db.$transaction(async (tx) => {
    const shipment = await costsOpen(tx, actor, shipmentId);
    if (input.currency !== "BDT" && input.currency !== shipment.currency) throw new ValidationError(`Enter costs in BDT or ${shipment.currency}: only that exchange rate is recorded.`, { currency: `BDT or ${shipment.currency}` });
    const item = await tx.landedCostItem.create({ data: { businessId: actor.businessId, shipmentId, kind: input.kind, currency: input.currency, amountMinor: amount, note: input.note || null, recordedById: actor.userId } });
    await recordAudit(tx, actor, { action: "trade.landed_cost_added", entityType: "ImportExportShipment", entityId: shipmentId, after: { itemId: item.id, kind: input.kind, currency: input.currency, amountMinor: amount, note: input.note } });
  });
}

export async function removeLandedCost(actor: StaffActor, shipmentId: string, itemId: string) {
  await allow(actor, "trade.manage");
  await db.$transaction(async (tx) => {
    await costsOpen(tx, actor, shipmentId);
    const item = await tx.landedCostItem.findFirst({ where: { id: itemId, shipmentId, businessId: actor.businessId } });
    if (!item) throw new NotFoundError("Cost item");
    await tx.landedCostItem.delete({ where: { id: item.id } });
    await recordAudit(tx, actor, { action: "trade.landed_cost_removed", entityType: "ImportExportShipment", entityId: shipmentId, before: { itemId, kind: item.kind, currency: item.currency, amountMinor: item.amountMinor, note: item.note } });
  });
}

const applySchema = z.object({ /** The BDT total shown in the confirmation. */ confirmedTotalMinor: z.string().regex(/^\d{1,18}$/, "Reload the page") });

/**
 * Adds the landed cost to the average cost of received units that are still on hand. Runs once per
 * shipment: later receipts of the same order are not included and cost items become fixed.
 */
export async function applyLandedCost(actor: StaffActor, shipmentId: string, raw: unknown) {
  await allow(actor, "trade.manage");
  const input = applySchema.parse(raw);
  const scope = await db.importExportShipment.findFirst({ where: { id: shipmentId, businessId: actor.businessId }, select: { purchaseOrder: { select: { warehouseId: true } } } });
  if (!scope) throw new NotFoundError("Shipment");
  if (scope.purchaseOrder) await assertWarehouseAllowed(actor, scope.purchaseOrder.warehouseId);
  return db.$transaction(async (tx) => {
    const shipment = await lockedShipment(tx, actor, shipmentId);
    if (shipment.direction !== "IMPORT" || !shipment.purchaseOrderId) throw new ConflictError("Landed cost needs an import linked to a purchase order.");
    const claimed = await tx.importExportShipment.updateMany({ where: { id: shipmentId, status: { in: ["IN_PROGRESS", "COMPLETED"] }, landedAppliedAt: null }, data: { landedAppliedAt: new Date() } });
    if (claimed.count !== 1) throw new ConflictError("Landed cost was already applied, or the shipment is not in progress.");
    const fxRate = shipment.fxRate?.toString() ?? null;
    const items = await tx.landedCostItem.findMany({ where: { shipmentId }, select: { currency: true, amountMinor: true } });
    let total = BigInt(0);
    for (const item of items) {
      const bdt = toBdtMinor(item.amountMinor, item.currency, fxRate);
      if (bdt === null) throw new ValidationError("Enter the exchange rate first: some costs are in foreign currency.");
      total += bdt;
    }
    if (total === BigInt(0)) throw new ValidationError("Add at least one cost first.");
    if (total.toString() !== input.confirmedTotalMinor) throw new ConflictError("The costs changed since you opened this page. Check the new total.");
    const lines = await tx.purchaseOrderItem.findMany({
      where: { purchaseOrderId: shipment.purchaseOrderId, purchaseOrder: { businessId: actor.businessId }, quantityReceived: { gt: 0 } },
      orderBy: { variantId: "asc" },
      select: { variantId: true, quantityReceived: true, unitCostMinor: true, variant: { select: { sku: true } } },
    });
    if (lines.length === 0) throw new ConflictError("Nothing on the purchase order has been received yet.");
    const parts = allocateLandedCost(total, lines);
    if (!parts) throw new ConflictError("The received goods have no value to allocate by.");
    const applied: { variantId: string; sku: string; receivedQty: number; onHand: number; unitsCarrying: number; allocatedMinor: bigint; appliedMinor: bigint; costBeforeMinor: number | null; costAfterMinor: number | null }[] = [];
    for (const [index, line] of lines.entries()) {
      const variant = await lockVariantCost(tx, actor.businessId, line.variantId);
      const allocatedMinor = parts[index]!;
      const change = landedCostUpdate({ costMinor: variant.costMinor ?? line.unitCostMinor, onHand: variant.onHand, receivedQty: line.quantityReceived, allocatedMinor });
      let costAfter = variant.costMinor;
      if (change.unitsCarrying > 0) {
        if (change.costAfterMinor > BigInt(MAX_STORED_MINOR)) throw new DomainError(`The new cost of ${line.variant.sku} is too large to record.`, "TOO_LARGE");
        costAfter = Number(change.costAfterMinor);
        await tx.productVariant.update({ where: { id: line.variantId }, data: { costMinor: costAfter } });
      }
      applied.push({ variantId: line.variantId, sku: line.variant.sku, receivedQty: line.quantityReceived, onHand: variant.onHand, unitsCarrying: change.unitsCarrying, allocatedMinor, appliedMinor: change.appliedMinor, costBeforeMinor: variant.costMinor, costAfterMinor: costAfter });
    }
    if (applied.every((l) => l.unitsCarrying === 0)) throw new ConflictError("None of the received units are on hand any more, so there is no stock cost to update.");
    await recordAudit(tx, actor, {
      action: LANDED_AUDIT,
      entityType: "ImportExportShipment",
      entityId: shipmentId,
      before: { lines: applied.map((l) => ({ sku: l.sku, costMinor: l.costBeforeMinor })) },
      after: { totalMinor: total, fxRate, lines: applied },
    });
  }, HEAVY_TRANSACTION);
}
