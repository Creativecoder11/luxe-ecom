/**
 * Production (bills of materials and work orders, FR-ERP-01) against a real Postgres (TEST_DATABASE_URL only; the
 * suite resets it). Needs every migration, including the Gate 7–10 ones (feature flags, BOMs, work orders) and
 * 20261130090000_teams_policies_vat (business_policies, used for the D-073 ledger policy). NOT run yet: written and
 * type-checked only.
 *
 * Flow as the service implements it: a BOM is created as a DRAFT and activated (one ACTIVE version per product); a
 * work order is DRAFT → RELEASED (materials snapshotted) → IN_PROGRESS → COMPLETED, or CANCELLED before completion.
 * Materials leave stock in `consumeMaterials` (PRODUCTION_CONSUME at the material's current cost), not at completion;
 * completion needs every material consumed and quality PASSED, and adds good units (PRODUCTION_OUTPUT) at
 * (material + other cost) ÷ good units, updating the product's moving average cost. Work orders have no approval
 * requirement (D-065 names other record types). Values are test values only.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { businessToday } from "@/lib/calendar-day";
import { ConflictError, ForbiddenError, ValidationError } from "@/lib/errors";
import { postDocuments, previewPostings } from "@/modules/accounting/posting.service";
import type { StaffActor } from "@/modules/identity/actor";
import { adjustStock } from "@/modules/inventory/inventory.service";
import {
  activateBom,
  cancelWorkOrder,
  completeWorkOrder,
  consumeMaterials,
  createBom,
  createBomVersion,
  createWorkOrder,
  getWorkOrder,
  listActiveBoms,
  listBoms,
  listProducibleVariants,
  listProductionWarehouses,
  listWorkOrders,
  recordQuality,
  releaseWorkOrder,
  retireBom,
  startWorkOrder,
  updateBomDraft,
} from "@/modules/production/production.service";
import { seedCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

let owner: StaffActor;
let businessId: string;
let mainId: string;
let secondId: string;
/** Made product, two materials and an untracked product. */
let out: string;
let matA: string;
let matB: string;
let untracked: string;
/** The ACTIVE BOM work orders are made from (outputQty 2: A × 3, B × 1). */
let bomId: string;
let firstBomId: string;
/** The work order taken through the whole lifecycle. */
let wo: string;
/** An in-progress order with only material A consumed, cancelled with a return later. */
let big: string;

const today = businessToday();

const idOf = async (sku: string) => (await db.productVariant.findFirstOrThrow({ where: { businessId, sku } })).id;
const costOf = async (variantId: string) => (await db.productVariant.findUniqueOrThrow({ where: { id: variantId } })).costMinor;
const onHand = async (variantId: string, warehouseId = mainId) => (await db.stockBalance.findUnique({ where: { warehouseId_variantId: { warehouseId, variantId } } }))?.onHand ?? 0;
const totalOnHand = async (variantId: string) => (await db.stockBalance.aggregate({ where: { variantId }, _sum: { onHand: true } }))._sum.onHand ?? 0;
const order = (id: string) => db.workOrder.findUniqueOrThrow({ where: { id } });
const material = (workOrderId: string, variantId: string) => db.workOrderMaterial.findUniqueOrThrow({ where: { workOrderId_variantId: { workOrderId, variantId } } });
const movements = (workOrderId: string) => db.stockMovement.findMany({ where: { businessId, sourceType: "WorkOrder", sourceId: workOrderId }, orderBy: { createdAt: "asc" } });

/** Consumption lines by variant; `seen` defaults to the units consumed so far, as the form shows them. */
async function consume(id: string, lines: [variantId: string, quantity: number, seen?: number][]) {
  const rows = await db.workOrderMaterial.findMany({ where: { workOrderId: id } });
  return consumeMaterials(owner, id, {
    lines: lines.map(([variantId, quantity, seen]) => {
      const m = rows.find((r) => r.variantId === variantId)!;
      return { materialId: m.id, quantity, seen: seen ?? m.consumedQty };
    }),
  });
}

async function newOrder(plannedQty: number, warehouseId = mainId) {
  return (await createWorkOrder(owner, { bomId, warehouseId, plannedQty })).id;
}

async function inProgress(plannedQty: number) {
  const id = await newOrder(plannedQty);
  await releaseWorkOrder(owner, id);
  await startWorkOrder(owner, id);
  return id;
}

async function limitToAssigned(actor: StaffActor) {
  const staff = await db.staffMember.findFirstOrThrow({ where: { userId: actor.userId } });
  await db.staffScope.upsert({ where: { staffId: staff.id }, create: { staffId: staff.id, assignedOnly: true, warehouseIds: [], locationIds: [] }, update: { assignedOnly: true } });
}

beforeAll(async () => {
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  await seedCatalog(owner);
  mainId = (await db.warehouse.findFirstOrThrow({ where: { businessId, isDefault: true } })).id;
  secondId = (await db.warehouse.create({ data: { businessId, code: "WH-2", name: "Workshop", isDefault: false } })).id;
  out = await idOf("HOM-MUG-4");
  matA = await idOf("CLN-GENTLE-150");
  matB = await idOf("SER-HYDRA-30");
  untracked = await idOf("AUD-EARBUDS-PRO");
  for (const variantId of [matA, matB]) await adjustStock(owner, { variantId, quantity: 100, reason: "OPENING_BALANCE" });
  await adjustStock(owner, { variantId: out, quantity: 10, reason: "OPENING_BALANCE" });
  await db.productVariant.update({ where: { id: matA }, data: { costMinor: 10_000 } });
  await db.productVariant.update({ where: { id: matB }, data: { costMinor: 2_500 } });
  await db.productVariant.update({ where: { id: out }, data: { costMinor: 50_000 } });
  await db.productVariant.update({ where: { id: untracked }, data: { trackInventory: false } });
});

describe("module switch (D-057)", () => {
  it("refuses every production service while the module is off", async () => {
    for (const call of [
      () => listBoms(owner),
      () => listProducibleVariants(owner),
      () => listWorkOrders(owner, {}),
      () => createBom(owner, { variantId: out, name: "Mug set", outputQty: 1, items: [{ variantId: matA, quantity: 1 }] }),
    ]) {
      await expect(call()).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    }
    expect(await db.bom.count()).toBe(0);
    await db.featureFlag.create({ data: { businessId, moduleKey: "production", enabled: true } });
    expect(await listBoms(owner)).toEqual([]);
  });
});

describe("permissions and record scope", () => {
  it("refuses roles without production permissions", async () => {
    for (const role of ["catalog_manager", "inventory_operator", "finance_officer"]) {
      const actor = await createStaffActor(businessId, role);
      await expect(listBoms(actor)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(createBom(actor, { variantId: out, name: "Mug set", outputQty: 1, items: [{ variantId: matA, quantity: 1 }] })).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect(await db.bom.count()).toBe(0);
  });

  it("closes production to assigned-only staff (OUT_OF_SCOPE), even with the permission", async () => {
    const admin = await createStaffActor(businessId, "store_admin");
    expect(await listBoms(admin)).toEqual([]);
    await limitToAssigned(admin);
    await expect(listBoms(admin)).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await expect(listWorkOrders(admin, {})).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await expect(createBom(admin, { variantId: out, name: "Mug set", outputQty: 1, items: [{ variantId: matA, quantity: 1 }] })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    expect(await db.bom.count()).toBe(0);
  });
});

describe("bills of materials", () => {
  it("validates the product and its materials and writes nothing when refused", async () => {
    const base = { variantId: out, name: "Mug set", outputQty: 2 };
    await expect(createBom(owner, { ...base, items: [{ variantId: out, quantity: 1 }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(createBom(owner, { ...base, items: [{ variantId: matA, quantity: 1 }, { variantId: matA, quantity: 2 }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(createBom(owner, { ...base, items: [{ variantId: "no-such-variant", quantity: 1 }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(createBom(owner, { ...base, items: [{ variantId: untracked, quantity: 1 }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(createBom(owner, { ...base, variantId: untracked, items: [{ variantId: matA, quantity: 1 }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(createBom(owner, { ...base, outputQty: 0, items: [{ variantId: matA, quantity: 1 }] })).rejects.toBeInstanceOf(ZodError);
    await expect(createBom(owner, { ...base, items: [{ variantId: matA, quantity: 0 }] })).rejects.toBeInstanceOf(ZodError);
    await expect(createBom(owner, { ...base, items: [{ variantId: matA, quantity: 1.5 }] })).rejects.toBeInstanceOf(ZodError);
    await expect(createBom(owner, { ...base, items: [] })).rejects.toBeInstanceOf(ZodError);
    expect(await db.bom.count()).toBe(0);
    expect(await db.bomItem.count()).toBe(0);
    expect((await listProducibleVariants(owner)).map((v) => v.id)).not.toContain(untracked);
  });

  it("numbers versions per product, edits drafts only and keeps one active version", async () => {
    const first = await createBom(owner, { variantId: out, name: "Mug set", outputQty: 2, items: [{ variantId: matA, quantity: 4 }] });
    firstBomId = first.id;
    expect(await db.bom.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ version: 1, status: "DRAFT", outputQty: 2 });
    await updateBomDraft(owner, first.id, { variantId: out, name: "Mug set of 4", outputQty: 2, items: [{ variantId: matA, quantity: 3 }, { variantId: matB, quantity: 1 }] });
    expect(await db.bomItem.findMany({ where: { bomId: first.id }, select: { variantId: true, quantity: true }, orderBy: { quantity: "desc" } })).toEqual([{ variantId: matA, quantity: 3 }, { variantId: matB, quantity: 1 }]);
    await expect(updateBomDraft(owner, first.id, { variantId: matA, name: "Other product", outputQty: 1, items: [{ variantId: matB, quantity: 1 }] })).rejects.toBeInstanceOf(ValidationError);

    await activateBom(owner, first.id);
    expect((await db.bom.findUniqueOrThrow({ where: { id: first.id } })).status).toBe("ACTIVE");
    await expect(activateBom(owner, first.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(updateBomDraft(owner, first.id, { variantId: out, name: "Changed", outputQty: 2, items: [{ variantId: matA, quantity: 1 }] })).rejects.toBeInstanceOf(ConflictError);

    const second = await createBomVersion(owner, first.id);
    expect(await db.bom.findUniqueOrThrow({ where: { id: second.id } })).toMatchObject({ version: 2, status: "DRAFT", name: "Mug set of 4", outputQty: 2 });
    expect(await db.bomItem.count({ where: { bomId: second.id } })).toBe(2);
    await activateBom(owner, second.id);
    expect((await db.bom.findUniqueOrThrow({ where: { id: first.id } })).status).toBe("RETIRED");
    expect((await db.bom.findUniqueOrThrow({ where: { id: second.id } })).status).toBe("ACTIVE");
    await expect(retireBom(owner, first.id)).rejects.toBeInstanceOf(ConflictError);
    expect((await listActiveBoms(owner)).map((b) => b.id)).toEqual([second.id]);
    expect(await db.auditLog.count({ where: { action: "bom.activated" } })).toBe(2);
    bomId = second.id;
  });

  it("refuses a material that needs the product itself", async () => {
    // The ACTIVE mug BOM consumes A, so A cannot be made from the mug.
    const before = await db.bom.count();
    await expect(createBom(owner, { variantId: matA, name: "Cleanser from mugs", outputQty: 1, items: [{ variantId: out, quantity: 1 }] })).rejects.toBeInstanceOf(ValidationError);
    expect(await db.bom.count()).toBe(before);
  });
});

describe("work orders", () => {
  it("is created only from an active BOM in an active warehouse", async () => {
    const closed = await db.warehouse.create({ data: { businessId, code: "WH-OFF", name: "Closed", isDefault: false, isActive: false } });
    await expect(createWorkOrder(owner, { bomId: firstBomId, warehouseId: mainId, plannedQty: 1 })).rejects.toBeInstanceOf(ValidationError);
    await expect(createWorkOrder(owner, { bomId, warehouseId: closed.id, plannedQty: 1 })).rejects.toBeInstanceOf(ValidationError);
    await expect(createWorkOrder(owner, { bomId, warehouseId: mainId, plannedQty: 0 })).rejects.toBeInstanceOf(ZodError);
    expect(await db.workOrder.count()).toBe(0);
  });

  it("moves only DRAFT → RELEASED → IN_PROGRESS and snapshots the materials at release", async () => {
    wo = await newOrder(5);
    const draft = await order(wo);
    expect(draft).toMatchObject({ status: "DRAFT", qualityStatus: "PENDING", plannedQty: 5, materialCostMinor: 0n, otherCostMinor: 0n });
    expect(draft.number.startsWith("WO")).toBe(true);
    await expect(startWorkOrder(owner, wo)).rejects.toBeInstanceOf(ConflictError);
    await expect(consumeMaterials(owner, wo, { lines: [{ materialId: "none", quantity: 1, seen: 0 }] })).rejects.toBeInstanceOf(ConflictError);
    await expect(recordQuality(owner, wo, { quality: "PASSED" })).rejects.toBeInstanceOf(ConflictError);
    await expect(completeWorkOrder(owner, wo, { goodQty: 1, rejectedQty: 0 })).rejects.toBeInstanceOf(ConflictError);
    expect(await db.workOrderMaterial.count({ where: { workOrderId: wo } })).toBe(0);

    await releaseWorkOrder(owner, wo);
    expect((await order(wo)).status).toBe("RELEASED");
    // 5 planned from a batch of 2: A 3 × 5 ÷ 2 = 7.5 → 8, B 1 × 5 ÷ 2 = 2.5 → 3.
    expect((await material(wo, matA)).plannedQty).toBe(8);
    expect((await material(wo, matB)).plannedQty).toBe(3);
    await expect(releaseWorkOrder(owner, wo)).rejects.toBeInstanceOf(ConflictError);
    await expect(consume(wo, [[matA, 1]])).rejects.toBeInstanceOf(ConflictError);
    await expect(recordQuality(owner, wo, { quality: "PASSED" })).rejects.toBeInstanceOf(ConflictError);
    await expect(completeWorkOrder(owner, wo, { goodQty: 1, rejectedQty: 0 })).rejects.toBeInstanceOf(ConflictError);

    await startWorkOrder(owner, wo);
    const started = await order(wo);
    expect(started.status).toBe("IN_PROGRESS");
    expect(started.startedAt).not.toBeNull();
    await expect(startWorkOrder(owner, wo)).rejects.toBeInstanceOf(ConflictError);
    await expect(releaseWorkOrder(owner, wo)).rejects.toBeInstanceOf(ConflictError);
    expect(await movements(wo)).toEqual([]);
  });

  it("consumes at the material's current cost, refuses more than planned and a repeated form", async () => {
    const stockA = await onHand(matA);
    await expect(consume(wo, [[matA, 9]])).rejects.toBeInstanceOf(ValidationError);
    await expect(consume(wo, [[matA, 1, 2]])).rejects.toBeInstanceOf(ConflictError);
    await expect(consume(wo, [[matA, 0]])).rejects.toBeInstanceOf(ValidationError);
    expect(await onHand(matA)).toBe(stockA);

    await consume(wo, [[matA, 5, 0]]);
    // The same form sent again still says 0 consumed: refused instead of consuming twice.
    await expect(consume(wo, [[matA, 5, 0]])).rejects.toBeInstanceOf(ConflictError);
    await db.productVariant.update({ where: { id: matA }, data: { costMinor: 13_000 } });
    await consume(wo, [[matA, 3, 5]]);

    // Average of everything consumed: (5 × 100.00 + 3 × 130.00) ÷ 8 = 111.25.
    expect(await material(wo, matA)).toMatchObject({ consumedQty: 8, unitCostMinor: 11_125 });
    expect(await onHand(matA)).toBe(stockA - 8);
    expect((await order(wo)).materialCostMinor).toBe(89_000n);
    const rows = (await movements(wo)).map((m) => ({ type: m.type, variantId: m.variantId, onHandDelta: m.onHandDelta, unitCostMinor: m.unitCostMinor, warehouseId: m.warehouseId }));
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(expect.arrayContaining([
      { type: "PRODUCTION_CONSUME", variantId: matA, onHandDelta: -5, unitCostMinor: 10_000, warehouseId: mainId },
      { type: "PRODUCTION_CONSUME", variantId: matA, onHandDelta: -3, unitCostMinor: 13_000, warehouseId: mainId },
    ]));
  });

  it("applies one of two identical consumption submits sent at the same time", async () => {
    const stockB = await onHand(matB);
    const materialId = (await material(wo, matB)).id;
    const send = () => consumeMaterials(owner, wo, { lines: [{ materialId, quantity: 3, seen: 0 }] });
    const results = await Promise.allSettled([send(), send()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(ConflictError);
    expect(await material(wo, matB)).toMatchObject({ consumedQty: 3, unitCostMinor: 2_500 });
    expect(await onHand(matB)).toBe(stockB - 3);
    expect((await movements(wo)).filter((m) => m.variantId === matB)).toHaveLength(1);
    expect((await order(wo)).materialCostMinor).toBe(96_500n);
  });

  it("refuses a material without cost or stock and writes nothing", async () => {
    // 300 planned: A 450, B 150; B has fewer than 150 on hand.
    big = await inProgress(300);
    const [stockA, stockB] = [await onHand(matA), await onHand(matB)];
    expect(stockB).toBeLessThan(150);

    await db.productVariant.update({ where: { id: matB }, data: { costMinor: null } });
    await expect(consume(big, [[matB, 1]])).rejects.toBeInstanceOf(ValidationError);
    await db.productVariant.update({ where: { id: matB }, data: { costMinor: 2_500 } });

    // A is in stock, B is not: the whole submit is taken back, also A's movement.
    await expect(consume(big, [[matA, 50], [matB, 150]])).rejects.toBeInstanceOf(ValidationError);
    expect([await onHand(matA), await onHand(matB)]).toEqual([stockA, stockB]);
    expect(await movements(big)).toEqual([]);
    expect((await db.workOrderMaterial.findMany({ where: { workOrderId: big } })).map((m) => m.consumedQty)).toEqual([0, 0]);
    expect((await order(big)).materialCostMinor).toBe(0n);

    await consume(big, [[matA, 50]]);
    expect(await onHand(matA)).toBe(stockA - 50);
    // Completion needs every material consumed, so the cost is complete.
    await recordQuality(owner, big, { quality: "PASSED" });
    await expect(completeWorkOrder(owner, big, { goodQty: 1, rejectedQty: 0 })).rejects.toBeInstanceOf(ConflictError);
    expect((await order(big)).status).toBe("IN_PROGRESS");
  });

  it("needs a passed quality check before completion, with a reason for a failure", async () => {
    await expect(completeWorkOrder(owner, wo, { goodQty: 4, rejectedQty: 1 })).rejects.toBeInstanceOf(ConflictError);
    await expect(recordQuality(owner, wo, { quality: "FAILED", note: "" })).rejects.toBeInstanceOf(ValidationError);
    await expect(recordQuality(owner, wo, { quality: "UNKNOWN" })).rejects.toBeInstanceOf(ZodError);
    await recordQuality(owner, wo, { quality: "FAILED", note: "Glaze cracked" });
    expect((await order(wo)).qualityStatus).toBe("FAILED");
    await expect(completeWorkOrder(owner, wo, { goodQty: 4, rejectedQty: 1 })).rejects.toBeInstanceOf(ConflictError);
    await recordQuality(owner, wo, { quality: "PASSED" });
    expect((await order(wo)).qualityStatus).toBe("PASSED");
    expect(await db.auditLog.count({ where: { action: "work_order.quality_recorded", entityId: wo } })).toBe(2);
  });

  it("validates the completion input and writes nothing when refused", async () => {
    await expect(completeWorkOrder(owner, wo, { goodQty: 5, rejectedQty: 1 })).rejects.toBeInstanceOf(ValidationError);
    await expect(completeWorkOrder(owner, wo, { goodQty: 4, rejectedQty: 1, otherCost: "abc" })).rejects.toBeInstanceOf(ValidationError);
    await expect(completeWorkOrder(owner, wo, { goodQty: 0, rejectedQty: 0 })).rejects.toBeInstanceOf(ZodError);
    await expect(completeWorkOrder(owner, wo, { goodQty: 1, rejectedQty: -1 })).rejects.toBeInstanceOf(ZodError);
    expect((await order(wo)).status).toBe("IN_PROGRESS");
    expect((await movements(wo)).filter((m) => m.type === "PRODUCTION_OUTPUT")).toEqual([]);
  });

  it("completes once when sent twice at the same time, stocks good units at full cost and averages the product cost", async () => {
    const outBefore = await totalOnHand(out);
    const outCost = (await costOf(out))!;
    const [stockA, stockB] = [await onHand(matA), await onHand(matB)];
    const input = { goodQty: 4, rejectedQty: 1, otherCost: "135" };
    const results = await Promise.allSettled([completeWorkOrder(owner, wo, input), completeWorkOrder(owner, wo, input)]);
    const done = results.filter((r) => r.status === "fulfilled");
    expect(done).toHaveLength(1);
    // (965.00 material + 135.00 other) ÷ 4 good units = 275.00; the rejected unit is never stocked.
    expect((done[0] as PromiseFulfilledResult<{ unitCostMinor: number }>).value).toEqual({ unitCostMinor: 27_500 });
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);

    const completed = await order(wo);
    expect(completed).toMatchObject({ status: "COMPLETED", producedQty: 4, rejectedQty: 1, materialCostMinor: 96_500n, otherCostMinor: 13_500n });
    expect(completed.completedAt).not.toBeNull();
    const output = (await movements(wo)).filter((m) => m.type === "PRODUCTION_OUTPUT");
    expect(output).toHaveLength(1);
    expect(output[0]).toMatchObject({ variantId: out, warehouseId: mainId, onHandDelta: 4, unitCostMinor: 27_500 });
    expect(await totalOnHand(out)).toBe(outBefore + 4);
    expect(await costOf(out)).toBe(Math.round((outBefore * outCost + 4 * 27_500) / (outBefore + 4)));
    // Completion itself takes no materials.
    expect([await onHand(matA), await onHand(matB)]).toEqual([stockA, stockB]);
    expect((await getWorkOrder(owner, wo)).unitCostMinor).toBe(27_500);
    expect(await db.auditLog.count({ where: { action: "work_order.completed", entityId: wo } })).toBe(1);

    await expect(cancelWorkOrder(owner, wo, { reason: "Too late" })).rejects.toBeInstanceOf(ConflictError);
    await expect(consume(wo, [[matA, 1]])).rejects.toBeInstanceOf(ConflictError);
    await expect(recordQuality(owner, wo, { quality: "PASSED" })).rejects.toBeInstanceOf(ConflictError);
    await expect(completeWorkOrder(owner, wo, input)).rejects.toBeInstanceOf(ConflictError);
  });

  it("posts the other cost as production overhead only while its ledger policy is on (D-073)", async () => {
    await db.featureFlag.create({ data: { businessId, moduleKey: "accounts", enabled: true } });
    const [expense, wip] = await Promise.all([
      db.accountingAccount.create({ data: { businessId, code: "5100", name: "Production overhead", type: "EXPENSE" } }),
      db.accountingAccount.create({ data: { businessId, code: "2150", name: "Overhead payable", type: "LIABILITY" } }),
    ]);
    const range = { from: today, to: today, type: "ProductionOverhead" };
    const keys = async () => (await previewPostings(owner, range)).rows.map((r) => r.key);
    expect(await keys()).not.toContain(`ProductionOverhead:${wo}`);
    const now = new Date();
    await db.businessPolicy.create({
      data: { businessId, key: "ledger.production_overhead", config: { effectiveFrom: "2020-01-01", debitAccountId: expense.id, creditAccountId: wip.id }, enabled: true, version: 1, effectiveFrom: new Date("2020-01-01T00:00:00Z"), validatedAt: now, validatedById: owner.userId, activatedAt: now, activatedById: owner.userId, updatedById: owner.userId },
    });
    expect(await keys()).toEqual([`ProductionOverhead:${wo}`]);
    expect((await postDocuments(owner, { keys: [`ProductionOverhead:${wo}`] })).skipped).toEqual([]);
    const entry = await db.journalEntry.findFirstOrThrow({ where: { businessId, sourceType: "ProductionOverhead", sourceId: wo }, include: { journalLines: true } });
    expect(entry.journalLines.map((l) => [l.accountId, l.debitMinor, l.creditMinor])).toEqual(expect.arrayContaining([[expense.id, 13_500n, 0n], [wip.id, 0n, 13_500n]]));
  });
});

describe("cancellation", () => {
  it("cancels draft and released orders without touching stock", async () => {
    const draft = await newOrder(1);
    await expect(cancelWorkOrder(owner, draft, { reason: "ab" })).rejects.toBeInstanceOf(ZodError);
    await cancelWorkOrder(owner, draft, { reason: "No longer needed" });
    expect((await order(draft)).status).toBe("CANCELLED");
    const released = await newOrder(1);
    await releaseWorkOrder(owner, released);
    await cancelWorkOrder(owner, released, { reason: "Plan changed" });
    expect((await order(released)).status).toBe("CANCELLED");
    expect([...(await movements(draft)), ...(await movements(released))]).toEqual([]);
    await expect(cancelWorkOrder(owner, released, { reason: "Again" })).rejects.toBeInstanceOf(ConflictError);
    await expect(startWorkOrder(owner, released)).rejects.toBeInstanceOf(ConflictError);
  });

  it("returns part of the consumed materials at their consumption cost and averages the material cost", async () => {
    const consumedA = await material(big, matA);
    expect(consumedA.consumedQty).toBe(50);
    const unitCost = consumedA.unitCostMinor!;
    await expect(cancelWorkOrder(owner, big, { reason: "Machine broke" })).rejects.toBeInstanceOf(ValidationError);
    await expect(cancelWorkOrder(owner, big, { reason: "Machine broke", materials: "RETURN", returns: [{ materialId: consumedA.id, quantity: 51 }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(cancelWorkOrder(owner, big, { reason: "Machine broke", materials: "RETURN", returns: [] })).rejects.toBeInstanceOf(ValidationError);
    expect((await order(big)).status).toBe("IN_PROGRESS");

    await db.productVariant.update({ where: { id: matA }, data: { costMinor: 16_000 } });
    const [totalA, stockA] = [await totalOnHand(matA), await onHand(matA)];
    await cancelWorkOrder(owner, big, { reason: "Machine broke", materials: "RETURN", returns: [{ materialId: consumedA.id, quantity: 20 }] });

    expect(await order(big)).toMatchObject({ status: "CANCELLED", materialCostMinor: BigInt(30 * unitCost) });
    expect((await material(big, matA)).consumedQty).toBe(30);
    expect(await onHand(matA)).toBe(stockA + 20);
    expect(await costOf(matA)).toBe(Math.round((totalA * 16_000 + 20 * unitCost) / (totalA + 20)));
    const back = (await movements(big)).filter((m) => m.type === "ADJUSTMENT_IN");
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ variantId: matA, onHandDelta: 20, unitCostMinor: unitCost, reason: "PRODUCTION_RETURN" });
  });

  it("keeps consumed materials consumed when told to", async () => {
    // 2 planned: A 3, B 1.
    const small = await inProgress(2);
    await consume(small, [[matA, 3]]);
    const cost = (await order(small)).materialCostMinor;
    const stockA = await onHand(matA);
    await cancelWorkOrder(owner, small, { reason: "Customer withdrew", materials: "KEEP" });
    expect(await order(small)).toMatchObject({ status: "CANCELLED", materialCostMinor: cost });
    expect(await onHand(matA)).toBe(stockA);
    expect((await movements(small)).map((m) => m.type)).toEqual(["PRODUCTION_CONSUME"]);
  });
});

describe("BOM changes and released orders", () => {
  it("refuses to release an order whose BOM was replaced, and a released order keeps its snapshot", async () => {
    const waiting = await newOrder(5);
    const released = await newOrder(5);
    await releaseWorkOrder(owner, released);
    const next = await createBomVersion(owner, bomId);
    await updateBomDraft(owner, next.id, { variantId: out, name: "Mug set, lighter", outputQty: 1, items: [{ variantId: matA, quantity: 1 }, { variantId: matB, quantity: 1 }] });
    await activateBom(owner, next.id);
    expect((await db.bom.findUniqueOrThrow({ where: { id: bomId } })).status).toBe("RETIRED");

    await expect(releaseWorkOrder(owner, waiting)).rejects.toBeInstanceOf(ConflictError);
    expect((await order(waiting)).status).toBe("DRAFT");
    expect([(await material(released, matA)).plannedQty, (await material(released, matB)).plannedQty]).toEqual([8, 3]);
    await startWorkOrder(owner, released);
    expect((await order(released)).status).toBe("IN_PROGRESS");
    bomId = next.id;
  });
});

describe("warehouse limits", () => {
  it("lets warehouse-limited staff see and plan only their warehouses", async () => {
    const limited = await createStaffActor(businessId, "store_admin", `limited-${randomUUID()}@example.test`);
    const staff = await db.staffMember.findFirstOrThrow({ where: { userId: limited.userId } });
    await db.staffScope.create({ data: { staffId: staff.id, warehouseIds: [secondId], locationIds: [] } });
    await expect(getWorkOrder(limited, wo)).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await expect(createWorkOrder(limited, { bomId, warehouseId: mainId, plannedQty: 1 })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    expect((await listProductionWarehouses(limited)).map((w) => w.id)).toEqual([secondId]);
    expect((await listWorkOrders(limited, {})).total).toBe(0);
    const theirs = await createWorkOrder(limited, { bomId, warehouseId: secondId, plannedQty: 1 });
    expect((await listWorkOrders(limited, {})).rows.map((r) => r.id)).toEqual([theirs.id]);
    expect((await getWorkOrder(limited, theirs.id)).id).toBe(theirs.id);
  });

  it("keeps unlimited staff in the main warehouse until Transfers is on (D-084)", async () => {
    expect((await listProductionWarehouses(owner)).map((w) => w.id)).toEqual([mainId]);
    await expect(createWorkOrder(owner, { bomId, warehouseId: secondId, plannedQty: 1 })).rejects.toBeInstanceOf(ValidationError);
    await db.featureFlag.create({ data: { businessId, moduleKey: "transfers", enabled: true } });
    try {
      expect((await listProductionWarehouses(owner)).map((w) => w.id)).toEqual(expect.arrayContaining([mainId, secondId]));
      const elsewhere = await createWorkOrder(owner, { bomId, warehouseId: secondId, plannedQty: 1 });
      expect((await db.workOrder.findUniqueOrThrow({ where: { id: elsewhere.id } })).warehouseId).toBe(secondId);
    } finally {
      await db.featureFlag.deleteMany({ where: { businessId, moduleKey: "transfers" } });
    }
  });
});
