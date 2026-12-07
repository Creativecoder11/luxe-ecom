import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { displayMinor } from "@/lib/big-minor";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { parseMajorToMinor } from "@/lib/money";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertBusinessWide } from "@/modules/finance/scope";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { assertWarehouseAllowed, scopedWarehouseIds } from "@/modules/identity/scope";
import { usableWarehouses } from "@/modules/inventory/warehouse-choice";
import { applyMovement, InsufficientStockError } from "@/modules/inventory/ledger";
import { lockVariantCost } from "@/modules/inventory/variant-cost";
import { movingAverageCost } from "@/modules/purchasing/costing";
import { averageConsumedCost, canMoveWorkOrder, completionBlockedReason, findBomCycle, outputUnitCost, requiredQuantity } from "./rules";

type Tx = Prisma.TransactionClient;

export const PRODUCTION_PAGE_SIZE = 50;

async function allow(actor: StaffActor, permission: "production.view" | "production.manage") {
  assertCan(actor, permission);
  await assertModuleEnabled(actor.businessId, "production");
  await assertBusinessWide(actor);
}

const variantSelect = { sku: true, title: true, product: { select: { title: true, productType: true } } } satisfies Prisma.ProductVariantSelect;

export function variantLabel(v: { title: string; product: { title: string; productType: string } }): string {
  return v.product.productType === "SIMPLE" ? v.product.title : `${v.product.title} · ${v.title}`;
}

/** Stock-tracked variants that can be made or consumed (bundles have no stock of their own). */
export async function listProducibleVariants(actor: StaffActor) {
  await allow(actor, "production.view");
  const variants = await db.productVariant.findMany({
    where: { businessId: actor.businessId, trackInventory: true, product: { status: { not: "ARCHIVED" } } },
    orderBy: [{ product: { title: "asc" } }, { position: "asc" }],
    select: { id: true, ...variantSelect },
  });
  return variants.filter((v) => v.product.productType !== "BUNDLE").map((v) => ({ id: v.id, sku: v.sku, label: variantLabel(v) }));
}

/**
 * Same choice as purchases (inventory/warehouse-choice.ts): the actor's own warehouses when limited, otherwise the
 * main warehouse only until Transfers is on (Release 1 is single-warehouse, PRD §8; D-084).
 */
export async function listProductionWarehouses(actor: StaffActor) {
  await allow(actor, "production.view");
  return usableWarehouses(actor);
}

// ---------- Bills of materials ----------

const bomSchema = z.object({
  variantId: z.string().min(1, "Choose the product to make"),
  name: z.string().trim().min(2, "Enter a name").max(120),
  outputQty: z.coerce.number().int("Whole units only").min(1, "At least 1").max(1_000_000),
  note: z.string().trim().max(500).optional().default(""),
  items: z
    .array(z.object({ variantId: z.string().min(1, "Choose a material"), quantity: z.coerce.number().int("Whole units only").min(1, "At least 1").max(1_000_000) }))
    .min(1, "Add at least one material")
    .max(100),
});

type BomInput = z.output<typeof bomSchema>;

/** Serializes BOM changes of one business, so two activations cannot close a cycle together. */
async function lockBoms(tx: Tx, businessId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`boms:${businessId}`}))`;
}

async function assertNoCycle(tx: Tx, businessId: string, variantId: string, componentIds: string[]) {
  const active = await tx.bom.findMany({ where: { businessId, status: "ACTIVE" }, select: { variantId: true, bomItems: { select: { variantId: true } } } });
  const path = findBomCycle(variantId, componentIds, new Map(active.map((b) => [b.variantId, b.bomItems.map((i) => i.variantId)])));
  if (!path) return;
  const variants = await tx.productVariant.findMany({ where: { id: { in: path }, businessId }, select: { id: true, sku: true } });
  const sku = new Map(variants.map((v) => [v.id, v.sku]));
  throw new ValidationError(`These materials need the product itself to be made: ${path.map((id) => sku.get(id) ?? "?").join(" → ")}.`, { items: "A product cannot be its own material" });
}

async function assertVariants(tx: Tx, actor: StaffActor, input: BomInput) {
  const componentIds = input.items.map((i) => i.variantId);
  if (new Set(componentIds).size !== componentIds.length) throw new ValidationError("Each material can appear once; combine the quantities.", { items: "Each material can appear once" });
  if (componentIds.includes(input.variantId)) throw new ValidationError("A product cannot be its own material.", { items: "A product cannot be its own material" });
  const ids = [input.variantId, ...componentIds];
  const variants = await tx.productVariant.findMany({ where: { id: { in: ids }, businessId: actor.businessId }, select: { id: true, sku: true, trackInventory: true, product: { select: { productType: true } } } });
  if (variants.length !== ids.length) throw new ValidationError("One of the products is not valid.", { items: "Choose valid products" });
  const unusable = variants.find((v) => !v.trackInventory || v.product.productType === "BUNDLE");
  if (unusable) throw new ValidationError(`${unusable.sku} has no tracked stock, so it cannot be made or consumed.`, { [unusable.id === input.variantId ? "variantId" : "items"]: "Choose products with tracked stock" });
  return componentIds;
}

export async function listBoms(actor: StaffActor, filters: { status?: string } = {}) {
  await allow(actor, "production.view");
  const status = (["DRAFT", "ACTIVE", "RETIRED"] as const).find((s) => s === filters.status);
  return db.bom.findMany({
    where: { businessId: actor.businessId, ...(status ? { status } : {}) },
    orderBy: [{ status: "asc" }, { name: "asc" }, { version: "desc" }],
    take: 300,
    include: { variant: { select: variantSelect }, _count: { select: { bomItems: true, workOrders: true } } },
  });
}

export async function getBom(actor: StaffActor, id: string) {
  await allow(actor, "production.view");
  const bom = await db.bom.findFirst({
    where: { id, businessId: actor.businessId },
    include: { variant: { select: variantSelect }, bomItems: { include: { variant: { select: { ...variantSelect, costMinor: true } } }, orderBy: { variant: { sku: "asc" } } }, _count: { select: { workOrders: true } } },
  });
  if (!bom) throw new NotFoundError("Bill of materials");
  return bom;
}

/** ACTIVE BOMs a work order can be made from. */
export async function listActiveBoms(actor: StaffActor) {
  await allow(actor, "production.view");
  const boms = await db.bom.findMany({ where: { businessId: actor.businessId, status: "ACTIVE" }, orderBy: { name: "asc" }, select: { id: true, name: true, version: true, outputQty: true, variant: { select: variantSelect } } });
  return boms.map((b) => ({ id: b.id, label: `${variantLabel(b.variant)} (${b.variant.sku}) · ${b.name} v${b.version}` }));
}

/** A new BOM is the next version of its product's BOMs. */
async function nextVersion(tx: Tx, variantId: string): Promise<number> {
  const latest = await tx.bom.aggregate({ where: { variantId }, _max: { version: true } });
  return (latest._max.version ?? 0) + 1;
}

export async function createBom(actor: StaffActor, raw: unknown) {
  await allow(actor, "production.manage");
  const input = bomSchema.parse(raw);
  return db.$transaction(async (tx) => {
    await lockBoms(tx, actor.businessId);
    const componentIds = await assertVariants(tx, actor, input);
    await assertNoCycle(tx, actor.businessId, input.variantId, componentIds);
    const version = await nextVersion(tx, input.variantId);
    const bom = await tx.bom.create({
      data: { businessId: actor.businessId, variantId: input.variantId, name: input.name, version, outputQty: input.outputQty, note: input.note || null, createdById: actor.userId, bomItems: { create: input.items } },
    });
    await recordAudit(tx, actor, { action: "bom.created", entityType: "Bom", entityId: bom.id, after: { ...input, version } });
    return { id: bom.id };
  }, HEAVY_TRANSACTION);
}

/** Drafts only; the product made never changes (versions are numbered per product). */
export async function updateBomDraft(actor: StaffActor, id: string, raw: unknown) {
  await allow(actor, "production.manage");
  const input = bomSchema.parse(raw);
  await db.$transaction(async (tx) => {
    await lockBoms(tx, actor.businessId);
    const before = await tx.bom.findFirst({ where: { id, businessId: actor.businessId }, include: { bomItems: { select: { variantId: true, quantity: true } } } });
    if (!before) throw new NotFoundError("Bill of materials");
    if (before.variantId !== input.variantId) throw new ValidationError("Create a new bill of materials for another product.", { variantId: "Cannot change" });
    const componentIds = await assertVariants(tx, actor, input);
    await assertNoCycle(tx, actor.businessId, input.variantId, componentIds);
    const updated = await tx.bom.updateMany({ where: { id, status: "DRAFT" }, data: { name: input.name, outputQty: input.outputQty, note: input.note || null } });
    if (updated.count !== 1) throw new ConflictError("Only drafts can be edited. Create a new version instead.");
    await tx.bomItem.deleteMany({ where: { bomId: id } });
    await tx.bomItem.createMany({ data: input.items.map((i) => ({ bomId: id, variantId: i.variantId, quantity: i.quantity })) });
    await recordAudit(tx, actor, { action: "bom.updated", entityType: "Bom", entityId: id, before: { name: before.name, outputQty: before.outputQty, note: before.note, items: before.bomItems }, after: input });
  }, HEAVY_TRANSACTION);
}

/** Activates a draft; the product's previous ACTIVE version is retired in the same transaction. */
export async function activateBom(actor: StaffActor, id: string) {
  await allow(actor, "production.manage");
  await db.$transaction(async (tx) => {
    await lockBoms(tx, actor.businessId);
    const bom = await tx.bom.findFirst({ where: { id, businessId: actor.businessId }, include: { bomItems: { select: { variantId: true, quantity: true } } } });
    if (!bom) throw new NotFoundError("Bill of materials");
    if (bom.status !== "DRAFT") throw new ConflictError("Only drafts can be activated.");
    if (bom.bomItems.length === 0) throw new ValidationError("Add at least one material first.");
    await assertNoCycle(tx, actor.businessId, bom.variantId, bom.bomItems.map((i) => i.variantId));
    const previous = await tx.bom.findFirst({ where: { variantId: bom.variantId, status: "ACTIVE" }, select: { id: true, version: true } });
    if (previous) await tx.bom.update({ where: { id: previous.id }, data: { status: "RETIRED" } });
    const updated = await tx.bom.updateMany({ where: { id, status: "DRAFT" }, data: { status: "ACTIVE" } });
    if (updated.count !== 1) throw new ConflictError("Only drafts can be activated.");
    await recordAudit(tx, actor, { action: "bom.activated", entityType: "Bom", entityId: id, before: { status: "DRAFT" }, after: { status: "ACTIVE", version: bom.version, retiredVersion: previous?.version ?? null } });
  }, HEAVY_TRANSACTION);
}

export async function retireBom(actor: StaffActor, id: string) {
  await allow(actor, "production.manage");
  await db.$transaction(async (tx) => {
    const bom = await tx.bom.findFirst({ where: { id, businessId: actor.businessId }, select: { status: true } });
    if (!bom) throw new NotFoundError("Bill of materials");
    const updated = await tx.bom.updateMany({ where: { id, status: { in: ["DRAFT", "ACTIVE"] } }, data: { status: "RETIRED" } });
    if (updated.count !== 1) throw new ConflictError("This version is already retired.");
    await recordAudit(tx, actor, { action: "bom.retired", entityType: "Bom", entityId: id, before: { status: bom.status }, after: { status: "RETIRED" } });
  });
}

/** Copies any version into a new draft. */
export async function createBomVersion(actor: StaffActor, id: string) {
  await allow(actor, "production.manage");
  return db.$transaction(async (tx) => {
    await lockBoms(tx, actor.businessId);
    const source = await tx.bom.findFirst({ where: { id, businessId: actor.businessId }, include: { bomItems: { select: { variantId: true, quantity: true } } } });
    if (!source) throw new NotFoundError("Bill of materials");
    const version = await nextVersion(tx, source.variantId);
    const bom = await tx.bom.create({
      data: { businessId: actor.businessId, variantId: source.variantId, name: source.name, version, outputQty: source.outputQty, note: source.note, createdById: actor.userId, bomItems: { create: source.bomItems } },
    });
    await recordAudit(tx, actor, { action: "bom.version_created", entityType: "Bom", entityId: bom.id, after: { version, copiedFromVersion: source.version, items: source.bomItems } });
    return { id: bom.id };
  }, HEAVY_TRANSACTION);
}

// ---------- Work orders ----------

const workOrderSchema = z.object({
  bomId: z.string().min(1, "Choose a bill of materials"),
  warehouseId: z.string().min(1, "Choose a warehouse"),
  plannedQty: z.coerce.number().int("Whole units only").min(1, "At least 1").max(1_000_000),
  note: z.string().trim().max(500).optional().default(""),
});

export async function listWorkOrders(actor: StaffActor, filters: { status?: string; page?: number }) {
  await allow(actor, "production.view");
  const allowed = await scopedWarehouseIds(actor);
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const status = (["DRAFT", "RELEASED", "IN_PROGRESS", "COMPLETED", "CANCELLED"] as const).find((s) => s === filters.status);
  const where: Prisma.WorkOrderWhereInput = { businessId: actor.businessId, ...(allowed ? { warehouseId: { in: allowed } } : {}), ...(status ? { status } : {}) };
  const [rows, total] = await Promise.all([
    db.workOrder.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * PRODUCTION_PAGE_SIZE,
      take: PRODUCTION_PAGE_SIZE,
      select: { id: true, number: true, status: true, qualityStatus: true, plannedQty: true, producedQty: true, rejectedQty: true, createdAt: true, warehouse: { select: { name: true } }, bom: { select: { version: true, variant: { select: variantSelect } } } },
    }),
    db.workOrder.count({ where }),
  ]);
  return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / PRODUCTION_PAGE_SIZE)) };
}

async function inScopeOrThrow(actor: StaffActor, id: string) {
  const found = await db.workOrder.findFirst({ where: { id, businessId: actor.businessId }, select: { warehouseId: true } });
  if (!found) throw new NotFoundError("Work order");
  await assertWarehouseAllowed(actor, found.warehouseId);
}

export async function getWorkOrder(actor: StaffActor, id: string) {
  await allow(actor, "production.view");
  await inScopeOrThrow(actor, id);
  const found = await db.workOrder.findFirst({
    where: { id, businessId: actor.businessId },
    include: {
      warehouse: { select: { name: true } },
      bom: { select: { id: true, name: true, version: true, outputQty: true, variantId: true, variant: { select: variantSelect } } },
      workOrderMaterials: { include: { variant: { select: { ...variantSelect, costMinor: true } } }, orderBy: { variant: { sku: "asc" } } },
    },
  });
  if (!found) throw new NotFoundError("Work order");
  const [balances, movements] = await Promise.all([
    db.stockBalance.findMany({ where: { warehouseId: found.warehouseId, variantId: { in: found.workOrderMaterials.map((m) => m.variantId) } }, select: { variantId: true, onHand: true, reserved: true } }),
    db.stockMovement.findMany({ where: { businessId: actor.businessId, sourceType: "WorkOrder", sourceId: found.id }, orderBy: { createdAt: "desc" }, take: 100, select: { id: true, type: true, onHandDelta: true, unitCostMinor: true, createdAt: true, variant: { select: { sku: true } } } }),
  ]);
  const { materialCostMinor, otherCostMinor, workOrderMaterials, ...order } = found;
  return {
    ...order,
    materialCostMinor: displayMinor(materialCostMinor),
    otherCostMinor: displayMinor(otherCostMinor),
    unitCostMinor: order.status === "COMPLETED" && order.producedQty > 0 ? outputUnitCost(materialCostMinor, otherCostMinor, order.producedQty) : null,
    materials: workOrderMaterials.map((m) => {
      const balance = balances.find((b) => b.variantId === m.variantId);
      return { id: m.id, sku: m.variant.sku, label: variantLabel(m.variant), plannedQty: m.plannedQty, consumedQty: m.consumedQty, unitCostMinor: m.unitCostMinor, currentCostMinor: m.variant.costMinor, available: (balance?.onHand ?? 0) - (balance?.reserved ?? 0) };
    }),
    movements,
  };
}

export async function createWorkOrder(actor: StaffActor, raw: unknown) {
  await allow(actor, "production.manage");
  const input = workOrderSchema.parse(raw);
  await assertWarehouseAllowed(actor, input.warehouseId);
  // D-084: only a warehouse the actor may use for stock (main only while Transfers is off).
  if (!(await usableWarehouses(actor)).some((w) => w.id === input.warehouseId)) throw new ValidationError("Choose one of your warehouses.", { warehouseId: "Choose one of your warehouses" });
  return db.$transaction(async (tx) => {
    const bom = await tx.bom.findFirst({ where: { id: input.bomId, businessId: actor.businessId, status: "ACTIVE" }, select: { id: true, version: true } });
    if (!bom) throw new ValidationError("Choose an active bill of materials.", { bomId: "Choose an active bill of materials" });
    const warehouse = await tx.warehouse.findFirst({ where: { id: input.warehouseId, businessId: actor.businessId, isActive: true }, select: { id: true } });
    if (!warehouse) throw new ValidationError("Choose an active warehouse.", { warehouseId: "Choose an active warehouse" });
    const number = formatDocumentNumber("WO", await nextSequenceValue(tx, actor.businessId, "WORK_ORDER"));
    const order = await tx.workOrder.create({ data: { businessId: actor.businessId, number, bomId: bom.id, warehouseId: warehouse.id, plannedQty: input.plannedQty, note: input.note || null, createdById: actor.userId } });
    await recordAudit(tx, actor, { action: "work_order.created", entityType: "WorkOrder", entityId: order.id, after: { number, ...input, bomVersion: bom.version } });
    return { id: order.id };
  });
}

/** Locks the order's row, so every step of one order runs after the other. Call inScopeOrThrow first. */
async function lockedOrder(tx: Tx, actor: StaffActor, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "work_orders" WHERE "id" = ${id} AND "businessId" = ${actor.businessId} FOR UPDATE`;
  const order = await tx.workOrder.findFirst({
    where: { id, businessId: actor.businessId },
    include: {
      warehouse: { select: { isActive: true, name: true } },
      bom: { select: { status: true, outputQty: true, variantId: true, variant: { select: { sku: true, trackInventory: true } }, bomItems: { select: { variantId: true, quantity: true } } } },
      workOrderMaterials: { include: { variant: { select: { sku: true, trackInventory: true } } }, orderBy: { variantId: "asc" } },
    },
  });
  if (!order) throw new NotFoundError("Work order");
  return order;
}

/** Snapshots the materials. Later BOM versions do not change a released order. */
export async function releaseWorkOrder(actor: StaffActor, id: string) {
  await allow(actor, "production.manage");
  await inScopeOrThrow(actor, id);
  await db.$transaction(async (tx) => {
    const order = await lockedOrder(tx, actor, id);
    if (!canMoveWorkOrder(order.status, "RELEASED")) throw new ConflictError("Only draft work orders can be released.");
    if (order.bom.status !== "ACTIVE") throw new ConflictError("This bill of materials is no longer active. Create a new work order.");
    if (!order.warehouse.isActive) throw new ConflictError(`Warehouse ${order.warehouse.name} is inactive.`);
    let materials: { variantId: string; plannedQty: number }[];
    try {
      materials = order.bom.bomItems.map((i) => ({ variantId: i.variantId, plannedQty: requiredQuantity(i.quantity, order.plannedQty, order.bom.outputQty) }));
    } catch (error) {
      if (error instanceof RangeError) throw new DomainError("The planned quantity needs more material than can be recorded.", "TOO_LARGE");
      throw error;
    }
    const updated = await tx.workOrder.updateMany({ where: { id, status: "DRAFT" }, data: { status: "RELEASED" } });
    if (updated.count !== 1) throw new ConflictError("Only draft work orders can be released.");
    await tx.workOrderMaterial.createMany({ data: materials.map((m) => ({ workOrderId: id, ...m })) });
    await recordAudit(tx, actor, { action: "work_order.released", entityType: "WorkOrder", entityId: id, before: { status: "DRAFT" }, after: { status: "RELEASED", materials } });
  }, HEAVY_TRANSACTION);
}

export async function startWorkOrder(actor: StaffActor, id: string) {
  await allow(actor, "production.manage");
  await inScopeOrThrow(actor, id);
  await db.$transaction(async (tx) => {
    const updated = await tx.workOrder.updateMany({ where: { id, businessId: actor.businessId, status: "RELEASED" }, data: { status: "IN_PROGRESS", startedAt: new Date() } });
    if (updated.count !== 1) throw new ConflictError("Only released work orders can be started.");
    await recordAudit(tx, actor, { action: "work_order.started", entityType: "WorkOrder", entityId: id, before: { status: "RELEASED" }, after: { status: "IN_PROGRESS" } });
  });
}

const quantity = z.coerce.number("Enter a whole number").int("Whole units only").min(0, "Cannot be negative").max(1_000_000_000);

const consumeSchema = z.object({
  lines: z.array(z.object({ materialId: z.string().min(1), quantity, /** Consumed units the form showed: a repeated submit no longer matches. */ seen: quantity })).min(1),
});

/** Takes materials out of stock at their current cost. Partial consumption is allowed; more than planned is not. */
export async function consumeMaterials(actor: StaffActor, id: string, raw: unknown) {
  await allow(actor, "production.manage");
  await inScopeOrThrow(actor, id);
  const lines = consumeSchema.parse(raw).lines.filter((l) => l.quantity > 0);
  if (lines.length === 0) throw new ValidationError("Enter a quantity for at least one material.");
  if (new Set(lines.map((l) => l.materialId)).size !== lines.length) throw new ValidationError("Each material can appear once.");
  await db.$transaction(async (tx) => {
    const order = await lockedOrder(tx, actor, id);
    if (order.status !== "IN_PROGRESS") throw new ConflictError("Start the work order before recording consumption.");
    const errors: Record<string, string> = {};
    for (const line of lines) {
      const material = order.workOrderMaterials.find((m) => m.id === line.materialId);
      if (!material) throw new NotFoundError("Material");
      if (material.consumedQty !== line.seen) throw new ConflictError("Consumption changed since you opened this page. Reload and check the quantities.");
      if (!material.variant.trackInventory) errors[line.materialId] = "Stock is no longer tracked for this material";
      else if (material.consumedQty + line.quantity > material.plannedQty) errors[line.materialId] = `Only ${material.plannedQty - material.consumedQty} left of the plan`;
    }
    if (Object.keys(errors).length) throw new ValidationError("Please correct the highlighted quantities.", errors);

    const consumed: { sku: string; quantity: number; unitCostMinor: number }[] = [];
    let total = BigInt(0);
    // Locked in variant order, like goods receipts, so a receipt cannot change a cost halfway and the two cannot deadlock.
    for (const material of [...order.workOrderMaterials].sort((a, b) => (a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0))) {
      const line = lines.find((l) => l.materialId === material.id);
      if (!line) continue;
      const cost = (await lockVariantCost(tx, actor.businessId, material.variantId)).costMinor;
      if (cost === null) throw new ValidationError(`${material.variant.sku} has no unit cost. Set its cost first.`, { [material.id]: "No unit cost" });
      try {
        await applyMovement(tx, { businessId: actor.businessId, warehouseId: order.warehouseId, variantId: material.variantId, type: "PRODUCTION_CONSUME", onHandDelta: -line.quantity, unitCostMinor: cost, note: order.number, sourceType: "WorkOrder", sourceId: order.id, actor: { type: "STAFF", id: actor.userId } });
      } catch (error) {
        if (error instanceof InsufficientStockError) throw new ValidationError(`Not enough ${material.variant.sku} available in ${order.warehouse.name}.`, { [material.id]: "Not enough stock" });
        throw error;
      }
      await tx.workOrderMaterial.update({ where: { id: material.id }, data: { consumedQty: { increment: line.quantity }, unitCostMinor: averageConsumedCost(material.consumedQty, material.unitCostMinor, line.quantity, cost) } });
      total += BigInt(line.quantity) * BigInt(cost);
      consumed.push({ sku: material.variant.sku, quantity: line.quantity, unitCostMinor: cost });
    }
    await tx.workOrder.update({ where: { id }, data: { materialCostMinor: { increment: total } } });
    await recordAudit(tx, actor, { action: "work_order.materials_consumed", entityType: "WorkOrder", entityId: id, after: { consumed, totalMinor: total } });
  }, HEAVY_TRANSACTION);
}

const qualitySchema = z.object({ quality: z.enum(["PASSED", "FAILED"], "Choose a result"), note: z.string().trim().max(500).optional().default("") });

/** A failed result can be changed after rework; every change is audited. */
export async function recordQuality(actor: StaffActor, id: string, raw: unknown) {
  await allow(actor, "production.manage");
  await inScopeOrThrow(actor, id);
  const input = qualitySchema.parse(raw);
  if (input.quality === "FAILED" && !input.note) throw new ValidationError("Say what failed.", { note: "Enter a reason" });
  await db.$transaction(async (tx) => {
    const order = await lockedOrder(tx, actor, id);
    if (order.status !== "IN_PROGRESS") throw new ConflictError("Quality is recorded while the work order is in progress.");
    await tx.workOrder.update({ where: { id }, data: { qualityStatus: input.quality } });
    await recordAudit(tx, actor, { action: "work_order.quality_recorded", entityType: "WorkOrder", entityId: id, before: { qualityStatus: order.qualityStatus }, after: { qualityStatus: input.quality }, reason: input.note || null });
  });
}

const completeSchema = z.object({
  goodQty: z.coerce.number("Enter a whole number").int("Whole units only").min(1, "At least 1 good unit; cancel the order when nothing was made").max(1_000_000),
  rejectedQty: quantity,
  otherCost: z.string().trim().optional().default(""),
});

/**
 * Good units enter stock at (material + other cost) ÷ good units, and the product's moving average cost
 * is updated. Rejected units are recorded but never stocked; their cost is carried by the good units.
 */
export async function completeWorkOrder(actor: StaffActor, id: string, raw: unknown) {
  await allow(actor, "production.manage");
  await inScopeOrThrow(actor, id);
  const input = completeSchema.parse(raw);
  const other = input.otherCost ? parseMajorToMinor(input.otherCost) : 0;
  if (other === null || other < 0) throw new ValidationError("Enter the other cost like 1500 or 1500.50.", { otherCost: "Enter an amount like 1500" });
  return db.$transaction(async (tx) => {
    const order = await lockedOrder(tx, actor, id);
    const blocked = completionBlockedReason({ status: order.status, qualityStatus: order.qualityStatus, materials: order.workOrderMaterials });
    if (blocked) throw new ConflictError(blocked);
    if (!order.bom.variant.trackInventory) throw new ConflictError(`Stock is no longer tracked for ${order.bom.variant.sku}.`);
    if (input.goodQty + input.rejectedQty > order.plannedQty) throw new ValidationError(`Good and rejected units cannot exceed the ${order.plannedQty} planned.`, { goodQty: "More than planned" });
    const otherCostMinor = BigInt(other);
    const unitCostMinor = outputUnitCost(order.materialCostMinor, otherCostMinor, input.goodQty);
    if (unitCostMinor === null) throw new ValidationError("The unit cost is too large to record. Check the quantities and costs.");
    const variantId = order.bom.variantId;
    await applyMovement(tx, { businessId: actor.businessId, warehouseId: order.warehouseId, variantId, type: "PRODUCTION_OUTPUT", onHandDelta: input.goodQty, unitCostMinor, note: order.number, sourceType: "WorkOrder", sourceId: order.id, actor: { type: "STAFF", id: actor.userId } });
    const variant = await lockVariantCost(tx, actor.businessId, variantId);
    const costAfter = movingAverageCost(variant.onHand - input.goodQty, variant.costMinor, input.goodQty, unitCostMinor);
    await tx.productVariant.update({ where: { id: variantId }, data: { costMinor: costAfter } });
    const updated = await tx.workOrder.updateMany({
      where: { id, status: "IN_PROGRESS", qualityStatus: "PASSED" },
      data: { status: "COMPLETED", producedQty: input.goodQty, rejectedQty: input.rejectedQty, otherCostMinor, completedAt: new Date() },
    });
    if (updated.count !== 1) throw new ConflictError("This work order can no longer be completed.");
    await recordAudit(tx, actor, {
      action: "work_order.completed",
      entityType: "WorkOrder",
      entityId: id,
      before: { status: "IN_PROGRESS", productCostMinor: variant.costMinor },
      after: { status: "COMPLETED", goodQty: input.goodQty, rejectedQty: input.rejectedQty, materialCostMinor: order.materialCostMinor, otherCostMinor, unitCostMinor, productCostMinor: costAfter },
    });
    return { unitCostMinor };
  }, HEAVY_TRANSACTION);
}

const cancelSchema = z.object({
  reason: z.string().trim().min(3, "Enter a reason").max(300),
  materials: z.enum(["", "RETURN", "KEEP"]).default(""),
  returns: z.array(z.object({ materialId: z.string().min(1), quantity })).max(100).default([]),
});

/** After consumption the caller must say whether unused materials go back to stock or stay consumed. */
export async function cancelWorkOrder(actor: StaffActor, id: string, raw: unknown) {
  await allow(actor, "production.manage");
  await inScopeOrThrow(actor, id);
  const input = cancelSchema.parse(raw);
  await db.$transaction(async (tx) => {
    const order = await lockedOrder(tx, actor, id);
    if (!canMoveWorkOrder(order.status, "CANCELLED")) throw new ConflictError("This work order is already finished.");
    const consumed = order.workOrderMaterials.filter((m) => m.consumedQty > 0);
    if (consumed.length && input.materials === "") throw new ValidationError("Choose what happens to the materials already consumed.", { materials: "Choose one" });
    const returned: { sku: string; quantity: number; unitCostMinor: number; costBefore: number | null; costAfter: number }[] = [];
    let materialCostMinor = order.materialCostMinor;
    if (consumed.length && input.materials === "RETURN") {
      const errors: Record<string, string> = {};
      const wanted = new Map(input.returns.map((r) => [r.materialId, r.quantity]));
      for (const [materialId, qty] of wanted) {
        const material = consumed.find((m) => m.id === materialId);
        if (qty > (material?.consumedQty ?? 0)) errors[materialId] = `At most ${material?.consumedQty ?? 0}`;
      }
      if (Object.keys(errors).length) throw new ValidationError("You cannot return more than was consumed.", errors);
      for (const material of consumed) {
        const qty = wanted.get(material.id) ?? 0;
        if (qty === 0) continue;
        const unitCostMinor = material.unitCostMinor ?? 0;
        await applyMovement(tx, { businessId: actor.businessId, warehouseId: order.warehouseId, variantId: material.variantId, type: "ADJUSTMENT_IN", onHandDelta: qty, unitCostMinor, reason: "PRODUCTION_RETURN", note: `${order.number} cancelled: ${input.reason}`, sourceType: "WorkOrder", sourceId: order.id, actor: { type: "STAFF", id: actor.userId } });
        const variant = await lockVariantCost(tx, actor.businessId, material.variantId);
        const costAfter = movingAverageCost(variant.onHand - qty, variant.costMinor, qty, unitCostMinor);
        await tx.productVariant.update({ where: { id: material.variantId }, data: { costMinor: costAfter } });
        await tx.workOrderMaterial.update({ where: { id: material.id }, data: { consumedQty: { decrement: qty } } });
        const value = BigInt(qty) * BigInt(unitCostMinor);
        materialCostMinor = value > materialCostMinor ? BigInt(0) : materialCostMinor - value;
        returned.push({ sku: material.variant.sku, quantity: qty, unitCostMinor, costBefore: variant.costMinor, costAfter });
      }
      if (returned.length === 0) throw new ValidationError("Enter at least one quantity to return, or keep the materials consumed.", { materials: "Nothing to return" });
    }
    const updated = await tx.workOrder.updateMany({ where: { id, status: order.status }, data: { status: "CANCELLED", materialCostMinor } });
    if (updated.count !== 1) throw new ConflictError("This work order changed. Reload the page.");
    await recordAudit(tx, actor, {
      action: "work_order.cancelled",
      entityType: "WorkOrder",
      entityId: id,
      before: { status: order.status, materialCostMinor: order.materialCostMinor, consumed: consumed.map((m) => ({ sku: m.variant.sku, quantity: m.consumedQty })) },
      after: { status: "CANCELLED", materialCostMinor, materials: consumed.length ? input.materials : "NONE", returned },
      reason: input.reason,
    });
  }, HEAVY_TRANSACTION);
}
