import "server-only";
import { z } from "zod";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { DEFAULT_COMBINATION_KEY } from "@/modules/catalog/variants";
import { assertWarehouseAllowed, orderScopeWhere, scopedWarehouseIds } from "@/modules/identity/scope";
import { getDefaultWarehouseId } from "./ledger";
import { loadStockComposition } from "./stock-lines";
import { checkPicks, planRecordReceipt, type ReceiptPlanLine, type RecordReceipt, type TransferPick } from "./transfer-rules";
import { addDays, businessToday, expiryState, EXPIRING_SOON_DAYS, MAX_SERIALS_PER_ENTRY, onHandError, parseDay, parseSerials, warrantyEnds } from "./traceability.rules";

type Tx = Prisma.TransactionClient;

export const TRACEABILITY_PAGE_SIZE = 50;
export const TRACE_FILTERS = ["instock", "expiring", "expired", "assigned", "all"] as const;
export type TraceFilter = (typeof TRACE_FILTERS)[number];

function label(v: { title: string; combinationKey: string; product: { title: string } }): string {
  return v.combinationKey === DEFAULT_COMBINATION_KEY ? v.product.title : `${v.product.title} · ${v.title}`;
}

/** Records of the actor's business, in the warehouses they may use. Read before a transaction. */
async function traceScope(actor: StaffActor): Promise<{ businessId: string; warehouseId?: { in: string[] } }> {
  const warehouses = await scopedWarehouseIds(actor);
  return { businessId: actor.businessId, ...(warehouses ? { warehouseId: { in: warehouses } } : {}) };
}

export async function listTraceability(actor: StaffActor, filters: { filter?: string; q?: string; page?: number }) {
  assertCan(actor, "inventory.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const filter: TraceFilter = TRACE_FILTERS.find((f) => f === filters.filter) ?? "instock";
  const q = filters.q?.trim();
  const today = businessToday(new Date());
  const soon = addDays(today, EXPIRING_SOON_DAYS);
  const base = await traceScope(actor);
  const inStock: Prisma.TraceabilityWhereInput = { ...base, orderItemId: null, quantity: { gt: 0 } };
  const byFilter: Record<TraceFilter, Prisma.TraceabilityWhereInput> = {
    instock: inStock,
    expiring: { ...inStock, expiryDate: { gte: today, lte: soon } },
    expired: { ...inStock, expiryDate: { lt: today } },
    assigned: { ...base, orderItemId: { not: null } },
    all: base,
  };
  const contains = (value: string) => ({ contains: value, mode: "insensitive" as const });
  const where: Prisma.TraceabilityWhereInput = {
    ...byFilter[filter],
    ...(q
      ? { OR: [{ serialNo: contains(q) }, { batchNo: contains(q) }, { lotNo: contains(q) }, { variant: { sku: contains(q) } }, { variant: { product: { title: contains(q) } } }, { orderItem: { order: { number: contains(q) } } }] }
      : {}),
  };
  const [rows, total, expiring, expired] = await Promise.all([
    db.traceability.findMany({
      where,
      orderBy: filter === "expiring" || filter === "expired" ? [{ expiryDate: "asc" }, { id: "asc" }] : [{ createdAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * TRACEABILITY_PAGE_SIZE,
      take: TRACEABILITY_PAGE_SIZE,
      include: {
        variant: { select: { sku: true, title: true, combinationKey: true, product: { select: { title: true } } } },
        warehouse: { select: { name: true } },
        goodsReceipt: { select: { number: true } },
        orderItem: { select: { order: { select: { id: true, number: true, shippedAt: true, deliveredAt: true } } } },
      },
    }),
    db.traceability.count({ where }),
    db.traceability.count({ where: byFilter.expiring }),
    db.traceability.count({ where: byFilter.expired }),
  ]);
  return {
    rows: rows.map((r) => {
      const sold = r.orderItem?.order.deliveredAt ?? r.orderItem?.order.shippedAt ?? null;
      const warrantyUntil = sold && r.warrantyMonths ? warrantyEnds(businessToday(sold), r.warrantyMonths) : null;
      return {
        id: r.id,
        label: label(r.variant),
        sku: r.variant.sku,
        warehouse: r.warehouse.name,
        batchNo: r.batchNo,
        lotNo: r.lotNo,
        serialNo: r.serialNo,
        expiryDate: r.expiryDate,
        expiry: r.orderItem ? ("none" as const) : expiryState(r.expiryDate, today),
        quantity: r.quantity,
        /** Left its warehouse with a transfer that is not received yet (see transfer-rules.ts). */
        inTransit: !r.orderItem && r.quantity === 0,
        warrantyMonths: r.warrantyMonths,
        warrantyUntil,
        inWarranty: warrantyUntil ? warrantyUntil.getTime() >= today.getTime() : null,
        receiptNumber: r.goodsReceipt?.number ?? null,
        order: r.orderItem ? { id: r.orderItem.order.id, number: r.orderItem.order.number } : null,
        createdAt: r.createdAt,
      };
    }),
    total,
    page,
    filter,
    pageCount: Math.max(1, Math.ceil(total / TRACEABILITY_PAGE_SIZE)),
    counts: { expiring, expired },
  };
}

/** Tracked variants with what is on hand and what is recorded, and recent receipts, for the record form. */
export async function getTraceabilityOptions(actor: StaffActor) {
  assertCan(actor, "inventory.adjust");
  const warehouseId = await getDefaultWarehouseId(db, actor.businessId);
  const variants = (
    await db.productVariant.findMany({
      where: { businessId: actor.businessId, product: { status: { not: "ARCHIVED" }, trackingMode: { not: "NONE" } } },
      orderBy: [{ product: { title: "asc" } }, { position: "asc" }],
      take: 1000,
      select: {
        id: true,
        sku: true,
        title: true,
        combinationKey: true,
        trackInventory: true,
        product: { select: { title: true, trackingMode: true, productType: true } },
        stock: { where: { warehouseId }, select: { onHand: true } },
      },
    })
  ).filter((v) => v.trackInventory && v.product.productType !== "BUNDLE"); // a bundle's components are recorded
  const ids = variants.map((v) => v.id);
  const scoped = await scopedWarehouseIds(actor);
  const [warehouses, recorded, receipts] = await Promise.all([
    db.warehouse.findMany({ where: { businessId: actor.businessId, isActive: true, ...(scoped ? { id: { in: scoped } } : {}) }, orderBy: [{ isDefault: "desc" }, { name: "asc" }], select: { id: true, name: true, isDefault: true } }),
    db.traceability.groupBy({ by: ["variantId"], where: { businessId: actor.businessId, warehouseId, orderItemId: null, variantId: { in: ids } }, _sum: { quantity: true } }),
    db.goodsReceiptItem.findMany({
      where: { variantId: { in: ids }, receipt: { businessId: actor.businessId, ...(scoped ? { warehouseId: { in: scoped } } : {}) } },
      orderBy: { receipt: { receivedAt: "desc" } },
      take: 300,
      select: { variantId: true, receipt: { select: { id: true, number: true, receivedAt: true } } },
    }),
  ]);
  const recordedBy = new Map(recorded.map((r) => [r.variantId, r._sum.quantity ?? 0]));
  return {
    variants: variants.map((v) => ({
      id: v.id,
      label: label(v),
      sku: v.sku,
      mode: v.product.trackingMode === "SERIAL" ? ("SERIAL" as const) : ("BATCH_EXPIRY" as const),
      onHand: v.stock[0]?.onHand ?? 0,
      recorded: recordedBy.get(v.id) ?? 0,
    })),
    /** Where units can be recorded without a goods receipt; the counts above are of the default warehouse. */
    warehouses,
    receipts: receipts.map((r) => ({ variantId: r.variantId, id: r.receipt.id, number: r.receipt.number, receivedAt: r.receipt.receivedAt.toISOString() })),
  };
}

/**
 * On-hand units of a variant, with the balance row locked (read only: balances are never changed
 * here), so two recordings cannot both use the same unrecorded units.
 */
async function lockedOnHand(tx: Tx, warehouseId: string, variantId: string): Promise<number> {
  const [row] = await tx.$queryRaw<{ onHand: number }[]>`
    SELECT "onHand" FROM "stock_balances" WHERE "warehouseId" = ${warehouseId} AND "variantId" = ${variantId} FOR UPDATE`;
  return row?.onHand ?? 0;
}

async function recordedInStock(tx: Tx, warehouseId: string, variantId: string): Promise<number> {
  const sum = await tx.traceability.aggregate({ where: { warehouseId, variantId, orderItemId: null }, _sum: { quantity: true } });
  return sum._sum.quantity ?? 0;
}

const monthsField = z.string().trim().regex(/^(|[1-9]\d?|1[01]\d|120)$/, "1 to 120 months").optional().default("");

export const recordSchema = z.object({
  variantId: z.string().min(1, "Choose a product"),
  goodsReceiptId: z.string().optional().default(""),
  /** Empty: the default warehouse. Ignored with a goods receipt, which says where the units arrived. */
  warehouseId: z.string().optional().default(""),
  batchNo: z.string().trim().max(60).optional().default(""),
  lotNo: z.string().trim().max(60).optional().default(""),
  expiryDate: z.string().trim().optional().default(""),
  quantity: z.string().trim().optional().default(""),
  serials: z.string().max(20_000).optional().default(""),
  warrantyMonths: monthsField,
});

/** Records a batch (with expiry) or serial numbers of units that are on hand. */
export async function recordTraceability(actor: StaffActor, raw: unknown): Promise<{ units: number }> {
  assertCan(actor, "inventory.adjust");
  const input = recordSchema.parse(raw);
  const businessId = actor.businessId;
  const variant = await db.productVariant.findFirst({
    where: { id: input.variantId, businessId },
    select: { id: true, sku: true, trackInventory: true, product: { select: { trackingMode: true, productType: true } } },
  });
  if (!variant) throw new ValidationError("Choose a product.", { variantId: "Choose a product" });
  const mode = variant.product.trackingMode;
  if (mode === "NONE" || variant.product.productType === "BUNDLE" || !variant.trackInventory) {
    throw new ValidationError("This product does not use batch or serial records.", { variantId: "Not tracked by batch or serial" });
  }

  if (input.warehouseId && !input.goodsReceiptId) {
    const warehouse = await db.warehouse.findFirst({ where: { id: input.warehouseId, businessId, isActive: true }, select: { id: true } });
    if (!warehouse) throw new ValidationError("Choose a warehouse.", { warehouseId: "Choose an active warehouse" });
    await assertWarehouseAllowed(actor, warehouse.id);
  }

  const errors: Record<string, string> = {};
  let expiryDate: Date | null = null;
  if (input.expiryDate) {
    expiryDate = parseDay(input.expiryDate);
    if (!expiryDate) errors.expiryDate = "Enter a valid date";
  }
  let serials: string[] = [];
  let quantity = 0;
  if (mode === "SERIAL") {
    const parsed = parseSerials(input.serials);
    serials = parsed.serials;
    quantity = serials.length;
    if (serials.length === 0) errors.serials = "Enter at least one serial number";
    else if (parsed.duplicates.length) errors.serials = `Entered twice: ${parsed.duplicates.slice(0, 5).join(", ")}`;
    else if (serials.length > MAX_SERIALS_PER_ENTRY) errors.serials = `At most ${MAX_SERIALS_PER_ENTRY} at a time`;
    else if (serials.some((s) => s.length > 60)) errors.serials = "A serial number has at most 60 characters";
  } else {
    if (!input.batchNo) errors.batchNo = "Enter the batch number";
    if (!input.expiryDate) errors.expiryDate = "Enter the expiry date";
    quantity = /^\d{1,7}$/.test(input.quantity) ? Number(input.quantity) : 0;
    if (quantity < 1) errors.quantity = "Enter a whole number of units";
  }
  if (Object.keys(errors).length) throw new ValidationError("Please correct the highlighted fields.", errors);
  const allowed = await scopedWarehouseIds(actor);

  return db.$transaction(async (tx) => {
    let warehouseId: string;
    if (input.goodsReceiptId) {
      const receipt = await tx.goodsReceipt.findFirst({
        where: { id: input.goodsReceiptId, businessId },
        select: { id: true, warehouseId: true, items: { where: { variantId: variant.id }, select: { quantity: true } } },
      });
      const received = receipt?.items.reduce((n, i) => n + i.quantity, 0) ?? 0;
      if (!receipt || received === 0) throw new ValidationError("That receipt does not contain this product.", { goodsReceiptId: "Choose a receipt of this product" });
      warehouseId = receipt.warehouseId;
      await lockedOnHand(tx, warehouseId, variant.id);
      const linked = await tx.traceability.aggregate({ where: { goodsReceiptId: receipt.id, variantId: variant.id }, _sum: { quantity: true } });
      const onTheRoad = await tx.traceability.findMany({ where: { goodsReceiptId: receipt.id, variantId: variant.id, orderItemId: null, quantity: 0 }, select: { id: true } });
      const left = received - (linked._sum.quantity ?? 0) - (await unitsInTransit(tx, businessId, variant.id, onTheRoad.map((r) => r.id)));
      if (quantity > left) throw new ValidationError("More units than the receipt brought in.", { goodsReceiptId: left > 0 ? `Only ${left} of ${received} received units are not recorded yet` : "All its units are recorded" });
    } else {
      warehouseId = input.warehouseId || (await getDefaultWarehouseId(tx, businessId));
    }
    // Whichever way it was chosen: by a receipt, by the form or as the default.
    if (allowed && !allowed.includes(warehouseId)) throw new DomainError("Your account is limited to other warehouses.", "OUT_OF_SCOPE");
    const onHand = await lockedOnHand(tx, warehouseId, variant.id);
    const problem = onHandError(onHand, await recordedInStock(tx, warehouseId, variant.id), quantity);
    if (problem) throw new ValidationError("More units than are on hand.", { [mode === "SERIAL" ? "serials" : "quantity"]: problem });

    const common = {
      businessId,
      variantId: variant.id,
      warehouseId,
      batchNo: input.batchNo || null,
      lotNo: input.lotNo || null,
      expiryDate,
      warrantyMonths: input.warrantyMonths ? Number(input.warrantyMonths) : null,
      goodsReceiptId: input.goodsReceiptId || null,
    };
    if (mode === "SERIAL") {
      const taken = await tx.traceability.findMany({ where: { businessId, serialNo: { in: serials } }, select: { serialNo: true }, take: 5 });
      if (taken.length) throw new ValidationError("Some serial numbers are already recorded.", { serials: `Already recorded: ${taken.map((t) => t.serialNo).join(", ")}` });
      const created = await tx.traceability.createMany({ data: serials.map((serialNo) => ({ ...common, serialNo, quantity: 1 })), skipDuplicates: true });
      if (created.count !== serials.length) throw new ConflictError("A serial number was just recorded by someone else. Check the list and try again.");
    } else {
      await tx.traceability.create({ data: { ...common, quantity } });
    }
    await recordAudit(tx, actor, {
      action: "traceability.recorded",
      entityType: "ProductVariant",
      entityId: variant.id,
      after: { sku: variant.sku, batchNo: common.batchNo, lotNo: common.lotNo, expiryDate: input.expiryDate || null, serials, quantity, goodsReceiptId: common.goodsReceiptId },
    });
    return { units: quantity };
  }, HEAVY_TRANSACTION);
}

export const assignSchema = z.object({
  orderNumber: z.string().trim().min(1, "Enter the order number").max(40),
  quantity: z.coerce.number().int("Whole units only").min(1, "At least 1").max(1_000_000),
});

/** Links recorded units to a shipped order line. A batch is split when only part of it was sent. */
export async function assignTraceability(actor: StaffActor, id: string, raw: unknown): Promise<{ orderNumber: string }> {
  assertCan(actor, "inventory.adjust");
  const input = assignSchema.parse(raw);
  const businessId = actor.businessId;
  const [scope, orderScope] = await Promise.all([traceScope(actor), orderScopeWhere(actor)]);
  return db.$transaction(async (tx) => {
    // Locked first, so one record cannot be assigned twice at once.
    const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "traceability" WHERE "id" = ${id} AND "businessId" = ${businessId} FOR UPDATE`;
    const record = locked ? await tx.traceability.findFirst({ where: { ...scope, id } }) : null;
    if (!record) throw new NotFoundError("Record");
    if (record.orderItemId) throw new ConflictError("This record is already linked to an order.");
    if (record.quantity === 0) throw new ConflictError("These units are in transit. Receive the transfer first.");
    if (input.quantity > record.quantity) throw new ValidationError("Not enough units in this record.", { quantity: `At most ${record.quantity}` });

    const order = await tx.order.findFirst({
      where: { AND: [orderScope], businessId, number: { equals: input.orderNumber, mode: "insensitive" } },
      select: { id: true, number: true, status: true, shippedAt: true, items: { select: { id: true, variantId: true, quantity: true }, orderBy: { id: "asc" } } },
    });
    if (!order) throw new ValidationError("Order not found.", { orderNumber: "No order has this number" });
    if (!order.shippedAt || order.status === "CANCELLED") throw new ValidationError("This order has not been shipped.", { orderNumber: "Only shipped orders" });

    // Lock the lines, then count what is still missing (a bundle line needs its components).
    await tx.$queryRaw`SELECT "id" FROM "order_items" WHERE "orderId" = ${order.id} ORDER BY "id" FOR UPDATE`;
    const composition = await loadStockComposition(tx, businessId, order.items.map((i) => i.variantId).filter((v): v is string => !!v));
    const linked = await tx.traceability.groupBy({ by: ["orderItemId"], where: { orderItemId: { in: order.items.map((i) => i.id) }, variantId: record.variantId }, _sum: { quantity: true } });
    const linkedBy = new Map(linked.map((l) => [l.orderItemId, l._sum.quantity ?? 0]));
    const open = order.items
      .map((i) => {
        const perUnit = i.variantId === record.variantId ? 1 : i.variantId ? (composition.get(i.variantId)?.components.find((c) => c.variantId === record.variantId)?.quantity ?? 0) : 0;
        return { id: i.id, uses: perUnit > 0, left: i.quantity * perUnit - (linkedBy.get(i.id) ?? 0) };
      })
      .filter((i) => i.uses);
    if (open.length === 0) throw new ValidationError("This order does not contain the product.", { orderNumber: "The product is not in this order" });
    const line = open.find((i) => i.left >= input.quantity);
    if (!line) {
      const most = Math.max(0, ...open.map((i) => i.left));
      throw new ValidationError("More units than the order line needs.", { quantity: most > 0 ? `At most ${most} still to link` : "All units of this order are linked" });
    }

    if (input.quantity === record.quantity) {
      const updated = await tx.traceability.updateMany({ where: { id: record.id, orderItemId: null, quantity: record.quantity }, data: { orderItemId: line.id } });
      if (updated.count !== 1) throw new ConflictError("This record was just changed by someone else. Reload and try again.");
    } else {
      const updated = await tx.traceability.updateMany({ where: { id: record.id, orderItemId: null, quantity: record.quantity }, data: { quantity: record.quantity - input.quantity } });
      if (updated.count !== 1) throw new ConflictError("This record was just changed by someone else. Reload and try again.");
      await tx.traceability.create({
        data: {
          businessId,
          variantId: record.variantId,
          warehouseId: record.warehouseId,
          batchNo: record.batchNo,
          lotNo: record.lotNo,
          expiryDate: record.expiryDate,
          warrantyMonths: record.warrantyMonths,
          goodsReceiptId: record.goodsReceiptId,
          quantity: input.quantity,
          orderItemId: line.id,
        },
      });
    }
    await recordAudit(tx, actor, {
      action: "traceability.assigned",
      entityType: "Traceability",
      entityId: record.id,
      after: { order: order.number, quantity: input.quantity, batchNo: record.batchNo, serialNo: record.serialNo },
    });
    return { orderNumber: order.number };
  }, HEAVY_TRANSACTION);
}

/** Takes a record off an order (returned to stock, or linked by mistake). It must still fit what is on hand. */
export async function unassignTraceability(actor: StaffActor, id: string) {
  assertCan(actor, "inventory.adjust");
  const scope = await traceScope(actor);
  await db.$transaction(async (tx) => {
    const record = await tx.traceability.findFirst({ where: { ...scope, id }, include: { orderItem: { select: { order: { select: { number: true } } } } } });
    if (!record) throw new NotFoundError("Record");
    if (!record.orderItemId) throw new ConflictError("This record is not linked to an order.");
    const onHand = await lockedOnHand(tx, record.warehouseId, record.variantId);
    const problem = onHandError(onHand, await recordedInStock(tx, record.warehouseId, record.variantId), record.quantity);
    if (problem) throw new DomainError(`${problem}. Restock the return first.`, "OVER_ON_HAND");
    const updated = await tx.traceability.updateMany({ where: { id: record.id, orderItemId: record.orderItemId }, data: { orderItemId: null } });
    if (updated.count !== 1) throw new ConflictError("This record was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "traceability.unassigned", entityType: "Traceability", entityId: record.id, before: { order: record.orderItem?.order.number ?? null }, after: { batchNo: record.batchNo, serialNo: record.serialNo, quantity: record.quantity } });
  }, HEAVY_TRANSACTION);
}

// ---------- Transfers (the design is explained in transfer-rules.ts) ----------

const RECORDS_DISPATCHED = "transfer.records_dispatched";
const dispatchedSchema = z.object({ records: z.array(z.object({ itemId: z.string(), recordId: z.string(), quantity: z.number().int().positive() })) });

export interface TransferRecord {
  id: string;
  variantId: string;
  serialNo: string | null;
  batchNo: string | null;
  lotNo: string | null;
  /** yyyy-mm-dd */
  expiryDate: string | null;
  quantity: number;
}

const identity = (r: { serialNo: string | null; batchNo: string | null; lotNo: string | null; expiryDate: Date | null }) => ({
  serialNo: r.serialNo,
  batchNo: r.batchNo,
  lotNo: r.lotNo,
  expiryDate: r.expiryDate?.toISOString().slice(0, 10) ?? null,
});

/** Records of units in a warehouse that are not linked to an order, earliest expiry first. */
export async function listPickableRecords(businessId: string, warehouseId: string, variantIds: readonly string[]): Promise<TransferRecord[]> {
  if (variantIds.length === 0) return [];
  const rows = await db.traceability.findMany({
    where: { businessId, warehouseId, variantId: { in: [...variantIds] }, orderItemId: null, quantity: { gt: 0 } },
    orderBy: [{ expiryDate: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { id: "asc" }],
    take: 3000,
  });
  return rows.map((r) => ({ id: r.id, variantId: r.variantId, quantity: r.quantity, ...identity(r) }));
}

/** The records dispatched with these transfers, from the append-only audit log. */
async function dispatchedPicks(client: Pick<PrismaClient, "auditLog"> | Tx, businessId: string, transferIds: readonly string[]): Promise<TransferPick[]> {
  if (transferIds.length === 0) return [];
  const logs = await client.auditLog.findMany({
    where: { businessId, entityType: "StockTransfer", entityId: { in: [...transferIds] }, action: RECORDS_DISPATCHED },
    select: { after: true },
  });
  return logs.flatMap((l) => dispatchedSchema.parse(l.after).records);
}

async function unitsInTransit(tx: Tx, businessId: string, variantId: string, recordIds: readonly string[]): Promise<number> {
  if (recordIds.length === 0) return 0;
  const transfers = await tx.stockTransfer.findMany({ where: { businessId, status: "IN_TRANSIT", stockTransferItems: { some: { variantId } } }, select: { id: true } });
  const picks = await dispatchedPicks(tx, businessId, transfers.map((t) => t.id));
  return picks.filter((p) => recordIds.includes(p.recordId)).reduce((n, p) => n + p.quantity, 0);
}

/** Records on the road with one transfer, by item. */
export async function listTransitRecords(businessId: string, transferId: string): Promise<(TransferRecord & { itemId: string })[]> {
  const picks = await dispatchedPicks(db, businessId, [transferId]);
  if (picks.length === 0) return [];
  const rows = await db.traceability.findMany({ where: { businessId, id: { in: picks.map((p) => p.recordId) } } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  return picks.flatMap((p) => {
    const row = byId.get(p.recordId);
    return row ? [{ id: row.id, itemId: p.itemId, variantId: row.variantId, quantity: p.quantity, ...identity(row) }] : [];
  });
}

/** Takes the chosen records out of the source's stock. Called inside the dispatch transaction, after the stock movements. */
export async function sendTransferRecords(
  tx: Tx,
  actor: StaffActor,
  transfer: { id: string; number: string; fromWarehouseId: string },
  items: readonly { id: string; variantId: string; quantity: number; tracked: boolean }[],
  picks: readonly TransferPick[],
): Promise<void> {
  const businessId = actor.businessId;
  const ids = picks.map((p) => p.recordId);
  // Locked first, so a record cannot be linked to an order, or sent twice, at the same time.
  if (ids.length) await tx.$queryRaw`SELECT "id" FROM "traceability" WHERE "businessId" = ${businessId} AND "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`;
  const rows = ids.length
    ? await tx.traceability.findMany({ where: { id: { in: ids }, businessId, warehouseId: transfer.fromWarehouseId, orderItemId: null, quantity: { gt: 0 } } })
    : [];
  const errors = checkPicks(items, rows, picks);
  if (Object.keys(errors).length) throw new ValidationError(errors.records ?? "Choose the batch and serial records that leave. Nothing was moved.", errors);
  if (picks.length === 0) return;

  const byId = new Map(rows.map((r) => [r.id, r]));
  const whole = picks.filter((p) => byId.get(p.recordId)!.quantity === p.quantity);
  const taken = await tx.traceability.updateMany({ where: { id: { in: whole.map((p) => p.recordId) }, warehouseId: transfer.fromWarehouseId, orderItemId: null, quantity: { gt: 0 } }, data: { quantity: 0 } });
  if (taken.count !== whole.length) throw new ConflictError("A record was just changed by someone else. Reload and try again.");
  const sent = whole.map((p) => ({ ...p, serialNo: byId.get(p.recordId)!.serialNo, batchNo: byId.get(p.recordId)!.batchNo }));
  for (const pick of picks) {
    const row = byId.get(pick.recordId)!;
    if (row.quantity === pick.quantity) continue;
    const updated = await tx.traceability.updateMany({ where: { id: row.id, orderItemId: null, quantity: row.quantity }, data: { quantity: row.quantity - pick.quantity } });
    if (updated.count !== 1) throw new ConflictError("A record was just changed by someone else. Reload and try again.");
    const part = await tx.traceability.create({ data: { ...copyOf(row), warehouseId: row.warehouseId, quantity: 0 }, select: { id: true } });
    sent.push({ itemId: pick.itemId, recordId: part.id, quantity: pick.quantity, serialNo: null, batchNo: row.batchNo });
  }
  await recordAudit(tx, actor, { action: RECORDS_DISPATCHED, entityType: "StockTransfer", entityId: transfer.id, after: { number: transfer.number, records: sent } });
}

function copyOf(row: { businessId: string; variantId: string; batchNo: string | null; lotNo: string | null; expiryDate: Date | null; warrantyMonths: number | null; goodsReceiptId: string | null }) {
  return { businessId: row.businessId, variantId: row.variantId, batchNo: row.batchNo, lotNo: row.lotNo, expiryDate: row.expiryDate, warrantyMonths: row.warrantyMonths, goodsReceiptId: row.goodsReceiptId };
}

/** Puts the records of a transfer back into stock, following the receipt. Called inside the receive transaction, after the stock movements. */
export async function receiveTransferRecords(
  tx: Tx,
  actor: StaffActor,
  transfer: { id: string; number: string; fromWarehouseId: string; toWarehouseId: string },
  lines: readonly ReceiptPlanLine[],
  arrivals: ReadonlyMap<string, number>,
  reason: string,
): Promise<void> {
  const picks = await dispatchedPicks(tx, actor.businessId, [transfer.id]);
  if (picks.length === 0) return;
  const errors: Record<string, string> = {};
  const plan: RecordReceipt[] = [];
  for (const line of lines) {
    const result = planRecordReceipt(picks.filter((p) => p.itemId === line.itemId), line, arrivals);
    if (result.error) errors[`records.${line.itemId}`] = result.error;
    plan.push(...result.records);
  }
  if (Object.keys(errors).length) throw new ValidationError("Choose which units arrived. Nothing was received.", errors);

  const onTheRoad = { businessId: actor.businessId, warehouseId: transfer.fromWarehouseId, orderItemId: null, quantity: 0 };
  const rows = await tx.traceability.findMany({ where: { ...onTheRoad, id: { in: plan.map((p) => p.recordId) } } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  if (plan.length !== picks.length || byId.size !== plan.length) throw new ConflictError("The records of this transfer were changed. Reload the page.");

  // One statement per destination and quantity: serials all share quantity 1.
  const move = async (entries: readonly { recordId: string; quantity: number }[], warehouseId: string) => {
    const byQuantity = new Map<number, string[]>();
    for (const e of entries) byQuantity.set(e.quantity, [...(byQuantity.get(e.quantity) ?? []), e.recordId]);
    for (const [quantity, ids] of byQuantity) {
      const updated = await tx.traceability.updateMany({ where: { ...onTheRoad, id: { in: ids } }, data: { warehouseId, quantity } });
      if (updated.count !== ids.length) throw new ConflictError("A record was just changed by someone else. Reload and try again.");
    }
  };
  const returnedParts = plan.filter((p) => p.received > 0 && p.returnedToSource > 0);
  const gone = plan.filter((p) => p.received === 0 && p.returnedToSource === 0);
  await move(plan.filter((p) => p.received > 0).map((p) => ({ recordId: p.recordId, quantity: p.received })), transfer.toWarehouseId);
  await move(plan.filter((p) => p.received === 0 && p.returnedToSource > 0).map((p) => ({ recordId: p.recordId, quantity: p.returnedToSource })), transfer.fromWarehouseId);
  if (returnedParts.length) {
    await tx.traceability.createMany({ data: returnedParts.map((p) => ({ ...copyOf(byId.get(p.recordId)!), warehouseId: transfer.fromWarehouseId, quantity: p.returnedToSource })) });
  }
  if (gone.length) {
    const removed = await tx.traceability.deleteMany({ where: { ...onTheRoad, id: { in: gone.map((p) => p.recordId) } } });
    if (removed.count !== gone.length) throw new ConflictError("A record was just changed by someone else. Reload and try again.");
  }

  const describe = (p: RecordReceipt, quantity: number) => ({ recordId: p.recordId, quantity, ...identity(byId.get(p.recordId)!) });
  await recordAudit(tx, actor, {
    action: "transfer.records_received",
    entityType: "StockTransfer",
    entityId: transfer.id,
    after: {
      number: transfer.number,
      received: plan.filter((p) => p.received > 0).map((p) => describe(p, p.received)),
      returnedToSource: plan.filter((p) => p.returnedToSource > 0).map((p) => describe(p, p.returnedToSource)),
    },
  });
  const lost = plan.filter((p) => p.lost > 0).map((p) => describe(p, p.lost));
  if (lost.length) await recordAudit(tx, actor, { action: "transfer.records_lost", entityType: "StockTransfer", entityId: transfer.id, before: { number: transfer.number, lost }, reason });
}

const removeSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(200) });

/** Deletes a record that is not linked to an order (entered by mistake, or the units were written off). */
export async function removeTraceability(actor: StaffActor, id: string, raw: unknown) {
  assertCan(actor, "inventory.adjust");
  const { reason } = removeSchema.parse(raw);
  const scope = await traceScope(actor);
  await db.$transaction(async (tx) => {
    const record = await tx.traceability.findFirst({ where: { ...scope, id } });
    if (!record) throw new NotFoundError("Record");
    const removed = await tx.traceability.deleteMany({ where: { id: record.id, orderItemId: null, quantity: { gt: 0 } } });
    if (removed.count !== 1) throw new ConflictError("This record is linked to an order or in transit, so it is kept.");
    await recordAudit(tx, actor, {
      action: "traceability.removed",
      entityType: "Traceability",
      entityId: record.id,
      before: { variantId: record.variantId, batchNo: record.batchNo, lotNo: record.lotNo, serialNo: record.serialNo, expiryDate: record.expiryDate, quantity: record.quantity },
      reason,
    });
  });
}
