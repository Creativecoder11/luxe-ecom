import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { scopedWarehouseIds } from "@/modules/identity/scope";
import { getCommerceSettings } from "@/modules/settings/commerce.service";
import { applyMovement } from "./ledger";
import { chooseWarehouse, usableWarehouses } from "./warehouse-choice";

export const ADJUSTMENT_REASONS = {
  OPENING_BALANCE: "Opening balance / initial count",
  COUNT_CORRECTION: "Stock count correction",
  DAMAGED: "Damaged or expired",
  FOUND: "Found stock",
  LOST: "Lost or stolen",
  OTHER: "Other (note required)",
} as const;

export type AdjustmentReason = keyof typeof ADJUSTMENT_REASONS;

export const adjustmentSchema = z
  .object({
    variantId: z.string().min(1),
    warehouseId: z.string().optional(),
    quantity: z.coerce.number().int("Enter a whole number").refine((n) => n !== 0, "Enter a non-zero quantity").refine((n) => Math.abs(n) <= 100_000, "Too large"),
    reason: z.enum(Object.keys(ADJUSTMENT_REASONS) as [AdjustmentReason, ...AdjustmentReason[]]),
    note: z.string().trim().max(500).optional().default(""),
    /** Units on hand the person saw. A double click, or someone else's change in between, is refused instead of adding up. */
    seenOnHand: z.coerce.number().int().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.reason === "OTHER" && !v.note) ctx.addIssue({ code: "custom", path: ["note"], message: "Explain the adjustment" });
    if ((v.reason === "DAMAGED" || v.reason === "LOST") && v.quantity > 0) ctx.addIssue({ code: "custom", path: ["quantity"], message: "Damaged or lost stock is a negative quantity" });
    if ((v.reason === "FOUND" || v.reason === "OPENING_BALANCE") && v.quantity < 0) ctx.addIssue({ code: "custom", path: ["quantity"], message: "This reason adds stock" });
  });

/** Manual stock adjustment with a reason; cannot push available stock below zero. */
export async function adjustStock(actor: StaffActor, raw: unknown) {
  assertCan(actor, "inventory.adjust");
  const input = adjustmentSchema.parse(raw);
  const variant = await db.productVariant.findFirst({ where: { id: input.variantId, businessId: actor.businessId }, select: { id: true, sku: true, trackInventory: true, costMinor: true, product: { select: { productType: true } } } });
  if (!variant) throw new NotFoundError("Variant");
  if (variant.product.productType === "BUNDLE") throw new ValidationError("A bundle has no stock of its own. Adjust the products it contains.");
  if (!variant.trackInventory) throw new ValidationError("Stock is not tracked for this variant.");
  const { id: warehouseId, name: warehouseName } = await chooseWarehouse(actor, input.warehouseId);
  const type = input.reason === "OPENING_BALANCE" ? "OPENING_BALANCE" : input.reason === "DAMAGED" ? "DAMAGE" : input.quantity > 0 ? "ADJUSTMENT_IN" : "ADJUSTMENT_OUT";

  return db.$transaction(async (tx) => {
    const result = await applyMovement(tx, {
      businessId: actor.businessId,
      warehouseId,
      variantId: variant.id,
      type,
      onHandDelta: input.quantity,
      // Stock leaving without a sale is valued at the current average cost, so a write-off can be posted (D-073).
      ...(input.quantity < 0 ? { unitCostMinor: variant.costMinor } : {}),
      reason: input.reason,
      note: input.note || null,
      sourceType: "Adjustment",
      actor: { type: "STAFF", id: actor.userId },
    });
    // The movement holds the row lock; throwing takes it back.
    if (input.seenOnHand !== undefined && result.onHand - input.quantity !== input.seenOnHand) throw new ConflictError(`Stock changed meanwhile (now ${result.onHand - input.quantity} on hand). Nothing was changed. Reload and check.`);
    await recordAudit(tx, actor, {
      action: "stock.adjusted",
      entityType: "ProductVariant",
      entityId: variant.id,
      after: { sku: variant.sku, warehouse: warehouseName, quantity: input.quantity, reason: input.reason, note: input.note, onHandAfter: result.onHand },
      reason: input.note || ADJUSTMENT_REASONS[input.reason],
    });
    return result;
  });
}

export type StockFilter = "all" | "low" | "out" | "damaged";

/**
 * Units that are out of sellable stock because of damage (PRD §8): written off as damaged in this warehouse,
 * and returned in damaged condition (never put back on the shelf). Returns carry no warehouse: they are
 * counted in the main one, and left out for staff limited to warehouses.
 */
async function damagedUnits(businessId: string, warehouseId: string, includeReturns: boolean): Promise<Map<string, number>> {
  const [writeOffs, returns] = await Promise.all([
    db.stockMovement.groupBy({ by: ["variantId"], where: { businessId, warehouseId, type: "DAMAGE" }, _sum: { onHandDelta: true } }),
    includeReturns
      ? db.returnItem.findMany({ where: { condition: "DAMAGED", returnRequest: { businessId, status: "COMPLETED" }, orderItem: { variantId: { not: null } } }, select: { quantity: true, orderItem: { select: { variantId: true } } } })
      : [],
  ]);
  const units = new Map<string, number>();
  for (const w of writeOffs) units.set(w.variantId, -(w._sum.onHandDelta ?? 0));
  for (const r of returns) units.set(r.orderItem.variantId!, (units.get(r.orderItem.variantId!) ?? 0) + r.quantity);
  return units;
}

export interface StockRow {
  variantId: string;
  productId: string;
  productTitle: string;
  variantTitle: string;
  sku: string;
  trackInventory: boolean;
  onHand: number;
  reserved: number;
  available: number;
  /** Units lost to damage so far; never part of on hand. */
  damaged: number;
  threshold: number;
  status: "ok" | "low" | "out" | "untracked";
}

export const STOCK_PAGE_SIZE = 50;

export async function listStock(actor: StaffActor, filters: { q?: string; filter?: StockFilter; warehouseId?: string; page?: number }) {
  assertCan(actor, "inventory.view");
  const [settings, warehouses, allowed] = await Promise.all([getCommerceSettings(db, actor.businessId), usableWarehouses(actor), scopedWarehouseIds(actor)]);
  // A warehouse the actor cannot use falls back to their first one.
  const warehouse = warehouses.find((w) => w.id === filters.warehouseId) ?? warehouses[0];
  if (!warehouse) throw new DomainError("Your account has no active warehouse.", "OUT_OF_SCOPE");
  const warehouseId = warehouse.id;
  const q = filters.q?.trim();
  const where: Prisma.ProductVariantWhereInput = {
    businessId: actor.businessId,
    product: { status: { not: "ARCHIVED" } },
    ...(q ? { OR: [{ sku: { contains: q, mode: "insensitive" } }, { product: { title: { contains: q, mode: "insensitive" } } }] } : {}),
  };
  const variants = await db.productVariant.findMany({
    where,
    orderBy: [{ product: { title: "asc" } }, { position: "asc" }],
    select: {
      id: true,
      sku: true,
      title: true,
      trackInventory: true,
      lowStockThreshold: true,
      product: { select: { id: true, title: true, productType: true } },
      stock: { where: { warehouseId }, select: { onHand: true, reserved: true } },
    },
  });
  const damaged = await damagedUnits(actor.businessId, warehouseId, allowed === null && warehouse.isDefault);
  // Bundles are stocked as their components, which are listed themselves.
  const rows: StockRow[] = variants.filter((v) => v.product.productType !== "BUNDLE").map((v) => {
    const onHand = v.stock[0]?.onHand ?? 0;
    const reserved = v.stock[0]?.reserved ?? 0;
    const available = onHand - reserved;
    const threshold = v.lowStockThreshold ?? settings.lowStockThreshold;
    const status: StockRow["status"] = !v.trackInventory ? "untracked" : available <= 0 ? "out" : available <= threshold ? "low" : "ok";
    return {
      variantId: v.id,
      productId: v.product.id,
      productTitle: v.product.title,
      variantTitle: v.product.productType === "SIMPLE" ? "" : v.title,
      sku: v.sku,
      trackInventory: v.trackInventory,
      onHand,
      reserved,
      available,
      damaged: damaged.get(v.id) ?? 0,
      threshold,
      status,
    };
  });
  const filtered = filters.filter === "low" ? rows.filter((r) => r.status === "low" || r.status === "out") : filters.filter === "out" ? rows.filter((r) => r.status === "out") : filters.filter === "damaged" ? rows.filter((r) => r.damaged > 0) : rows;
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  return {
    warehouse,
    warehouses,
    rows: filtered.slice((page - 1) * STOCK_PAGE_SIZE, page * STOCK_PAGE_SIZE),
    total: filtered.length,
    page,
    pageCount: Math.max(1, Math.ceil(filtered.length / STOCK_PAGE_SIZE)),
    counts: {
      low: rows.filter((r) => r.status === "low").length,
      out: rows.filter((r) => r.status === "out").length,
      damaged: rows.filter((r) => r.damaged > 0).length,
    },
  };
}

export const MOVEMENTS_PAGE_SIZE = 50;
export const FILTERABLE_MOVEMENT_TYPES = ["OPENING_BALANCE", "RECEIPT", "ADJUSTMENT_IN", "ADJUSTMENT_OUT", "DAMAGE", "RESERVE", "RELEASE", "SALE", "RETURN_RESTOCK"] as const;

export async function listMovements(actor: StaffActor, filters: { variantId?: string; q?: string; type?: string; warehouseId?: string; page?: number }) {
  assertCan(actor, "inventory.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const [warehouseIds, warehouses] = await Promise.all([scopedWarehouseIds(actor), usableWarehouses(actor)]);
  const warehouse = warehouses.find((w) => w.id === filters.warehouseId);
  const q = filters.q?.trim();
  // Only types the code has always known are used as a filter (newer ones may not exist in the database yet).
  const type = FILTERABLE_MOVEMENT_TYPES.find((t) => t === filters.type);
  const where: Prisma.StockMovementWhereInput = {
    businessId: actor.businessId,
    ...(warehouse ? { warehouseId: warehouse.id } : warehouseIds ? { warehouseId: { in: warehouseIds } } : {}),
    ...(filters.variantId ? { variantId: filters.variantId } : {}),
    ...(type ? { type } : {}),
    ...(q ? { variant: { OR: [{ sku: { contains: q, mode: "insensitive" } }, { product: { title: { contains: q, mode: "insensitive" } } }] } } : {}),
  };
  const [rows, total] = await Promise.all([
    db.stockMovement.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * MOVEMENTS_PAGE_SIZE,
      take: MOVEMENTS_PAGE_SIZE,
      include: { warehouse: { select: { name: true } }, variant: { select: { sku: true, title: true, product: { select: { id: true, title: true } } } } },
    }),
    db.stockMovement.count({ where }),
  ]);
  const actorIds = [...new Set(rows.map((r) => r.actorId).filter((id): id is string => !!id))];
  const users = actorIds.length ? await db.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  const receiptIds = [...new Set(rows.flatMap((r) => (r.sourceType === "GoodsReceipt" && r.sourceId ? [r.sourceId] : [])))];
  const receipts = receiptIds.length ? await db.goodsReceipt.findMany({ where: { id: { in: receiptIds }, businessId: actor.businessId }, select: { id: true, purchaseOrderId: true } }) : [];
  const orderOfReceipt = new Map(receipts.map((r) => [r.id, r.purchaseOrderId]));
  return {
    warehouses,
    warehouse: warehouse ?? null,
    rows: rows.map((r) => ({ ...r, actorName: r.actorId ? (names.get(r.actorId) ?? null) : null, purchaseOrderId: r.sourceType === "GoodsReceipt" && r.sourceId ? (orderOfReceipt.get(r.sourceId) ?? null) : null })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / MOVEMENTS_PAGE_SIZE)),
  };
}
