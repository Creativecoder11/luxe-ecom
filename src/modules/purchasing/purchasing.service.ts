import "server-only";
import { z } from "zod";
import type { Prisma, PurchaseOrderStatus } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { parseMajorToMinor } from "@/lib/money";
import { normalizeBdMobile } from "@/lib/phone";
import { approvalRequired, assertApprovedTx } from "@/modules/approvals/requirement";
import { recordAudit } from "@/modules/audit/service";
import { assertNotLocationLimited } from "@/modules/finance/scope";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertWarehouseAllowed, scopedWarehouseIds } from "@/modules/identity/scope";
import { applyMovement } from "@/modules/inventory/ledger";
import { lockVariantCost } from "@/modules/inventory/variant-cost";
import { chooseWarehouse } from "@/modules/inventory/warehouse-choice";
import { movingAverageCost } from "./costing";
import { supplierPerformance } from "./supplier-performance.rules";
import { lineVat, stockUnitCost, sumVat, termsFromPolicy, type LineVat, type PurchaseVatPolicy, type PurchaseVatTerms } from "./purchase-vat.rules";
import { isVatRounding } from "./vat-rounding";
import { businessToday } from "@/lib/calendar-day";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { POLICIES } from "@/modules/policies/rules";

/** The owner's active, started "VAT on purchases" policy as order terms, with its version; null = no VAT is recorded (D-072). */
async function activePurchaseVat(businessId: string): Promise<{ terms: PurchaseVatTerms; version: number } | null> {
  const row = await orIfTableMissing((client) => client.businessPolicy.findFirst({ where: { businessId, key: "purchase_vat", enabled: true }, select: { config: true, version: true } }), null);
  const parsed = row ? POLICIES.purchase_vat.schema.safeParse(row.config) : null;
  if (!row || !parsed?.success || parsed.data.effectiveFrom > businessToday()) return null;
  return { terms: termsFromPolicy(parsed.data as unknown as PurchaseVatPolicy), version: row.version };
}

/** The VAT terms an order was created with; null for orders without (before the policy, or the migration). */
async function orderVatTerms(purchaseOrderId: string): Promise<PurchaseVatTerms | null> {
  const row = await orIfTableMissing((client) => client.purchaseOrderVat.findUnique({ where: { purchaseOrderId } }), null);
  if (!row || !isVatRounding(row.rounding) || (row.treatment !== "EXCLUSIVE" && row.treatment !== "INCLUSIVE")) return null;
  return { treatment: row.treatment, rateBasisPoints: row.rateBasisPoints, recoveryBasisPoints: row.recoveryBasisPoints, rounding: row.rounding };
}

/** The order's VAT terms and the VAT recorded on each of its receipts (D-072); null when the order has none. */
export async function getPurchaseOrderVat(actor: StaffActor, id: string) {
  await allow(actor, "purchasing.view");
  const po = await ownedPurchaseOrder(actor, id);
  const terms = await orderVatTerms(po.id);
  if (!terms) return null;
  const receipts = await orIfTableMissing((client) => client.goodsReceiptVat.findMany({ where: { receipt: { purchaseOrderId: po.id } }, include: { receipt: { select: { number: true } } } }), []);
  return { terms, receipts: receipts.map((r) => ({ number: r.receipt.number, netMinor: Number(r.netMinor), vatMinor: Number(r.vatMinor), recoverableMinor: Number(r.recoverableMinor) })) };
}

/** Permission, then S5.4 (D-077): purchases belong to no retail location, so location-limited staff cannot use them. */
async function allow(actor: StaffActor, permission: "purchasing.view" | "purchasing.manage" | "purchasing.approve") {
  assertCan(actor, permission);
  await assertNotLocationLimited(actor);
}

// ---------- Suppliers ----------

export const supplierSchema = z.object({
  name: z.string().trim().min(2, "Enter the supplier name").max(120),
  contactName: z.string().trim().max(120).optional().default(""),
  phone: z.string().trim().max(30).optional().default(""),
  email: z.union([z.literal(""), z.email("Enter a valid email")]).optional().default(""),
  address: z.string().trim().max(500).optional().default(""),
  notes: z.string().trim().max(1000).optional().default(""),
  isActive: z.boolean().default(true),
});

export async function listSuppliers(actor: StaffActor, options: { includeInactive?: boolean } = {}) {
  await allow(actor, "purchasing.view");
  return db.supplier.findMany({
    where: { businessId: actor.businessId, ...(options.includeInactive ? {} : { isActive: true }) },
    orderBy: { name: "asc" },
    include: { _count: { select: { purchaseOrders: true } } },
  });
}

export const SUPPLIERS_PAGE_SIZE = 50;

/** One page of suppliers for the suppliers screen (inactive ones included). */
export async function listSuppliersPage(actor: StaffActor, filters: { q?: string; page?: number }) {
  await allow(actor, "purchasing.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const q = filters.q?.trim();
  const where: Prisma.SupplierWhereInput = {
    businessId: actor.businessId,
    ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { contactName: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }, { email: { contains: q, mode: "insensitive" } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.supplier.findMany({ where, orderBy: [{ isActive: "desc" }, { name: "asc" }, { id: "asc" }], skip: (page - 1) * SUPPLIERS_PAGE_SIZE, take: SUPPLIERS_PAGE_SIZE, include: { _count: { select: { purchaseOrders: true } } } }),
    db.supplier.count({ where }),
  ]);
  return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / SUPPLIERS_PAGE_SIZE)) };
}

export async function getSupplier(actor: StaffActor, id: string) {
  await allow(actor, "purchasing.view");
  return db.supplier.findFirst({ where: { id, businessId: actor.businessId } });
}

export async function saveSupplier(actor: StaffActor, id: string | null, raw: unknown) {
  await allow(actor, "purchasing.manage");
  const input = supplierSchema.parse(raw);
  let phone: string | null = null;
  if (input.phone) {
    const parsed = normalizeBdMobile(input.phone);
    phone = parsed.ok ? parsed.e164 : input.phone; // suppliers may use landlines or foreign numbers
  }
  const existing = id ? await db.supplier.findFirst({ where: { id, businessId: actor.businessId } }) : null;
  if (id && !existing) throw new NotFoundError("Supplier");
  const data = {
    name: input.name,
    contactName: input.contactName || null,
    phone,
    email: input.email || null,
    address: input.address || null,
    notes: input.notes || null,
    isActive: input.isActive,
  };
  return db.$transaction(async (tx) => {
    const saved = existing ? await tx.supplier.update({ where: { id: existing.id }, data }) : await tx.supplier.create({ data: { ...data, businessId: actor.businessId } });
    await recordAudit(tx, actor, { action: existing ? "supplier.updated" : "supplier.created", entityType: "Supplier", entityId: saved.id, before: existing ?? undefined, after: data });
    return saved;
  });
}

// ---------- Purchase orders ----------

const lineSchema = z.object({
  variantId: z.string().min(1),
  quantity: z.coerce.number().int("Whole units only").min(1, "At least 1").max(1_000_000),
  unitCost: z.string().trim(),
});

export const purchaseOrderSchema = z.object({
  supplierId: z.string().min(1, "Choose a supplier"),
  /** Where the goods are received; the actor's first warehouse when left out. */
  warehouseId: z.string().optional(),
  expectedAt: z.string().trim().optional().default(""),
  notes: z.string().trim().max(1000).optional().default(""),
  items: z.array(lineSchema).min(1, "Add at least one item").max(200),
});

async function validateLines(actor: StaffActor, items: z.output<typeof purchaseOrderSchema>["items"]) {
  const errors: Record<string, string> = {};
  const ids = items.map((i) => i.variantId);
  if (new Set(ids).size !== ids.length) errors.items = "Each product variant can appear once; combine the quantities.";
  const variants = await db.productVariant.findMany({ where: { id: { in: ids }, businessId: actor.businessId }, select: { id: true, product: { select: { productType: true } } } });
  if (variants.some((v) => v.product.productType === "BUNDLE")) errors.items = "A bundle cannot be purchased. Order the products it contains.";
  if (variants.length !== new Set(ids).size) errors.items = "One of the items is not a valid product variant.";
  const lines = items.map((item, i) => {
    const cost = parseMajorToMinor(item.unitCost);
    if (cost === null || cost < 0) errors[`items.${i}.unitCost`] = "Enter a unit cost like 450 or 450.50";
    return { variantId: item.variantId, quantityOrdered: item.quantity, unitCostMinor: cost ?? 0 };
  });
  if (Object.keys(errors).length) throw new ValidationError("Please correct the highlighted fields.", errors);
  return lines;
}

function parseDate(value: string): Date | null {
  if (!value) return null;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new ValidationError("Enter a valid date.", { expectedAt: "Enter a valid date" });
  return d;
}

export async function createPurchaseOrder(actor: StaffActor, raw: unknown) {
  await allow(actor, "purchasing.manage");
  const input = purchaseOrderSchema.parse(raw);
  const supplier = await db.supplier.findFirst({ where: { id: input.supplierId, businessId: actor.businessId, isActive: true } });
  if (!supplier) throw new ValidationError("Choose an active supplier.", { supplierId: "Choose an active supplier" });
  const lines = await validateLines(actor, input.items);
  const { id: warehouseId, name: warehouse } = await chooseWarehouse(actor, input.warehouseId);
  const vat = await activePurchaseVat(actor.businessId);
  return db.$transaction(async (tx) => {
    const number = formatDocumentNumber("PO", await nextSequenceValue(tx, actor.businessId, "PO"));
    const po = await tx.purchaseOrder.create({
      data: {
        businessId: actor.businessId,
        number,
        supplierId: supplier.id,
        warehouseId,
        expectedAt: parseDate(input.expectedAt),
        notes: input.notes || null,
        createdById: actor.userId,
        items: { create: lines },
      },
    });
    // D-072: the order keeps the VAT terms in force when it was created; later policy changes do not alter it.
    if (vat) await tx.purchaseOrderVat.create({ data: { purchaseOrderId: po.id, ...vat.terms, policyVersion: vat.version } });
    await recordAudit(tx, actor, { action: "purchase_order.created", entityType: "PurchaseOrder", entityId: po.id, after: { number, supplier: supplier.name, warehouse, lines, ...(vat ? { vat: vat.terms } : {}) } });
    return po;
  });
}

const versionSchema = z.object({ version: z.iso.datetime({ message: "Please reload the page and try again" }) });

/**
 * Changes a draft. An approval request made before counts as out of date afterwards (updatedAt), so nobody
 * approves something they did not see.
 */
export async function updatePurchaseOrder(actor: StaffActor, id: string, raw: unknown): Promise<void> {
  await allow(actor, "purchasing.manage");
  const input = purchaseOrderSchema.parse(raw);
  const { version } = versionSchema.parse(raw);
  const before = await ownedPurchaseOrder(actor, id);
  const supplier = await db.supplier.findFirst({ where: { id: input.supplierId, businessId: actor.businessId, OR: [{ isActive: true }, { id: before.supplierId }] } });
  if (!supplier) throw new ValidationError("Choose an active supplier.", { supplierId: "Choose an active supplier" });
  const lines = await validateLines(actor, input.items);
  const warehouse = input.warehouseId && input.warehouseId !== before.warehouseId ? await chooseWarehouse(actor, input.warehouseId) : before.warehouse;
  await db.$transaction(async (tx) => {
    const updated = await tx.purchaseOrder.updateMany({
      where: { id, businessId: actor.businessId, status: "DRAFT", updatedAt: new Date(version) },
      data: { supplierId: supplier.id, warehouseId: warehouse.id, expectedAt: parseDate(input.expectedAt), notes: input.notes || null },
    });
    if (updated.count !== 1) throw new ConflictError("This purchase order was placed or changed meanwhile. Reload the page.");
    await tx.purchaseOrderItem.deleteMany({ where: { purchaseOrderId: id } });
    await tx.purchaseOrderItem.createMany({ data: lines.map((l) => ({ ...l, purchaseOrderId: id })) });
    await recordAudit(tx, actor, {
      action: "purchase_order.updated",
      entityType: "PurchaseOrder",
      entityId: id,
      before: { supplier: before.supplier.name, warehouse: before.warehouse.name, lines: before.items.map((i) => ({ variantId: i.variantId, quantityOrdered: i.quantityOrdered, unitCostMinor: i.unitCostMinor })) },
      after: { supplier: supplier.name, warehouse: warehouse.name, lines },
    });
  });
}

/** Purchase orders of the actor's warehouses (SRS §5). */
async function purchaseOrderScope(actor: StaffActor): Promise<Prisma.PurchaseOrderWhereInput> {
  const ids = await scopedWarehouseIds(actor);
  return ids ? { warehouseId: { in: ids } } : {};
}

async function ownedPurchaseOrder(actor: StaffActor, id: string) {
  const po = await db.purchaseOrder.findFirst({
    where: { AND: [{ id, businessId: actor.businessId }, await purchaseOrderScope(actor)] },
    include: {
      warehouse: { select: { id: true, name: true } }, items: { include: { variant: { select: { sku: true, title: true, product: { select: { id: true, title: true } } } } } }, supplier: true, receipts: { orderBy: { receivedAt: "desc" } } },
  });
  if (!po) throw new NotFoundError("Purchase order");
  return po;
}

export async function getPurchaseOrder(actor: StaffActor, id: string) {
  await allow(actor, "purchasing.view");
  return ownedPurchaseOrder(actor, id);
}

export const PURCHASE_ORDERS_PAGE_SIZE = 50;
const PO_STATUSES: readonly PurchaseOrderStatus[] = ["DRAFT", "ORDERED", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"];

export interface PurchaseOrderFilters {
  /** Order number, supplier name or an item's SKU. */
  q?: string;
  status?: string;
  supplierId?: string;
  page?: number;
}

export async function listPurchaseOrders(actor: StaffActor, filters: PurchaseOrderFilters = {}) {
  await allow(actor, "purchasing.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const q = filters.q?.trim();
  const status = PO_STATUSES.find((s) => s === filters.status);
  const where: Prisma.PurchaseOrderWhereInput = {
    businessId: actor.businessId,
    AND: [await purchaseOrderScope(actor)],
    ...(status ? { status } : {}),
    ...(filters.supplierId ? { supplierId: filters.supplierId } : {}),
    ...(q
      ? {
          OR: [
            { number: { contains: q, mode: "insensitive" } },
            { supplier: { name: { contains: q, mode: "insensitive" } } },
            { items: { some: { variant: { sku: { contains: q, mode: "insensitive" } } } } },
          ],
        }
      : {}),
  };
  const [rows, total] = await Promise.all([
    db.purchaseOrder.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PURCHASE_ORDERS_PAGE_SIZE,
      take: PURCHASE_ORDERS_PAGE_SIZE,
      include: { supplier: { select: { id: true, name: true } }, items: { select: { quantityOrdered: true, quantityReceived: true, unitCostMinor: true } } },
    }),
    db.purchaseOrder.count({ where }),
  ]);
  return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / PURCHASE_ORDERS_PAGE_SIZE)) };
}

const PERFORMANCE_ORDERS = 500;

/** A supplier's figures over their latest orders (of the actor's warehouses), newest first. */
export async function getSupplierPerformance(actor: StaffActor, supplierId: string) {
  await allow(actor, "purchasing.view");
  const supplier = await db.supplier.findFirst({ where: { id: supplierId, businessId: actor.businessId } });
  if (!supplier) throw new NotFoundError("Supplier");
  const orders = await db.purchaseOrder.findMany({
    where: { AND: [{ businessId: actor.businessId, supplierId }, await purchaseOrderScope(actor)] },
    orderBy: { createdAt: "desc" },
    take: PERFORMANCE_ORDERS,
    select: {
      id: true, number: true, status: true, orderedAt: true, expectedAt: true, createdAt: true,
      items: { select: { quantityOrdered: true, quantityReceived: true, unitCostMinor: true } },
      receipts: { select: { receivedAt: true, items: { select: { quantity: true, unitCostMinor: true } } } },
    },
  });
  const facts = orders.map((o) => ({ ...o, receipts: o.receipts.map((r) => ({ receivedAt: r.receivedAt, valueMinor: r.items.reduce((n, i) => n + i.quantity * i.unitCostMinor, 0) })) }));
  return {
    supplier,
    performance: supplierPerformance(facts),
    truncated: orders.length === PERFORMANCE_ORDERS,
    recent: orders.slice(0, 20).map((o) => ({ id: o.id, number: o.number, status: o.status, createdAt: o.createdAt, expectedAt: o.expectedAt, totalMinor: o.items.reduce((n, i) => n + i.quantityOrdered * i.unitCostMinor, 0) })),
  };
}

/** Approves a draft and sends it to the supplier (separate permission from creating it). */
export async function placePurchaseOrder(actor: StaffActor, id: string) {
  await allow(actor, "purchasing.approve");
  const po = await ownedPurchaseOrder(actor, id);
  if (po.status !== "DRAFT") throw new ConflictError("Only draft purchase orders can be placed.");
  const required = await approvalRequired(actor.businessId, "PurchaseOrder");
  await db.$transaction(async (tx) => {
    await assertApprovedTx(tx, required, actor.businessId, "PurchaseOrder", po);
    // The draft that was read is the one that is placed: an edit in between is not approved unseen.
    const placed = await tx.purchaseOrder.updateMany({ where: { id, status: "DRAFT", updatedAt: po.updatedAt }, data: { status: "ORDERED", orderedAt: new Date() } });
    if (placed.count !== 1) throw new ConflictError("This purchase order was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "purchase_order.placed", entityType: "PurchaseOrder", entityId: id, before: { status: "DRAFT" }, after: { status: "ORDERED" } });
  });
}

export async function cancelPurchaseOrder(actor: StaffActor, id: string, reason: string) {
  await allow(actor, "purchasing.manage");
  const po = await ownedPurchaseOrder(actor, id);
  if (!["DRAFT", "ORDERED"].includes(po.status)) throw new ConflictError("Purchase orders with received goods cannot be cancelled.");
  await db.$transaction(async (tx) => {
    const cancelled = await tx.purchaseOrder.updateMany({ where: { id, status: po.status }, data: { status: "CANCELLED" } });
    if (cancelled.count !== 1) throw new ConflictError("This purchase order was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "purchase_order.cancelled", entityType: "PurchaseOrder", entityId: id, before: { status: po.status }, after: { status: "CANCELLED" }, reason: reason || null });
  });
}

export const receiveSchema = z.object({
  notes: z.string().trim().max(1000).optional().default(""),
  /** seenRemaining: what was left to receive when the form was shown, so one delivery is not booked twice. */
  lines: z.array(z.object({ itemId: z.string(), quantity: z.coerce.number().int("Whole units only").min(0), seenRemaining: z.coerce.number().int().optional() })).min(1),
});

/**
 * Receives goods against an ordered PO: stock RECEIPT movements, moving-average cost update and
 * received quantities, all in one transaction. Over-receiving is rejected.
 */
export async function receivePurchaseOrder(actor: StaffActor, id: string, raw: unknown) {
  await allow(actor, "purchasing.manage");
  const input = receiveSchema.parse(raw);
  const po = await ownedPurchaseOrder(actor, id);
  await assertWarehouseAllowed(actor, po.warehouseId);
  const lines = input.lines.filter((l) => l.quantity > 0);
  if (lines.length === 0) throw new ValidationError("Enter a received quantity for at least one item.");
  if (new Set(lines.map((l) => l.itemId)).size !== lines.length) throw new ValidationError("Enter each item once.");
  // Read before the transaction: a missing table (migration not applied) must not abort it.
  const vatTerms = await orderVatTerms(po.id);

  return db.$transaction(async (tx) => {
    // Serializes receipts of one order: two people receiving at once (or a double click) cannot over-receive.
    const [locked] = await tx.$queryRaw<{ status: string }[]>`SELECT "status"::text AS "status" FROM "purchase_orders" WHERE "id" = ${po.id} AND "businessId" = ${actor.businessId} FOR UPDATE`;
    if (!locked || !["ORDERED", "PARTIALLY_RECEIVED"].includes(locked.status)) throw new ConflictError("Only placed purchase orders can be received.");
    const current = await tx.purchaseOrderItem.findMany({ where: { purchaseOrderId: po.id } });
    if (lines.some((l) => l.seenRemaining !== undefined && current.some((i) => i.id === l.itemId && i.quantityOrdered - i.quantityReceived !== l.seenRemaining))) {
      throw new ConflictError("Goods of this order were just received. Nothing was received again. Reload and check what is left.");
    }
    const errors: Record<string, string> = {};
    for (const line of lines) {
      const item = current.find((i) => i.id === line.itemId);
      if (!item) errors[`lines.${line.itemId}`] = "Unknown item";
      else if (item.quantityReceived + line.quantity > item.quantityOrdered) errors[`lines.${line.itemId}`] = `Only ${item.quantityOrdered - item.quantityReceived} left to receive`;
    }
    if (Object.keys(errors).length) throw new ValidationError("Received quantities exceed what was ordered.", errors);
    const number = formatDocumentNumber("GRN", await nextSequenceValue(tx, actor.businessId, "GRN"));
    const receipt = await tx.goodsReceipt.create({
      data: { businessId: actor.businessId, number, purchaseOrderId: po.id, warehouseId: po.warehouseId, notes: input.notes || null, receivedById: actor.userId },
    });
    // Always in the same order, so two receipts of the same products cannot deadlock.
    const ordered = lines.map((line) => ({ line, item: current.find((i) => i.id === line.itemId)! })).sort((a, b) => a.item.variantId.localeCompare(b.item.variantId));
    const vatLines: LineVat[] = [];
    for (const { line, item } of ordered) {
      // D-072: stock is valued at net plus non-recoverable VAT; the receipt line keeps the supplier's price.
      const vatLine = vatTerms ? lineVat(line.quantity, item.unitCostMinor, vatTerms) : null;
      if (vatLine) vatLines.push(vatLine);
      const stockCost = vatLine ? stockUnitCost(line.quantity, vatLine) : item.unitCostMinor;
      await applyMovement(tx, {
        businessId: actor.businessId,
        warehouseId: po.warehouseId,
        variantId: item.variantId,
        type: "RECEIPT",
        onHandDelta: line.quantity,
        unitCostMinor: stockCost,
        sourceType: "GoodsReceipt",
        sourceId: receipt.id,
        actor: { type: "STAFF", id: actor.userId },
      });
      // The cost is per variant, so the average counts the stock of every warehouse (as production and landed cost do).
      const variant = await lockVariantCost(tx, actor.businessId, item.variantId);
      await tx.productVariant.update({
        where: { id: item.variantId },
        data: { costMinor: movingAverageCost(variant.onHand - line.quantity, variant.costMinor, line.quantity, stockCost) },
      });
      await tx.goodsReceiptItem.create({ data: { receiptId: receipt.id, variantId: item.variantId, purchaseOrderItemId: item.id, quantity: line.quantity, unitCostMinor: item.unitCostMinor } });
      await tx.purchaseOrderItem.update({ where: { id: item.id }, data: { quantityReceived: { increment: line.quantity } } });
    }
    const receiptVat = vatTerms ? sumVat(vatLines) : null;
    if (receiptVat) await tx.goodsReceiptVat.create({ data: { receiptId: receipt.id, ...receiptVat } });
    const items = await tx.purchaseOrderItem.findMany({ where: { purchaseOrderId: po.id } });
    const status = items.every((i) => i.quantityReceived >= i.quantityOrdered) ? "RECEIVED" : "PARTIALLY_RECEIVED";
    await tx.purchaseOrder.update({ where: { id: po.id }, data: { status } });
    await recordAudit(tx, actor, {
      action: "purchase_order.received",
      entityType: "PurchaseOrder",
      entityId: po.id,
      after: { receipt: number, lines, status, ...(receiptVat ? { vat: { netMinor: String(receiptVat.netMinor), vatMinor: String(receiptVat.vatMinor), recoverableMinor: String(receiptVat.recoverableMinor) } } : {}) },
    });
    return receipt;
  }, HEAVY_TRANSACTION);
}

/** Variant picker data for PO lines. */
export async function listPurchasableVariants(actor: StaffActor) {
  await allow(actor, "purchasing.view");
  const variants = await db.productVariant.findMany({
    where: { businessId: actor.businessId, product: { status: { not: "ARCHIVED" } } },
    orderBy: [{ product: { title: "asc" } }, { position: "asc" }],
    select: { id: true, sku: true, title: true, costMinor: true, product: { select: { title: true, productType: true } } },
  });
  return variants.filter((v) => v.product.productType !== "BUNDLE").map((v) => ({
    id: v.id,
    sku: v.sku,
    label: v.product.productType === "SIMPLE" ? v.product.title : `${v.product.title} · ${v.title}`,
    costMinor: v.costMinor,
  }));
}
