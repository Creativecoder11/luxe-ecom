import "server-only";
import { z } from "zod";
import type { Prisma, TransferStatus } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertWarehouseAllowed, scopedWarehouseIds } from "@/modules/identity/scope";
import { applyMovement, InsufficientStockError } from "./ledger";
import { listPickableRecords, listTransitRecords, receiveTransferRecords, sendTransferRecords, type TransferRecord } from "./traceability.service";
import { MAX_TRANSFER_PICKS, planReceipt, SHORTAGE_ACTIONS, TRANSFER_STATUSES } from "./transfer-rules";

type Tx = Prisma.TransactionClient;

export const TRANSFERS_PAGE_SIZE = 50;

/** Transfers that touch a warehouse the actor may use. */
async function scopeWhere(actor: StaffActor): Promise<Prisma.StockTransferWhereInput> {
  const ids = await scopedWarehouseIds(actor);
  return ids ? { OR: [{ fromWarehouseId: { in: ids } }, { toWarehouseId: { in: ids } }] } : {};
}

const variantLabel = (v: { title: string; product: { title: string; productType: string } }) => (v.product.productType === "SIMPLE" ? v.product.title : `${v.product.title} · ${v.title}`);

export async function listTransfers(actor: StaffActor, filters: { status?: string; page?: number }) {
  assertCan(actor, "inventory.transfer");
  await assertModuleEnabled(actor.businessId, "transfers");
  const page = Math.max(1, Math.floor(filters.page ?? 1) || 1);
  const status = TRANSFER_STATUSES.includes(filters.status as TransferStatus) ? (filters.status as TransferStatus) : undefined;
  const where: Prisma.StockTransferWhereInput = { businessId: actor.businessId, ...(status ? { status } : {}), ...(await scopeWhere(actor)) };
  const [rows, total] = await Promise.all([
    db.stockTransfer.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * TRANSFERS_PAGE_SIZE,
      take: TRANSFERS_PAGE_SIZE,
      include: { fromWarehouse: { select: { name: true } }, toWarehouse: { select: { name: true } }, stockTransferItems: { select: { quantity: true, receivedQty: true } } },
    }),
    db.stockTransfer.count({ where }),
  ]);
  return {
    rows: rows.map(({ stockTransferItems, ...t }) => ({ ...t, units: stockTransferItems.reduce((n, i) => n + i.quantity, 0), received: stockTransferItems.reduce((n, i) => n + i.receivedQty, 0) })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / TRANSFERS_PAGE_SIZE)),
  };
}

export async function getTransfer(actor: StaffActor, id: string) {
  assertCan(actor, "inventory.transfer");
  await assertModuleEnabled(actor.businessId, "transfers");
  const transfer = await db.stockTransfer.findFirst({
    where: { id, businessId: actor.businessId, ...(await scopeWhere(actor)) },
    include: {
      fromWarehouse: { select: { id: true, name: true } },
      toWarehouse: { select: { id: true, name: true } },
      stockTransferItems: { orderBy: { id: "asc" }, include: { variant: { select: { sku: true, title: true, product: { select: { title: true, productType: true, trackingMode: true } } } } } },
    },
  });
  if (!transfer) throw new NotFoundError("Transfer");
  // Draft: records to choose from. In transit: the records that were sent.
  const isTracked = (i: (typeof transfer.stockTransferItems)[number]) => i.variant.product.trackingMode !== "NONE";
  const usable = await scopedWarehouseIds(actor);
  // Only staff who may use the source warehouse see what it holds.
  const pickable = transfer.status === "DRAFT" && (!usable || usable.includes(transfer.fromWarehouseId)) ? await listPickableRecords(actor.businessId, transfer.fromWarehouseId, transfer.stockTransferItems.filter(isTracked).map((i) => i.variantId)) : [];
  const onTheRoad = transfer.status === "IN_TRANSIT" ? await listTransitRecords(actor.businessId, transfer.id) : [];
  const recordsOf = (item: { id: string; variantId: string }): TransferRecord[] => [...pickable.filter((r) => r.variantId === item.variantId), ...onTheRoad.filter((r) => r.itemId === item.id)];
  const userIds = [transfer.createdById, transfer.dispatchedById, transfer.receivedById].filter((u): u is string => !!u);
  const [users, returned, scoped] = await Promise.all([
    db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }),
    db.stockMovement.findMany({
      where: { businessId: actor.businessId, sourceType: "StockTransfer", sourceId: transfer.id, warehouseId: transfer.fromWarehouseId, onHandDelta: { gt: 0 } },
      select: { variantId: true, onHandDelta: true },
    }),
    scopedWarehouseIds(actor),
  ]);
  const name = (userId: string | null) => (userId ? (users.find((u) => u.id === userId)?.name ?? null) : null);
  const allowed = (warehouseId: string) => !scoped || scoped.includes(warehouseId);
  return {
    ...transfer,
    createdByName: name(transfer.createdById),
    dispatchedByName: name(transfer.dispatchedById),
    receivedByName: name(transfer.receivedById),
    sourceAllowed: allowed(transfer.fromWarehouseId),
    destinationAllowed: allowed(transfer.toWarehouseId),
    items: transfer.stockTransferItems.map((i) => {
      const back = returned.filter((r) => r.variantId === i.variantId).reduce((n, r) => n + r.onHandDelta, 0);
      return {
        id: i.id,
        sku: i.variant.sku,
        label: variantLabel(i.variant),
        quantity: i.quantity,
        receivedQty: i.receivedQty,
        returnedQty: back,
        lostQty: transfer.status === "RECEIVED" ? i.quantity - i.receivedQty - back : 0,
        tracked: isTracked(i),
        records: recordsOf(i),
      };
    }),
  };
}

/** Variants with available (unreserved) stock in the source warehouse. */
export async function listTransferableStock(actor: StaffActor, warehouseId: string) {
  assertCan(actor, "inventory.transfer");
  await assertModuleEnabled(actor.businessId, "transfers");
  const warehouse = await db.warehouse.findFirst({ where: { id: warehouseId, businessId: actor.businessId, isActive: true }, select: { id: true, name: true } });
  if (!warehouse) throw new NotFoundError("Warehouse");
  await assertWarehouseAllowed(actor, warehouse.id);
  const balances = await db.stockBalance.findMany({
    where: { warehouseId: warehouse.id, onHand: { gt: 0 }, variant: { businessId: actor.businessId, trackInventory: true } },
    orderBy: [{ variant: { product: { title: "asc" } } }, { variant: { position: "asc" } }],
    select: { onHand: true, reserved: true, variant: { select: { id: true, sku: true, title: true, product: { select: { title: true, productType: true } } } } },
  });
  return {
    warehouse,
    items: balances
      .filter((b) => b.onHand - b.reserved > 0 && b.variant.product.productType !== "BUNDLE")
      .map((b) => ({ id: b.variant.id, sku: b.variant.sku, label: variantLabel(b.variant), available: b.onHand - b.reserved })),
  };
}

const createSchema = z.object({
  fromWarehouseId: z.string().min(1, "Choose the source"),
  toWarehouseId: z.string().min(1, "Choose the destination"),
  note: z.string().trim().max(500).optional().default(""),
  items: z
    .array(z.object({ variantId: z.string().min(1), quantity: z.coerce.number().int("Whole units only").min(1, "At least 1").max(1_000_000, "Too large") }))
    .min(1, "Add at least one item")
    .max(200),
});

/** Locks both warehouses against being deactivated while this transaction runs. */
async function lockActiveWarehouses(tx: Tx, businessId: string, fromId: string, toId: string) {
  const rows = await tx.$queryRaw<{ id: string; isActive: boolean }[]>`
    SELECT "id", "isActive" FROM "warehouses" WHERE "businessId" = ${businessId} AND "id" IN (${fromId}, ${toId}) ORDER BY "id" FOR SHARE`;
  const active = (id: string) => rows.some((r) => r.id === id && r.isActive);
  if (!active(fromId)) throw new ValidationError("The source warehouse is not active.", { fromWarehouseId: "Choose an active warehouse" });
  if (!active(toId)) throw new ValidationError("The destination warehouse is not active.", { toWarehouseId: "Choose an active warehouse" });
}

export async function createTransfer(actor: StaffActor, raw: unknown) {
  assertCan(actor, "inventory.transfer");
  await assertModuleEnabled(actor.businessId, "transfers");
  const input = createSchema.parse(raw);
  if (input.fromWarehouseId === input.toWarehouseId) throw new ValidationError("Choose two different warehouses.", { toWarehouseId: "Choose another warehouse" });
  await assertWarehouseAllowed(actor, input.fromWarehouseId);
  const ids = input.items.map((i) => i.variantId);
  if (new Set(ids).size !== ids.length) throw new ValidationError("Each item can appear once; combine the quantities.", { items: "Each item can appear once; combine the quantities." });
  return db.$transaction(async (tx) => {
    await lockActiveWarehouses(tx, actor.businessId, input.fromWarehouseId, input.toWarehouseId);
    const variants = await tx.productVariant.findMany({
      where: { id: { in: ids }, businessId: actor.businessId },
      select: { id: true, trackInventory: true, product: { select: { productType: true } }, stock: { where: { warehouseId: input.fromWarehouseId }, select: { onHand: true, reserved: true } } },
    });
    const errors: Record<string, string> = {};
    input.items.forEach((item, i) => {
      const v = variants.find((x) => x.id === item.variantId);
      if (!v) errors[`items.${i}.variantId`] = "Unknown item";
      else if (v.product.productType === "BUNDLE") errors[`items.${i}.variantId`] = "Transfer the bundle's components instead";
      else if (!v.trackInventory) errors[`items.${i}.variantId`] = "Stock is not tracked for this item";
      else {
        const available = (v.stock[0]?.onHand ?? 0) - (v.stock[0]?.reserved ?? 0);
        if (item.quantity > available) errors[`items.${i}.quantity`] = `Only ${Math.max(0, available)} available`;
      }
    });
    if (Object.keys(errors).length) throw new ValidationError("Please correct the highlighted items.", errors);
    const number = formatDocumentNumber("TRF", await nextSequenceValue(tx, actor.businessId, "TRANSFER"));
    const transfer = await tx.stockTransfer.create({
      data: {
        businessId: actor.businessId,
        number,
        fromWarehouseId: input.fromWarehouseId,
        toWarehouseId: input.toWarehouseId,
        note: input.note || null,
        createdById: actor.userId,
        stockTransferItems: { create: input.items },
      },
    });
    await recordAudit(tx, actor, { action: "transfer.created", entityType: "StockTransfer", entityId: transfer.id, after: { number, from: input.fromWarehouseId, to: input.toWarehouseId, items: input.items } });
    return transfer;
  }, HEAVY_TRANSACTION);
}

async function ownedTransfer(actor: StaffActor, id: string) {
  const transfer = await db.stockTransfer.findFirst({ where: { id, businessId: actor.businessId, ...(await scopeWhere(actor)) }, select: { id: true, fromWarehouseId: true, toWarehouseId: true } });
  if (!transfer) throw new NotFoundError("Transfer");
  return transfer;
}

const dispatchSchema = z.object({
  picks: z
    .array(z.object({ itemId: z.string().min(1), recordId: z.string().min(1), quantity: z.coerce.number().int().min(1).max(1_000_000) }))
    .max(MAX_TRANSFER_PICKS, `At most ${MAX_TRANSFER_PICKS} batch and serial records in one transfer`)
    .default([]),
});

/**
 * DRAFT → IN_TRANSIT: units leave the source. Units reserved for orders can never be taken. Products that
 * use batch or serial records need the records that leave, covering every unit.
 */
export async function dispatchTransfer(actor: StaffActor, id: string, raw: unknown = {}) {
  assertCan(actor, "inventory.transfer");
  await assertModuleEnabled(actor.businessId, "transfers");
  const { picks } = dispatchSchema.parse(raw);
  const owned = await ownedTransfer(actor, id);
  await assertWarehouseAllowed(actor, owned.fromWarehouseId);
  return db.$transaction(async (tx) => {
    // Warehouses before the transfer: the same lock order as createTransfer and warehouse deactivation.
    await lockActiveWarehouses(tx, actor.businessId, owned.fromWarehouseId, owned.toWarehouseId);
    const claimed = await tx.stockTransfer.updateMany({ where: { id, businessId: actor.businessId, status: "DRAFT" }, data: { status: "IN_TRANSIT", dispatchedById: actor.userId, dispatchedAt: new Date() } });
    if (claimed.count !== 1) throw new ConflictError("Only a draft transfer can be dispatched. Reload the page.");
    const transfer = await tx.stockTransfer.findUniqueOrThrow({
      where: { id },
      include: { stockTransferItems: { orderBy: { variantId: "asc" }, include: { variant: { select: { sku: true, costMinor: true, product: { select: { trackingMode: true } } } } } } },
    });
    const short: string[] = [];
    for (const item of transfer.stockTransferItems) {
      try {
        await applyMovement(tx, {
          businessId: actor.businessId,
          warehouseId: transfer.fromWarehouseId,
          variantId: item.variantId,
          type: "TRANSFER_OUT",
          onHandDelta: -item.quantity,
          unitCostMinor: item.variant.costMinor,
          reason: `Transfer ${transfer.number} dispatched`,
          sourceType: "StockTransfer",
          sourceId: transfer.id,
          actor: { type: "STAFF", id: actor.userId },
        });
      } catch (error) {
        if (error instanceof InsufficientStockError) short.push(item.variant.sku);
        else throw error;
      }
    }
    if (short.length) throw new DomainError(`Not enough unreserved stock at the source for: ${short.join(", ")}. Nothing was moved.`, "INSUFFICIENT_STOCK");
    await sendTransferRecords(
      tx,
      actor,
      transfer,
      transfer.stockTransferItems.map((i) => ({ id: i.id, variantId: i.variantId, quantity: i.quantity, tracked: i.variant.product.trackingMode !== "NONE" })),
      picks,
    );
    await recordAudit(tx, actor, { action: "transfer.dispatched", entityType: "StockTransfer", entityId: id, before: { status: "DRAFT" }, after: { status: "IN_TRANSIT", number: transfer.number } });
    return transfer.number;
  }, HEAVY_TRANSACTION);
}

const cancelSchema = z.object({ reason: z.string().trim().min(3, "Give a reason").max(300) });

/** Drafts only: a dispatched transfer has stock on the road and must be received. */
export async function cancelTransfer(actor: StaffActor, id: string, raw: unknown) {
  assertCan(actor, "inventory.transfer");
  await assertModuleEnabled(actor.businessId, "transfers");
  const { reason } = cancelSchema.parse(raw);
  const owned = await ownedTransfer(actor, id);
  await assertWarehouseAllowed(actor, owned.fromWarehouseId);
  await db.$transaction(async (tx) => {
    const claimed = await tx.stockTransfer.updateMany({ where: { id, businessId: actor.businessId, status: "DRAFT" }, data: { status: "CANCELLED" } });
    if (claimed.count !== 1) throw new ConflictError("Only a draft transfer can be cancelled. Reload the page.");
    await recordAudit(tx, actor, { action: "transfer.cancelled", entityType: "StockTransfer", entityId: id, before: { status: "DRAFT" }, after: { status: "CANCELLED" }, reason });
  });
}

const receiveSchema = z.object({
  reason: z.string().trim().max(300).optional().default(""),
  lines: z
    .array(
      z.object({
        itemId: z.string().min(1),
        receivedQty: z.string().trim().regex(/^\d{1,7}$/, "Enter a whole number").transform(Number),
        shortage: z.union([z.literal(""), z.enum(SHORTAGE_ACTIONS)]).optional().default(""),
      }),
    )
    .min(1)
    .max(200),
  /** Batch and serial records that arrived; only needed for items of which part arrived. */
  arrivals: z
    .array(z.object({ recordId: z.string().min(1), quantity: z.coerce.number().int().min(0).max(1_000_000) }))
    .max(MAX_TRANSFER_PICKS)
    .default([]),
});

/**
 * IN_TRANSIT → RECEIVED, once. Received units enter the destination. Missing units go back to the
 * source only when the receiver says so; otherwise they are recorded as lost (audit + note), which
 * leaves them out of both warehouses.
 */
export async function receiveTransfer(actor: StaffActor, id: string, raw: unknown) {
  assertCan(actor, "inventory.transfer");
  await assertModuleEnabled(actor.businessId, "transfers");
  const input = receiveSchema.parse(raw);
  const owned = await ownedTransfer(actor, id);
  await assertWarehouseAllowed(actor, owned.toWarehouseId);
  if (input.lines.some((l) => l.shortage === "RETURN")) await assertWarehouseAllowed(actor, owned.fromWarehouseId);
  return db.$transaction(async (tx) => {
    const claimed = await tx.stockTransfer.updateMany({ where: { id, businessId: actor.businessId, status: "IN_TRANSIT" }, data: { status: "RECEIVED", receivedById: actor.userId, receivedAt: new Date() } });
    if (claimed.count !== 1) throw new ConflictError("Only a transfer in transit can be received. Reload the page.");
    const transfer = await tx.stockTransfer.findUniqueOrThrow({
      where: { id },
      include: { stockTransferItems: { orderBy: { variantId: "asc" }, include: { variant: { select: { sku: true, costMinor: true } } } } },
    });
    const { lines, errors } = planReceipt(transfer.stockTransferItems, input.lines, input.reason);
    if (Object.keys(errors).length) throw new ValidationError(errors.lines ?? "Please correct the highlighted items.", errors);
    const returned: string[] = [];
    const lost: string[] = [];
    for (const item of transfer.stockTransferItems) {
      const line = lines.find((l) => l.itemId === item.id)!;
      const base = {
        businessId: actor.businessId,
        variantId: item.variantId,
        type: "TRANSFER_IN" as const,
        unitCostMinor: item.variant.costMinor,
        sourceType: "StockTransfer",
        sourceId: transfer.id,
        actor: { type: "STAFF" as const, id: actor.userId },
      };
      if (line.received > 0) {
        await applyMovement(tx, { ...base, warehouseId: transfer.toWarehouseId, onHandDelta: line.received, reason: `Transfer ${transfer.number} received` });
        await tx.stockTransferItem.update({ where: { id: item.id }, data: { receivedQty: line.received } });
      }
      if (line.returnedToSource > 0) {
        await applyMovement(tx, { ...base, warehouseId: transfer.fromWarehouseId, onHandDelta: line.returnedToSource, reason: `Transfer ${transfer.number}: shortage returned to source`, note: input.reason });
        returned.push(`${line.returnedToSource}× ${item.variant.sku}`);
      }
      if (line.lost > 0) lost.push(`${line.lost}× ${item.variant.sku}`);
    }
    await receiveTransferRecords(tx, actor, transfer, lines, new Map(input.arrivals.map((a) => [a.recordId, a.quantity])), input.reason);
    if (returned.length || lost.length) {
      const shortage = [returned.length ? `Returned to source: ${returned.join(", ")}` : "", lost.length ? `Recorded as lost: ${lost.join(", ")}` : "", `Reason: ${input.reason}`].filter(Boolean).join(". ");
      await tx.stockTransfer.update({ where: { id }, data: { note: [transfer.note, shortage].filter(Boolean).join("\n") } });
    }
    await recordAudit(tx, actor, {
      action: "transfer.received",
      entityType: "StockTransfer",
      entityId: id,
      before: { status: "IN_TRANSIT" },
      after: { status: "RECEIVED", number: transfer.number, lines },
      reason: input.reason || null,
    });
    if (lost.length) await recordAudit(tx, actor, { action: "transfer.shortage_lost", entityType: "StockTransfer", entityId: id, after: { number: transfer.number, lost }, reason: input.reason });
    return transfer.number;
  }, HEAVY_TRANSACTION);
}
