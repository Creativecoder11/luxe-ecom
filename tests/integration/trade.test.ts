/**
 * Import/export (trade) module against a real Postgres (TEST_DATABASE_URL only; the suite resets it): module
 * flag, shipments and their statuses, trade documents, LC references and the expiry warning, landed cost items
 * and applying them once to received purchase-order units (D-058 bigint, D-065 approval, D-073), permissions
 * and record scope (D-077). Needs every migration. NOT run yet: written and type-checked only.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { addDays, businessToday } from "@/lib/calendar-day";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import type { StaffActor } from "@/modules/identity/actor";
import { createPurchaseOrder, placePurchaseOrder, receivePurchaseOrder, saveSupplier } from "@/modules/purchasing/purchasing.service";
import {
  addLandedCost,
  addTradeDocument,
  applyLandedCost,
  createShipment,
  getShipment,
  listExpiringLcs,
  listLcs,
  listShipments,
  moveLc,
  moveShipment,
  moveTradeDocument,
  removeLandedCost,
  saveLc,
  updateShipment,
} from "@/modules/trade/trade.service";
import { seedCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

let owner: StaffActor;
let admin: StaffActor;
let finance: StaffActor;
let businessId: string;

const key = () => randomUUID().replace(/-/g, "").slice(0, 10);

// Both variants are untracked (NONE) and start with no stock, so receipts set their cost to the PO price.
const mug = () => db.productVariant.findFirstOrThrow({ where: { businessId, sku: "HOM-MUG-4" } });
const tee = () => db.productVariant.findFirstOrThrow({ where: { businessId, sku: { startsWith: "TEE-CREW-" } }, orderBy: { sku: "asc" } });
const onHand = async (variantId: string) => (await db.stockBalance.aggregate({ where: { variantId }, _sum: { onHand: true } }))._sum.onHand ?? 0;

const shipmentInput = (over: Record<string, unknown> = {}) => ({ direction: "IMPORT", supplierId: "", purchaseOrderId: "", counterparty: "Overseas supplier", expectedOn: "", currency: "USD", goodsValue: "", fxRate: "", note: "", ...over });
const newShipment = async (over: Record<string, unknown> = {}) => (await createShipment(owner, shipmentInput(over))).id;
const stored = (id: string) => db.importExportShipment.findUniqueOrThrow({ where: { id } });
const items = (shipmentId: string) => db.landedCostItem.findMany({ where: { shipmentId }, orderBy: { createdAt: "asc" } });
const cost = (currency: string, amount: string, kind = "Freight") => ({ kind, currency, amount, note: "" });
const shownTotal = async (id: string) => String((await getShipment(owner, id)).landed.totalMinor);

async function placedPo(lines: { variantId: string; quantity: number; unitCost: string }[]) {
  const supplier = await saveSupplier(owner, null, { name: `Supplier ${key()}`, isActive: true });
  const po = await createPurchaseOrder(owner, { supplierId: supplier.id, items: lines });
  await placePurchaseOrder(owner, po.id);
  return po;
}

const lcInput = (over: Record<string, unknown> = {}) => ({ lcNumber: `LC-${key()}`, bankName: "Test Bank", currency: "USD", amount: "5000", issuedOn: "", expiresOn: "", shipmentId: "", note: "", ...over });
const lcByNumber = (lcNumber: string) => db.lcDocumentReference.findFirstOrThrow({ where: { businessId, lcNumber } });

async function scoped(scope: { assignedOnly?: boolean; warehouseIds?: string[]; locationIds?: string[] }) {
  const actor = await createStaffActor(businessId, "store_admin");
  const staff = await db.staffMember.findFirstOrThrow({ where: { userId: actor.userId } });
  await db.staffScope.create({ data: { staffId: staff.id, assignedOnly: scope.assignedOnly ?? false, warehouseIds: scope.warehouseIds ?? [], locationIds: scope.locationIds ?? [] } });
  return actor;
}

beforeAll(async () => {
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  admin = await createStaffActor(businessId, "store_admin");
  finance = await createStaffActor(businessId, "finance_officer");
  await seedCatalog(owner);
});

afterEach(() => {
  delete process.env.APPROVAL_REQUIRED_FOR;
});

describe("module switch", () => {
  it("refuses every trade call while import-export is off, and checks the permission first", async () => {
    await expect(createShipment(owner, shipmentInput())).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(listShipments(owner, {})).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(listLcs(owner)).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(saveLc(owner, null, lcInput())).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(createShipment(finance, shipmentInput())).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.importExportShipment.count()).toBe(0);
  });
});

describe("with import-export on", () => {
  beforeAll(async () => {
    await db.featureFlag.create({ data: { businessId, moduleKey: "import-export", enabled: true } });
  });

  describe("permissions and scope (D-077)", () => {
    it("refuses a role without trade permissions and a view-only actor from managing", async () => {
      await expect(createShipment(finance, shipmentInput())).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listShipments(finance, {})).rejects.toBeInstanceOf(ForbiddenError);
      const viewer = { ...admin, permissions: new Set(["trade.view"]) } as StaffActor;
      // Nothing exists yet (the module-off test counted 0), so the view-only actor sees exactly none.
      expect((await listShipments(viewer, {})).total).toBe(0);
      await expect(createShipment(viewer, shipmentInput())).rejects.toBeInstanceOf(ForbiddenError);
    });

    it("lets an unlimited store admin work", async () => {
      const { id } = await createShipment(admin, shipmentInput());
      expect((await getShipment(admin, id)).status).toBe("DRAFT");
    });

    it("refuses assigned-only, warehouse-limited and location-limited staff with OUT_OF_SCOPE", async () => {
      const main = await db.warehouse.findFirstOrThrow({ where: { businessId, isDefault: true } });
      const limited = [await scoped({ assignedOnly: true }), await scoped({ warehouseIds: [main.id] }), await scoped({ locationIds: [randomUUID()] })];
      const id = await newShipment();
      for (const actor of limited) {
        await expect(createShipment(actor, shipmentInput())).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
        await expect(listShipments(actor, {})).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
        await expect(getShipment(actor, id)).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
        await expect(listLcs(actor)).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
      }
    });
  });

  describe("shipments", () => {
    it("creates an import with a number, its goods value in minor units and the rate", async () => {
      const id = await newShipment({ goodsValue: "2500.75", fxRate: "121.50" });
      const row = await stored(id);
      expect(row).toMatchObject({ direction: "IMPORT", status: "DRAFT", currency: "USD", goodsValueMinor: BigInt(250075), landedAppliedAt: null });
      expect(row.number).toMatch(/^IMP/);
      expect(Number(row.fxRate!.toString())).toBe(121.5);
      expect((await getShipment(owner, id)).goodsValueBdtMinor).toBe(30384113); // 2500.75 × 121.50 = 303841.125 BDT, rounded
      expect(await db.auditLog.count({ where: { action: "trade.shipment_created", entityId: id } })).toBe(1);
      const exportId = (await createShipment(owner, shipmentInput({ direction: "EXPORT", currency: "BDT" }))).id;
      expect((await stored(exportId)).number).toMatch(/^EXP/);
    });

    it("validates currency, rate and amounts", async () => {
      await expect(createShipment(owner, shipmentInput({ currency: "XYZ" }))).rejects.toBeInstanceOf(ZodError);
      await expect(createShipment(owner, shipmentInput({ currency: "BDT", fxRate: "1" }))).rejects.toBeInstanceOf(ValidationError);
      for (const fxRate of ["abc", "0", "0.000000", "-5", "1.1234567", "121.5.0"]) {
        await expect(createShipment(owner, shipmentInput({ fxRate }))).rejects.toBeInstanceOf(ValidationError);
      }
      await expect(createShipment(owner, shipmentInput({ goodsValue: "10.123" }))).rejects.toBeInstanceOf(ValidationError);
      await expect(createShipment(owner, shipmentInput({ currency: "JPY", goodsValue: "100.5" }))).rejects.toBeInstanceOf(ValidationError);
      await expect(createShipment(owner, shipmentInput({ goodsValue: "-1" }))).rejects.toBeInstanceOf(ValidationError);
      const jpy = await newShipment({ currency: "JPY", goodsValue: "1000", fxRate: "0.85" });
      expect((await stored(jpy)).goodsValueMinor).toBe(BigInt(1000));
    });

    it("keeps suppliers and purchase orders for imports, and the order's supplier", async () => {
      const po = await placedPo([{ variantId: (await mug()).id, quantity: 1, unitCost: "10" }]);
      const other = await saveSupplier(owner, null, { name: `Other ${key()}`, isActive: true });
      await expect(createShipment(owner, shipmentInput({ direction: "EXPORT", currency: "BDT", purchaseOrderId: po.id }))).rejects.toBeInstanceOf(ValidationError);
      await expect(createShipment(owner, shipmentInput({ direction: "EXPORT", currency: "BDT", supplierId: other.id }))).rejects.toBeInstanceOf(ValidationError);
      await expect(createShipment(owner, shipmentInput({ purchaseOrderId: po.id, supplierId: other.id }))).rejects.toBeInstanceOf(ValidationError);
      await expect(createShipment(owner, shipmentInput({ purchaseOrderId: "missing" }))).rejects.toBeInstanceOf(ValidationError);
      await expect(createShipment(owner, shipmentInput({ supplierId: "missing" }))).rejects.toBeInstanceOf(ValidationError);
      const id = await newShipment({ purchaseOrderId: po.id });
      expect((await stored(id)).supplierId).toBe(po.supplierId);
    });

    it("moves DRAFT → IN_PROGRESS → COMPLETED only, and needs the rate before completing a foreign shipment", async () => {
      const id = await newShipment();
      await expect(moveShipment(owner, id, { to: "COMPLETED" })).rejects.toBeInstanceOf(ConflictError);
      await expect(moveShipment(owner, id, { to: "DRAFT" })).rejects.toBeInstanceOf(ZodError);
      await moveShipment(owner, id, { to: "IN_PROGRESS" });
      await expect(moveShipment(owner, id, { to: "IN_PROGRESS" })).rejects.toBeInstanceOf(ConflictError);
      await expect(moveShipment(owner, id, { to: "COMPLETED" })).rejects.toBeInstanceOf(ValidationError);
      expect((await stored(id)).status).toBe("IN_PROGRESS");
      await updateShipment(owner, id, shipmentInput({ fxRate: "120" }));
      await moveShipment(owner, id, { to: "COMPLETED" });
      expect((await stored(id)).status).toBe("COMPLETED");
      await expect(moveShipment(owner, id, { to: "CANCELLED", reason: "Too late" })).rejects.toBeInstanceOf(ConflictError);
      await expect(updateShipment(owner, id, shipmentInput({ fxRate: "125" }))).rejects.toBeInstanceOf(ConflictError);
      expect(await db.auditLog.count({ where: { action: "trade.shipment_status_changed", entityId: id } })).toBe(2);
    });

    it("completes a BDT shipment without a rate", async () => {
      const id = await newShipment({ currency: "BDT" });
      await moveShipment(owner, id, { to: "IN_PROGRESS" });
      await moveShipment(owner, id, { to: "COMPLETED" });
      expect((await stored(id)).status).toBe("COMPLETED");
    });

    it("cancels only with a reason, and a cancelled shipment stays cancelled", async () => {
      const id = await newShipment();
      await expect(moveShipment(owner, id, { to: "CANCELLED", reason: "" })).rejects.toBeInstanceOf(ValidationError);
      await moveShipment(owner, id, { to: "CANCELLED", reason: "Supplier backed out" });
      expect((await stored(id)).status).toBe("CANCELLED");
      await expect(moveShipment(owner, id, { to: "IN_PROGRESS" })).rejects.toBeInstanceOf(ConflictError);
      await expect(updateShipment(owner, id, shipmentInput())).rejects.toBeInstanceOf(ConflictError);
      await expect(addLandedCost(owner, id, cost("BDT", "100"))).rejects.toBeInstanceOf(ConflictError);
      await expect(addTradeDocument(owner, id, { kind: "Packing list" })).rejects.toBeInstanceOf(ConflictError);
    });

    it("refuses to change the direction of a shipment", async () => {
      const id = await newShipment();
      await expect(updateShipment(owner, id, shipmentInput({ direction: "EXPORT" }))).rejects.toBeInstanceOf(ValidationError);
      await expect(moveShipment(owner, "missing", { to: "IN_PROGRESS" })).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe("trade documents", () => {
    it("follows PENDING → RECEIVED → REJECTED → RECEIVED → VERIFIED, keeping the reference", async () => {
      const id = await newShipment();
      await expect(addTradeDocument(owner, id, { kind: "Passport" })).rejects.toBeInstanceOf(ZodError);
      await addTradeDocument(owner, id, { kind: "Bill of lading", reference: "BL-1", documentDate: "", note: "" });
      const doc = await db.tradeDocument.findFirstOrThrow({ where: { shipmentId: id } });
      expect(doc).toMatchObject({ status: "PENDING", reference: "BL-1" });
      const status = async () => (await db.tradeDocument.findUniqueOrThrow({ where: { id: doc.id } })).status;
      await expect(moveTradeDocument(owner, doc.id, { to: "VERIFIED" })).rejects.toBeInstanceOf(ConflictError);
      await moveTradeDocument(owner, doc.id, { to: "RECEIVED" });
      await moveTradeDocument(owner, doc.id, { to: "REJECTED" });
      await expect(moveTradeDocument(owner, doc.id, { to: "VERIFIED" })).rejects.toBeInstanceOf(ConflictError);
      await moveTradeDocument(owner, doc.id, { to: "RECEIVED", reference: "BL-1A" });
      await moveTradeDocument(owner, doc.id, { to: "VERIFIED" });
      expect(await status()).toBe("VERIFIED");
      expect((await db.tradeDocument.findUniqueOrThrow({ where: { id: doc.id } })).reference).toBe("BL-1A");
      await expect(moveTradeDocument(owner, doc.id, { to: "RECEIVED" })).rejects.toBeInstanceOf(ConflictError);
      expect(await db.auditLog.count({ where: { action: "trade.document_status_changed", entityId: id } })).toBe(4);
    });
  });

  describe("LC references", () => {
    it("validates the LC and refuses a duplicate number", async () => {
      await expect(saveLc(owner, null, lcInput({ issuedOn: "2026-06-10", expiresOn: "2026-06-01" }))).rejects.toBeInstanceOf(ValidationError);
      await expect(saveLc(owner, null, lcInput({ amount: "0" }))).rejects.toBeInstanceOf(ValidationError);
      await expect(saveLc(owner, null, lcInput({ amount: "" }))).rejects.toBeInstanceOf(ValidationError);
      await expect(saveLc(owner, null, lcInput({ currency: "CHF" }))).rejects.toBeInstanceOf(ZodError);
      const input = lcInput();
      await saveLc(owner, null, input);
      expect(await lcByNumber(input.lcNumber)).toMatchObject({ status: "REQUESTED", amountMinor: BigInt(500000) });
      await expect(saveLc(owner, null, lcInput({ lcNumber: input.lcNumber }))).rejects.toBeInstanceOf(ValidationError);
      expect(await db.lcDocumentReference.count({ where: { lcNumber: input.lcNumber } })).toBe(1);
    });

    it("links only to shipments that are not cancelled", async () => {
      const cancelled = await newShipment();
      await moveShipment(owner, cancelled, { to: "CANCELLED", reason: "Not needed" });
      await expect(saveLc(owner, null, lcInput({ shipmentId: cancelled }))).rejects.toBeInstanceOf(ValidationError);
      const open = await newShipment();
      const input = lcInput({ shipmentId: open });
      await saveLc(owner, null, input);
      expect((await lcByNumber(input.lcNumber)).shipmentId).toBe(open);
      expect((await getShipment(owner, open)).lcs).toHaveLength(1);
    });

    it("opens only with an issue date, then closes, and closed LCs are fixed", async () => {
      const input = lcInput();
      await saveLc(owner, null, input);
      const lc = await lcByNumber(input.lcNumber);
      await expect(moveLc(owner, lc.id, { to: "CLOSED" })).rejects.toBeInstanceOf(ConflictError);
      await expect(moveLc(owner, lc.id, { to: "OPENED" })).rejects.toBeInstanceOf(ValidationError);
      await saveLc(owner, lc.id, { ...input, issuedOn: "2026-11-01" });
      await moveLc(owner, lc.id, { to: "OPENED" });
      await expect(saveLc(owner, lc.id, { ...input, issuedOn: "" })).rejects.toBeInstanceOf(ValidationError);
      await moveLc(owner, lc.id, { to: "CLOSED" });
      expect((await lcByNumber(input.lcNumber)).status).toBe("CLOSED");
      await expect(moveLc(owner, lc.id, { to: "CANCELLED" })).rejects.toBeInstanceOf(ConflictError);
      await expect(saveLc(owner, lc.id, { ...input, issuedOn: "2026-11-01", note: "Edit" })).rejects.toBeInstanceOf(ConflictError);
      expect(await db.auditLog.count({ where: { action: "trade.lc_status_changed", entityId: lc.id } })).toBe(2);
    });

    it("warns about requested or opened LCs that expired or expire within 30 days", async () => {
      const today = businessToday();
      const soon = lcInput({ expiresOn: addDays(today, 10) });
      const expired = lcInput({ issuedOn: addDays(today, -90), expiresOn: addDays(today, -1) });
      const later = lcInput({ expiresOn: addDays(today, 60) });
      const cancelledSoon = lcInput({ expiresOn: addDays(today, 5) });
      for (const input of [soon, expired, later, cancelledSoon]) await saveLc(owner, null, input);
      await moveLc(owner, (await lcByNumber(cancelledSoon.lcNumber)).id, { to: "CANCELLED" });
      const listed = (await listExpiringLcs(owner)).map((l) => l.lcNumber);
      // Upcoming expiries come before expired ones, so old expiries cannot crowd them out.
      expect(listed.indexOf(soon.lcNumber)).toBeGreaterThanOrEqual(0);
      expect(listed.indexOf(soon.lcNumber)).toBeLessThan(listed.indexOf(expired.lcNumber));
      const warned = new Map((await listExpiringLcs(owner)).map((l) => [l.lcNumber, l.expiry]));
      expect(warned.get(soon.lcNumber)).toBe("soon");
      expect(warned.get(expired.lcNumber)).toBe("expired");
      expect(warned.has(later.lcNumber)).toBe(false);
      expect(warned.has(cancelledSoon.lcNumber)).toBe(false);
      const all = new Map((await listLcs(owner)).map((l) => [l.lcNumber, l.expiry]));
      expect(all.get(later.lcNumber)).toBeNull();
      expect(all.get(cancelledSoon.lcNumber)).toBeNull();
    });
  });

  describe("landed cost items", () => {
    it("accepts BDT or the shipment currency only, with a positive amount", async () => {
      const id = await newShipment();
      await addLandedCost(owner, id, cost("USD", "10.50"));
      await addLandedCost(owner, id, cost("BDT", "300", "Customs duty"));
      for (const currency of ["EUR", "JPY", "GBP"]) await expect(addLandedCost(owner, id, cost(currency, "10"))).rejects.toBeInstanceOf(ValidationError);
      await expect(addLandedCost(owner, id, cost("USD", "0"))).rejects.toBeInstanceOf(ValidationError);
      await expect(addLandedCost(owner, id, cost("USD", "1.005"))).rejects.toBeInstanceOf(ValidationError);
      await expect(addLandedCost(owner, id, cost("USD", "10", "Lunch"))).rejects.toBeInstanceOf(ZodError);
      expect((await items(id)).map((i) => [i.currency, i.amountMinor])).toEqual([["USD", BigInt(1050)], ["BDT", BigInt(30000)]]);
      // Without a rate the foreign item has no BDT value yet.
      const view = await getShipment(owner, id);
      expect(view.costItems.map((c) => c.bdtMinor)).toEqual([null, 30000]);
    });

    it("refuses a currency change while foreign items exist, and allows it with BDT items only", async () => {
      const id = await newShipment();
      await addLandedCost(owner, id, cost("USD", "20"));
      await expect(updateShipment(owner, id, shipmentInput({ currency: "EUR" }))).rejects.toBeInstanceOf(ValidationError);
      expect((await stored(id)).currency).toBe("USD");
      const [usd] = await items(id);
      await removeLandedCost(owner, id, usd!.id);
      await addLandedCost(owner, id, cost("BDT", "50"));
      await updateShipment(owner, id, shipmentInput({ currency: "EUR" }));
      expect((await stored(id)).currency).toBe("EUR");
      await expect(addLandedCost(owner, id, cost("USD", "5"))).rejects.toBeInstanceOf(ValidationError);
      await addLandedCost(owner, id, cost("EUR", "5"));
      await expect(removeLandedCost(owner, id, "missing")).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe("applying landed cost (D-073)", () => {
    it("is refused for exports, imports without an order, drafts, a missing rate, a stale total and nothing received", async () => {
      const exportId = await newShipment({ direction: "EXPORT", currency: "BDT" });
      await expect(applyLandedCost(owner, exportId, { confirmedTotalMinor: "0" })).rejects.toBeInstanceOf(ConflictError);
      const noOrder = await newShipment();
      await expect(applyLandedCost(owner, noOrder, { confirmedTotalMinor: "0" })).rejects.toBeInstanceOf(ConflictError);

      const po = await placedPo([{ variantId: (await mug()).id, quantity: 4, unitCost: "100" }]);
      const id = await newShipment({ purchaseOrderId: po.id });
      await addLandedCost(owner, id, cost("USD", "10"));
      await expect(applyLandedCost(owner, id, { confirmedTotalMinor: "0" })).rejects.toBeInstanceOf(ConflictError); // still a draft
      await moveShipment(owner, id, { to: "IN_PROGRESS" });
      await expect(applyLandedCost(owner, id, { confirmedTotalMinor: "0" })).rejects.toBeInstanceOf(ValidationError); // no rate for USD
      expect((await getShipment(owner, id)).landed.blocked).toMatch(/exchange rate/);
      await updateShipment(owner, id, shipmentInput({ purchaseOrderId: po.id, fxRate: "120" }));
      expect(await shownTotal(id)).toBe("120000");
      await expect(applyLandedCost(owner, id, { confirmedTotalMinor: "119999" })).rejects.toBeInstanceOf(ConflictError);
      await expect(applyLandedCost(owner, id, { confirmedTotalMinor: "120000" })).rejects.toThrow(/Nothing on the purchase order has been received/);
      await expect(applyLandedCost(owner, id, { confirmedTotalMinor: "12x" })).rejects.toBeInstanceOf(ZodError);
      // Every refusal rolled back: nothing was claimed.
      expect((await stored(id)).landedAppliedAt).toBeNull();
      expect(await db.auditLog.count({ where: { action: "trade.landed_cost_applied" } })).toBe(0);
    });

    it("needs at least one cost", async () => {
      const po = await placedPo([{ variantId: (await mug()).id, quantity: 1, unitCost: "100" }]);
      const id = await newShipment({ purchaseOrderId: po.id, currency: "BDT" });
      await moveShipment(owner, id, { to: "IN_PROGRESS" });
      await expect(applyLandedCost(owner, id, { confirmedTotalMinor: "0" })).rejects.toBeInstanceOf(ValidationError);
    });

    it("allocates over the received units by value, updates variant costs once, then fixes the items", async () => {
      const mugId = (await mug()).id;
      const teeId = (await tee()).id;
      const po = await placedPo([{ variantId: mugId, quantity: 10, unitCost: "100" }, { variantId: teeId, quantity: 10, unitCost: "50" }]);
      const poItems = await db.purchaseOrderItem.findMany({ where: { purchaseOrderId: po.id } });
      const itemOf = (variantId: string) => poItems.find((i) => i.variantId === variantId)!.id;
      // Partly received: the code applies over what was received so far, it does not wait for the whole order.
      await receivePurchaseOrder(owner, po.id, { lines: [{ itemId: itemOf(mugId), quantity: 10 }, { itemId: itemOf(teeId), quantity: 5 }] });
      expect([await onHand(mugId), await onHand(teeId)]).toEqual([10, 5]);
      expect([(await mug()).costMinor, (await tee()).costMinor]).toEqual([10000, 5000]);

      const id = await newShipment({ purchaseOrderId: po.id, fxRate: "120" });
      await moveShipment(owner, id, { to: "IN_PROGRESS" });
      await addLandedCost(owner, id, cost("USD", "10")); // 1200 BDT
      await addLandedCost(owner, id, cost("BDT", "300", "Customs duty"));
      const before = await getShipment(owner, id);
      expect(before.landed).toMatchObject({ totalMinor: 150000, blocked: null, fullyReceived: false });
      // Values 10 × 100 = 1000 BDT and 5 × 50 = 250 BDT: the 1500 BDT splits 1200 / 300.
      expect(Object.fromEntries(before.landed.lines.map((l) => [l.receivedQty, l.allocatedMinor]))).toEqual({ 10: 120000, 5: 30000 });

      await applyLandedCost(owner, id, { confirmedTotalMinor: "150000" });
      expect((await mug()).costMinor).toBe(22000); // (10 × 100 + 1200) / 10
      expect((await tee()).costMinor).toBe(11000); // (5 × 50 + 300) / 5
      expect((await stored(id)).landedAppliedAt).not.toBeNull();
      const applied = (await getShipment(owner, id)).landed.applied;
      expect(applied?.totalMinor).toBe(150000);
      // Each amount on its own line (sorted amounts would also pass with mug and tee swapped).
      expect(Object.fromEntries(applied!.lines.map((l) => [l.sku, l.appliedMinor]))).toEqual({ "HOM-MUG-4": 120000, [(await tee()).sku]: 30000 });

      // Once only, and the items are fixed.
      await expect(applyLandedCost(owner, id, { confirmedTotalMinor: "150000" })).rejects.toBeInstanceOf(ConflictError);
      await expect(addLandedCost(owner, id, cost("BDT", "1"))).rejects.toBeInstanceOf(ConflictError);
      const [first] = await items(id);
      await expect(removeLandedCost(owner, id, first!.id)).rejects.toBeInstanceOf(ConflictError);
      await expect(updateShipment(owner, id, shipmentInput({ purchaseOrderId: po.id, fxRate: "130" }))).rejects.toBeInstanceOf(ConflictError);
      await expect(moveShipment(owner, id, { to: "CANCELLED", reason: "Changed our mind" })).rejects.toBeInstanceOf(ConflictError);
      expect(await items(id)).toHaveLength(2);
      expect([(await mug()).costMinor, (await tee()).costMinor]).toEqual([22000, 11000]);
      expect(await db.auditLog.count({ where: { action: "trade.landed_cost_applied", entityId: id } })).toBe(1);

      // A later receipt of the same order averages as usual and adds no landed cost again.
      await receivePurchaseOrder(owner, po.id, { lines: [{ itemId: itemOf(teeId), quantity: 5 }] });
      expect((await tee()).costMinor).toBe(8000); // (5 × 110 + 5 × 50) / 10
      await moveShipment(owner, id, { to: "COMPLETED" });
      expect((await stored(id)).status).toBe("COMPLETED");
      expect(await db.auditLog.count({ where: { action: "trade.landed_cost_applied" } })).toBe(1);
    });
  });

  describe("approval before starting (D-065)", () => {
    it("blocks IN_PROGRESS while required and the approvals module is on; cancelling is not blocked", async () => {
      process.env.APPROVAL_REQUIRED_FOR = "ImportExportShipment";
      const id = await newShipment();
      // The approvals module is off: nobody could approve, so nothing waits.
      await moveShipment(owner, id, { to: "IN_PROGRESS" });
      expect((await stored(id)).status).toBe("IN_PROGRESS");

      await db.featureFlag.create({ data: { businessId, moduleKey: "approvals", enabled: true } });
      const waiting = await newShipment();
      await expect(moveShipment(owner, waiting, { to: "IN_PROGRESS" })).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
      expect((await stored(waiting)).status).toBe("DRAFT");
      await moveShipment(owner, waiting, { to: "CANCELLED", reason: "Not approved" });
      expect((await stored(waiting)).status).toBe("CANCELLED");
    });
  });
});
