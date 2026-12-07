import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertWarehouseAllowed, scopedWarehouseIds } from "@/modules/identity/scope";
import { deactivationBlockedReason, WAREHOUSE_CODE } from "./transfer-rules";

type Tx = Prisma.TransactionClient;

export const BALANCES_PAGE_SIZE = 50;

/** All warehouses (names are needed to choose a destination); `allowed` is the actor's record scope. */
export async function listWarehouses(actor: StaffActor, options: { includeInactive?: boolean } = {}) {
  assertCan(actor, "inventory.transfer");
  await assertModuleEnabled(actor.businessId, "transfers");
  const [warehouses, totals, scoped] = await Promise.all([
    db.warehouse.findMany({ where: { businessId: actor.businessId, ...(options.includeInactive ? {} : { isActive: true }) }, orderBy: [{ isDefault: "desc" }, { name: "asc" }] }),
    db.stockBalance.groupBy({ by: ["warehouseId"], where: { warehouse: { businessId: actor.businessId } }, _sum: { onHand: true, reserved: true } }),
    scopedWarehouseIds(actor),
  ]);
  return warehouses.map((w) => {
    const t = totals.find((x) => x.warehouseId === w.id);
    const allowed = !scoped || scoped.includes(w.id);
    return { ...w, allowed, onHand: allowed ? (t?._sum.onHand ?? 0) : null, reserved: allowed ? (t?._sum.reserved ?? 0) : null };
  });
}

/** Variants that hold stock in one warehouse. */
export async function listWarehouseBalances(actor: StaffActor, warehouseId: string, rawPage: number) {
  assertCan(actor, "inventory.transfer");
  await assertModuleEnabled(actor.businessId, "transfers");
  const warehouse = await db.warehouse.findFirst({ where: { id: warehouseId, businessId: actor.businessId } });
  if (!warehouse) throw new NotFoundError("Warehouse");
  await assertWarehouseAllowed(actor, warehouse.id);
  const page = Math.max(1, Math.floor(rawPage) || 1);
  const where: Prisma.StockBalanceWhereInput = { warehouseId: warehouse.id, OR: [{ onHand: { gt: 0 } }, { reserved: { gt: 0 } }] };
  const [rows, total] = await Promise.all([
    db.stockBalance.findMany({
      where,
      orderBy: [{ variant: { product: { title: "asc" } } }, { variant: { position: "asc" } }, { id: "asc" }],
      skip: (page - 1) * BALANCES_PAGE_SIZE,
      take: BALANCES_PAGE_SIZE,
      select: { variantId: true, onHand: true, reserved: true, variant: { select: { sku: true, title: true, product: { select: { title: true, productType: true } } } } },
    }),
    db.stockBalance.count({ where }),
  ]);
  return {
    warehouse,
    rows: rows.map((r) => ({
      variantId: r.variantId,
      sku: r.variant.sku,
      label: r.variant.product.productType === "SIMPLE" ? r.variant.product.title : `${r.variant.product.title} · ${r.variant.title}`,
      onHand: r.onHand,
      reserved: r.reserved,
      available: r.onHand - r.reserved,
    })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / BALANCES_PAGE_SIZE)),
  };
}

const warehouseSchema = z.object({
  code: z.string().trim().toUpperCase().regex(WAREHOUSE_CODE, "Use 2–20 letters, digits or hyphens"),
  name: z.string().trim().min(2, "Enter the warehouse name").max(120),
  address: z.string().trim().max(500).optional().default(""),
});

export async function saveWarehouse(actor: StaffActor, id: string | null, raw: unknown) {
  assertCan(actor, "inventory.transfer");
  await assertModuleEnabled(actor.businessId, "transfers");
  const input = warehouseSchema.parse(raw);
  if (id) await assertWarehouseAllowed(actor, id);
  else if (await scopedWarehouseIds(actor)) throw new DomainError("Your account is limited to certain warehouses, so it cannot add one.", "OUT_OF_SCOPE");
  const data = { code: input.code, name: input.name, address: input.address || null };
  try {
    return await db.$transaction(async (tx) => {
      const before = id ? await tx.warehouse.findFirst({ where: { id, businessId: actor.businessId } }) : null;
      if (id && !before) throw new NotFoundError("Warehouse");
      const saved = before ? await tx.warehouse.update({ where: { id: before.id }, data }) : await tx.warehouse.create({ data: { ...data, businessId: actor.businessId, isDefault: false } });
      await recordAudit(tx, actor, {
        action: before ? "warehouse.updated" : "warehouse.created",
        entityType: "Warehouse",
        entityId: saved.id,
        before: before ? { code: before.code, name: before.name, address: before.address } : undefined,
        after: data,
      });
      return saved;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ValidationError("Another warehouse already uses this code.", { code: "Already used" });
    throw error;
  }
}

async function warehouseUse(tx: Tx, warehouse: { id: string; isDefault: boolean }) {
  const stock = await tx.stockBalance.aggregate({ where: { warehouseId: warehouse.id }, _sum: { onHand: true, reserved: true } });
  return {
    isDefault: warehouse.isDefault,
    unitsOnHand: stock._sum.onHand ?? 0,
    unitsReserved: stock._sum.reserved ?? 0,
    openTransfers: await tx.stockTransfer.count({ where: { status: { in: ["DRAFT", "IN_TRANSIT"] }, OR: [{ fromWarehouseId: warehouse.id }, { toWarehouseId: warehouse.id }] } }),
    activeLocations: await tx.retailLocation.count({ where: { warehouseId: warehouse.id, isActive: true } }),
    openPurchaseOrders: await tx.purchaseOrder.count({ where: { warehouseId: warehouse.id, status: { in: ["DRAFT", "ORDERED", "PARTIALLY_RECEIVED"] } } }),
    openWorkOrders: await tx.workOrder.count({ where: { warehouseId: warehouse.id, status: { in: ["DRAFT", "RELEASED", "IN_PROGRESS"] } } }),
  };
}

/** Deactivating is refused while anything still depends on the warehouse; the default never can be. */
export async function setWarehouseActive(actor: StaffActor, id: string, active: boolean) {
  assertCan(actor, "inventory.transfer");
  await assertModuleEnabled(actor.businessId, "transfers");
  await assertWarehouseAllowed(actor, id);
  return db.$transaction(async (tx) => {
    // The update locks the row first, so a transfer being created at the same moment waits for the outcome.
    const changed = await tx.warehouse.updateMany({ where: { id, businessId: actor.businessId, isActive: !active }, data: { isActive: active } });
    const warehouse = await tx.warehouse.findFirst({ where: { id, businessId: actor.businessId } });
    if (!warehouse) throw new NotFoundError("Warehouse");
    if (changed.count !== 1) return warehouse;
    if (!active) {
      const blocked = deactivationBlockedReason(await warehouseUse(tx, warehouse));
      if (blocked) throw new DomainError(blocked, "WAREHOUSE_IN_USE");
    }
    await recordAudit(tx, actor, { action: active ? "warehouse.activated" : "warehouse.deactivated", entityType: "Warehouse", entityId: id, before: { isActive: !active }, after: { isActive: active, code: warehouse.code } });
    return warehouse;
  });
}
