/**
 * Point of sale against a real Postgres (TEST_DATABASE_URL only; the suite resets it): the module flag (D-057),
 * locations and registers, shifts, cash-only sales (D-061) through the stock ledger, sale idempotency, returns at the
 * till, closing a shift, permissions, location limits (D-077) and own-shift visibility. Needs every migration,
 * including the Gate 7–10 one with the partial unique indexes on open shifts.
 * NOT RUN YET: written without a database; run it with `pnpm test:integration` against a *_test database.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { priceOrder } from "@/modules/checkout/pricing";
import type { StaffActor } from "@/modules/identity/actor";
import { adjustStock } from "@/modules/inventory/inventory.service";
import { requestRefund } from "@/modules/payments/refund.service";
import type { PosItem } from "@/modules/pos/rules";
import { WALK_IN_PHONE } from "@/modules/pos/rules";
import { completeSale, getReceipt, getSellSettings, returnSale, searchPosItems } from "@/modules/pos/sale.service";
import { getPosSetup, saveLocation, saveRegister } from "@/modules/pos/setup.service";
import { closeShift, getOpenShift, getShift, listOpenableRegisters, listShifts, openShift } from "@/modules/pos/shift.service";
import { seedCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

let businessId: string;
let owner: StaffActor;
let admin: StaffActor;
let cashier: StaffActor;
let cashier2: StaffActor;
let crm: StaffActor;
let mainWarehouseId: string;
let variantId: string;

// Filled in as the suite runs; the describe blocks depend on each other in file order.
let dhakaId: string;
let ctgId: string;
let till1Id: string;
let till2Id: string;
let till3Id: string;
let shiftId: string;
let firstSale: { orderId: string; totalMinor: number };
/** The first till return's form and answer, sent again after the shift is closed. */
let firstReturn: { input: Parameters<typeof returnSale>[2]; number: string; refundMinor: number };
/** The sale whose till return refunds nothing (its payment was refunded another way first). */
let zeroRefundSale: { orderId: string; totalMinor: number };

const SKU = "SER-HYDRA-30";
const BARCODE = "8901234567890";
const OPENING_STOCK = 20;
const key = () => randomUUID().replace(/-/g, "");

const onHand = async () => (await db.stockBalance.findUniqueOrThrow({ where: { warehouseId_variantId: { warehouseId: mainWarehouseId, variantId } } })).onHand;

async function limitToLocations(actor: StaffActor, locationIds: string[]) {
  const staff = await db.staffMember.findFirstOrThrow({ where: { userId: actor.userId } });
  await db.staffScope.create({ data: { staffId: staff.id, assignedOnly: false, warehouseIds: [], locationIds } });
}

/** The item a scanner finds for this query at the actor's till. */
async function scan(actor: StaffActor, query: string): Promise<PosItem> {
  const { exact } = await searchPosItems(actor, query);
  if (!exact) throw new Error(`no exact match for ${query}`);
  return exact;
}

/** The total the sell screen shows, priced the same way the server prices the sale. */
async function totalFor(actor: StaffActor, item: PosItem, quantity: number) {
  const { pricesIncludeTax } = await getSellSettings(actor);
  const { weightGrams } = await db.productVariant.findUniqueOrThrow({ where: { id: item.variantId } });
  return priceOrder({ lines: [{ key: item.variantId, unitPriceMinor: item.unitPriceMinor, quantity, taxRateBasisPoints: item.taxRateBasisPoints, weightGrams }], pricesIncludeTax, coupon: null, zone: null, paymentMethod: null }).totalMinor;
}

/** Cash given that covers the total, in major units, as the cashier types it. */
const cashFor = (totalMinor: number) => String(Math.ceil(totalMinor / 100) + 100);

async function saleInput(actor: StaffActor, quantity: number) {
  const item = await scan(actor, SKU);
  const expectedTotalMinor = await totalFor(actor, item, quantity);
  return { items: [{ variantId: item.variantId, quantity }], tendered: cashFor(expectedTotalMinor), expectedTotalMinor, idempotencyKey: key() };
}

/** Rows a sale writes; a refused sale must leave all of them as they were. */
async function saleFootprint() {
  const [orders, posSales, payments, movements, reservations, stock] = await Promise.all([
    db.order.count({ where: { businessId } }),
    db.posSale.count(),
    db.payment.count(),
    db.stockMovement.count({ where: { variantId } }),
    db.stockReservation.count({ where: { variantId } }),
    onHand(),
  ]);
  return { orders, posSales, payments, movements, reservations, stock };
}

beforeAll(async () => {
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  admin = await createStaffActor(businessId, "store_admin");
  cashier = await createStaffActor(businessId, "pos_cashier");
  cashier2 = await createStaffActor(businessId, "pos_cashier");
  crm = await createStaffActor(businessId, "crm_agent");
  await seedCatalog(owner);
  mainWarehouseId = (await db.warehouse.findFirstOrThrow({ where: { businessId, code: "MAIN" } })).id;
  variantId = (await db.productVariant.findFirstOrThrow({ where: { businessId, sku: SKU } })).id;
  await db.productVariant.update({ where: { id: variantId }, data: { barcode: BARCODE } });
  await adjustStock(owner, { variantId, quantity: OPENING_STOCK, reason: "OPENING_BALANCE" });
});

describe("module flag (D-057)", () => {
  it("refuses every POS service while the module is off, and writes nothing", async () => {
    const location = { code: "DHK-1", name: "Dhaka shop", warehouseId: mainWarehouseId, isActive: true };
    await expect(getPosSetup(owner)).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(saveLocation(owner, null, location)).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(openShift(cashier, { registerId: "any", openingFloat: "100" })).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(completeSale(cashier, { items: [{ variantId, quantity: 1 }], tendered: "5000", expectedTotalMinor: 0, idempotencyKey: key() })).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    expect(await db.retailLocation.count()).toBe(0);
    expect(await db.order.count()).toBe(0);
    await db.featureFlag.create({ data: { businessId, moduleKey: "pos", enabled: true } });
  });
});

describe("locations and registers", () => {
  it("creates a location on an active warehouse and audits it; codes are upper-cased and unique", async () => {
    const saved = await saveLocation(admin, null, { code: "dhk-1", name: "Dhaka shop", address: "Road 4, Dhanmondi", warehouseId: mainWarehouseId, isActive: true });
    dhakaId = saved.id;
    expect(await db.retailLocation.findUniqueOrThrow({ where: { id: saved.id } })).toMatchObject({ businessId, code: "DHK-1", warehouseId: mainWarehouseId, isActive: true });
    expect(await db.auditLog.count({ where: { action: "pos.location_created", entityId: saved.id } })).toBe(1);
    await expect(saveLocation(admin, null, { code: "DHK-1", name: "Duplicate", warehouseId: mainWarehouseId, isActive: true })).rejects.toBeInstanceOf(ValidationError);
    ctgId = (await saveLocation(admin, null, { code: "CTG-1", name: "Chattogram shop", warehouseId: mainWarehouseId, isActive: true })).id;
  });

  it("refuses an inactive warehouse", async () => {
    const old = await db.warehouse.create({ data: { businessId, code: "OLD", name: "Closed warehouse", isDefault: false, isActive: false } });
    await expect(saveLocation(admin, null, { code: "OLD-1", name: "Old shop", warehouseId: old.id, isActive: true })).rejects.toBeInstanceOf(ValidationError);
    expect(await db.retailLocation.count({ where: { code: "OLD-1" } })).toBe(0);
  });

  it("creates registers in a location, with unique codes", async () => {
    till1Id = (await saveRegister(admin, null, { locationId: dhakaId, code: "till-1", name: "Till 1", isActive: true })).id;
    till3Id = (await saveRegister(admin, null, { locationId: dhakaId, code: "TILL-3", name: "Till 3", isActive: true })).id;
    till2Id = (await saveRegister(admin, null, { locationId: ctgId, code: "TILL-2", name: "Till 2", isActive: true })).id;
    expect(await db.posRegister.findUniqueOrThrow({ where: { id: till1Id } })).toMatchObject({ businessId, locationId: dhakaId, code: "TILL-1" });
    expect(await db.auditLog.count({ where: { action: "pos.register_created" } })).toBe(3);
    await expect(saveRegister(admin, null, { locationId: ctgId, code: "TILL-1", name: "Again", isActive: true })).rejects.toBeInstanceOf(ValidationError);
    const setup = await getPosSetup(admin);
    expect(setup.canAddLocation).toBe(true);
    expect(setup.locations.find((l) => l.id === dhakaId)!.posRegisters.map((r) => r.code)).toEqual(["TILL-1", "TILL-3"]);
  });

  it("needs pos.manage", async () => {
    await expect(getPosSetup(cashier)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveLocation(cashier, null, { code: "NOPE-1", name: "No permission", warehouseId: mainWarehouseId, isActive: true })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveRegister(cashier, null, { locationId: dhakaId, code: "NOPE-2", name: "No permission", isActive: true })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("keeps a location-limited manager to their own locations (D-077)", async () => {
    const limited = await createStaffActor(businessId, "store_admin");
    await limitToLocations(limited, [ctgId]);
    const setup = await getPosSetup(limited);
    expect(setup.locations.map((l) => l.id)).toEqual([ctgId]);
    expect(setup.canAddLocation).toBe(false);
    await expect(saveLocation(limited, null, { code: "NEW-1", name: "New shop", warehouseId: mainWarehouseId, isActive: true })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await expect(saveLocation(limited, dhakaId, { code: "DHK-1", name: "Renamed", warehouseId: mainWarehouseId, isActive: true })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await expect(saveRegister(limited, null, { locationId: dhakaId, code: "TILL-9", name: "Elsewhere", isActive: true })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
  });
});

describe("shifts", () => {
  it("opens a shift with the opening float and audits it", async () => {
    expect(await getOpenShift(cashier)).toBeNull();
    const shift = await openShift(cashier, { registerId: till1Id, openingFloat: "2000" });
    shiftId = shift.id;
    expect(await db.posShift.findUniqueOrThrow({ where: { id: shift.id } })).toMatchObject({ businessId, registerId: till1Id, cashierId: cashier.userId, status: "OPEN", openingFloatMinor: 200_000, closedAt: null });
    expect(shift.number).toMatch(/^SHF-\d{6}$/);
    expect((await getOpenShift(cashier))!.id).toBe(shift.id);
    expect(await db.auditLog.count({ where: { action: "pos.shift_opened", entityId: shift.id } })).toBe(1);
  });

  it("allows one open shift per register and one per cashier", async () => {
    await expect(openShift(cashier2, { registerId: till1Id, openingFloat: "500" })).rejects.toBeInstanceOf(ConflictError);
    await expect(openShift(cashier, { registerId: till3Id, openingFloat: "500" })).rejects.toBeInstanceOf(ConflictError);
    expect(await db.posShift.count({ where: { status: "OPEN" } })).toBe(1);
    expect((await listOpenableRegisters(cashier2)).map((r) => r.id).sort()).toEqual([till2Id, till3Id].sort());
  });

  it("refuses an invalid float and an inactive register", async () => {
    await expect(openShift(cashier2, { registerId: till3Id, openingFloat: "-5" })).rejects.toBeInstanceOf(ZodError);
    await expect(openShift(cashier2, { registerId: till3Id, openingFloat: "abc" })).rejects.toBeInstanceOf(ZodError);
    const off = await saveRegister(admin, null, { locationId: dhakaId, code: "TILL-OFF", name: "Spare till", isActive: false });
    await expect(openShift(cashier2, { registerId: off.id, openingFloat: "100" })).rejects.toMatchObject({ code: "REGISTER_INACTIVE" });
    expect(await db.posShift.count({ where: { cashierId: cashier2.userId } })).toBe(0);
  });

  it("refuses to deactivate a register while its shift is open", async () => {
    await expect(saveRegister(admin, till1Id, { locationId: dhakaId, code: "TILL-1", name: "Till 1", isActive: false })).rejects.toMatchObject({ code: "OPEN_SHIFTS" });
    expect((await db.posRegister.findUniqueOrThrow({ where: { id: till1Id } })).isActive).toBe(true);
  });

  it("needs pos.sell", async () => {
    await expect(openShift(crm, { registerId: till3Id, openingFloat: "100" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listShifts(crm, {})).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("keeps a location-limited cashier to registers of their location (D-077)", async () => {
    const limited = await createStaffActor(businessId, "pos_cashier");
    await limitToLocations(limited, [ctgId]);
    expect((await listOpenableRegisters(limited)).map((r) => r.id)).toEqual([till2Id]);
    await expect(openShift(limited, { registerId: till3Id, openingFloat: "100" })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    expect(await db.posShift.count({ where: { cashierId: limited.userId } })).toBe(0);
    const own = await openShift(limited, { registerId: till2Id, openingFloat: "100" });
    expect(own.registerId).toBe(till2Id);
  });
});

describe("selling", () => {
  it("finds an item by barcode and by SKU, ignoring case, with this location's stock", async () => {
    const byBarcode = await scan(cashier, BARCODE);
    const bySku = await scan(cashier, SKU.toLowerCase());
    expect(byBarcode.variantId).toBe(variantId);
    expect(bySku.variantId).toBe(variantId);
    expect(byBarcode.available).toBe(OPENING_STOCK);
  });

  it("needs an open shift and pos.sell", async () => {
    await expect(searchPosItems(cashier2, SKU)).rejects.toMatchObject({ code: "NO_OPEN_SHIFT" });
    await expect(completeSale(cashier2, { items: [{ variantId, quantity: 1 }], tendered: "5000", expectedTotalMinor: 0, idempotencyKey: key() })).rejects.toMatchObject({ code: "NO_OPEN_SHIFT" });
    await expect(completeSale(crm, { items: [{ variantId, quantity: 1 }], tendered: "5000", expectedTotalMinor: 0, idempotencyKey: key() })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("stores a delivered, paid cash order and takes the units from stock through the ledger", async () => {
    const before = await onHand();
    const input = await saleInput(cashier, 2);
    const sale = await completeSale(cashier, input);
    firstSale = sale;
    const tenderedMinor = Number(input.tendered) * 100;
    expect(sale).toMatchObject({ totalMinor: input.expectedTotalMinor, changeMinor: tenderedMinor - input.expectedTotalMinor, existing: false });

    const order = await db.order.findUniqueOrThrow({ where: { id: sale.orderId }, include: { items: true, payments: true, posSale: true } });
    expect(order).toMatchObject({ source: "POS", status: "DELIVERED", paymentMethod: "CASH", paymentStatus: "PAID", contactPhoneE164: WALK_IN_PHONE, totalMinor: input.expectedTotalMinor, idempotencyKey: input.idempotencyKey });
    expect(order.items).toHaveLength(1);
    expect(order.items[0]).toMatchObject({ variantId, sku: SKU, quantity: 2 });
    expect(order.payments).toEqual([expect.objectContaining({ method: "CASH", status: "PAID", amountMinor: input.expectedTotalMinor })]);
    expect(order.posSale).toMatchObject({ shiftId, tenderedMinor, changeMinor: tenderedMinor - input.expectedTotalMinor });

    expect(await onHand()).toBe(before - 2);
    const movements = await db.stockMovement.findMany({ where: { sourceType: "Order", sourceId: sale.orderId } });
    expect(movements).toEqual([expect.objectContaining({ type: "SALE", warehouseId: mainWarehouseId, variantId, onHandDelta: -2, onHandAfter: before - 2 })]);
    expect(await db.stockReservation.findMany({ where: { orderId: sale.orderId } })).toEqual([expect.objectContaining({ status: "CONSUMED", quantity: 2, warehouseId: mainWarehouseId })]);
    expect(await db.auditLog.count({ where: { action: "pos.sale", entityId: sale.orderId } })).toBe(1);
  });

  it("takes cash only (D-061): another method is refused, never recorded as cash", async () => {
    const input = await saleInput(cashier, 1);
    const before = await saleFootprint();
    await expect(completeSale(cashier, { ...input, paymentMethod: "CARD" })).rejects.toBeInstanceOf(ZodError);
    expect(await saleFootprint()).toEqual(before);
    const sale = await completeSale(cashier, { ...input, paymentMethod: "CASH" });
    const order = await db.order.findUniqueOrThrow({ where: { id: sale.orderId }, include: { payments: true } });
    expect(order.paymentMethod).toBe("CASH");
    expect(order.payments.map((p) => p.method)).toEqual(["CASH"]);
  });

  it("refuses cash that does not cover the total, and writes nothing", async () => {
    const input = await saleInput(cashier, 1);
    const before = await saleFootprint();
    await expect(completeSale(cashier, { ...input, tendered: String(Math.floor(input.expectedTotalMinor / 100) - 1) })).rejects.toBeInstanceOf(ValidationError);
    expect(await saleFootprint()).toEqual(before);
  });

  it("refuses a total that no longer matches the price, and writes nothing", async () => {
    const input = await saleInput(cashier, 1);
    const before = await saleFootprint();
    await expect(completeSale(cashier, { ...input, expectedTotalMinor: input.expectedTotalMinor - 1 })).rejects.toBeInstanceOf(ConflictError);
    expect(await saleFootprint()).toEqual(before);
  });

  it("refuses more than is on hand and rolls the whole sale back", async () => {
    const stock = await onHand();
    const input = await saleInput(cashier, stock + 1);
    const before = await saleFootprint();
    await expect(completeSale(cashier, input)).rejects.toMatchObject({ code: "VALIDATION", fieldErrors: { items: "Not enough stock" } });
    expect(await saleFootprint()).toEqual(before);
    expect(await db.order.count({ where: { idempotencyKey: input.idempotencyKey } })).toBe(0);
  });

  it("stores a sale once when the same form is sent twice, and refuses the key for anything else", async () => {
    const input = await saleInput(cashier, 1);
    const stock = await onHand();
    const first = await completeSale(cashier, input);
    const again = await completeSale(cashier, input);
    expect(again).toEqual({ ...first, existing: true });
    expect(await db.order.count({ where: { idempotencyKey: input.idempotencyKey } })).toBe(1);
    expect(await db.stockMovement.count({ where: { sourceType: "Order", sourceId: first.orderId } })).toBe(1);
    expect(await onHand()).toBe(stock - 1);
    await expect(completeSale(cashier, { ...input, expectedTotalMinor: input.expectedTotalMinor + 100 })).rejects.toBeInstanceOf(ConflictError);
    await expect(completeSale(cashier2, input)).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("own shifts and receipts", () => {
  it("shows a cashier only their own shifts and receipts; a manager sees all", async () => {
    const other = await openShift(cashier2, { registerId: till3Id, openingFloat: "1000" });
    const theirs = await listShifts(cashier2, {});
    expect(theirs.rows.map((r) => r.id)).toEqual([other.id]);
    await expect(getShift(cashier2, shiftId)).rejects.toBeInstanceOf(NotFoundError);
    await expect(closeShift(cashier2, shiftId, { countedCash: "0", note: "Not my shift" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(getReceipt(cashier2, firstSale.orderId)).rejects.toBeInstanceOf(NotFoundError);
    expect(await db.posShift.findUniqueOrThrow({ where: { id: shiftId } })).toMatchObject({ status: "OPEN" });

    const receipt = await getReceipt(cashier, firstSale.orderId);
    expect(receipt).toMatchObject({ totalMinor: firstSale.totalMinor, customerPhone: null, canReturn: false });
    expect((await getReceipt(admin, firstSale.orderId)).canReturn).toBe(true);
    const all = (await listShifts(admin, {})).rows.map((r) => r.id);
    expect(all).toEqual(expect.arrayContaining([shiftId, other.id]));
    expect((await getShift(admin, shiftId)).canClose).toBe(true);
  });
});

describe("returns at the till", () => {
  const lineOf = async (orderId: string) => db.orderItem.findFirstOrThrow({ where: { orderId } });

  it("needs pos.manage", async () => {
    const line = await lineOf(firstSale.orderId);
    await expect(returnSale(cashier, firstSale.orderId, { lines: [{ orderItemId: line.id, quantity: 1, condition: "RESALEABLE" }], reason: "Changed mind", idempotencyKey: key() })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.returnRequest.count()).toBe(0);
  });

  it("takes a resaleable unit back into stock and pays cash from the sale's shift, once per form", async () => {
    const line = await lineOf(firstSale.orderId);
    const stock = await onHand();
    const input = { lines: [{ orderItemId: line.id, quantity: 1, condition: "RESALEABLE" }], reason: "Wrong shade", idempotencyKey: key() };
    const result = await returnSale(admin, firstSale.orderId, input);
    expect(result.existing).toBe(false);
    firstReturn = { input, number: result.number, refundMinor: result.refundMinor };
    // One of the line's two units: exactly half of the line (the fixture's price makes the line total even).
    expect(line.quantity).toBe(2);
    expect(result.refundMinor).toBe(line.lineTotalMinor / 2);

    const ret = await db.returnRequest.findFirstOrThrow({ where: { orderId: firstSale.orderId }, include: { items: true } });
    expect(ret).toMatchObject({ number: result.number, status: "COMPLETED", resolution: "REFUND", refundMinor: result.refundMinor, idempotencyKey: `pos-return:${firstSale.orderId}:${input.idempotencyKey}` });
    expect(ret.items).toEqual([expect.objectContaining({ orderItemId: line.id, quantity: 1, condition: "RESALEABLE", restock: true })]);
    expect(await db.refund.findMany({ where: { orderId: firstSale.orderId } })).toEqual([expect.objectContaining({ method: "CASH", status: "SUCCEEDED", amountMinor: result.refundMinor, posShiftId: shiftId, returnId: ret.id })]);
    expect(await onHand()).toBe(stock + 1);
    expect(await db.stockMovement.findMany({ where: { sourceType: "ReturnRequest", sourceId: ret.id } })).toEqual([expect.objectContaining({ type: "RETURN_RESTOCK", onHandDelta: 1, warehouseId: mainWarehouseId })]);
    expect((await db.order.findUniqueOrThrow({ where: { id: firstSale.orderId } })).status).toBe("PARTIALLY_RETURNED");

    expect(await returnSale(admin, firstSale.orderId, input)).toEqual({ number: result.number, refundMinor: result.refundMinor, existing: true });
    expect(await db.refund.count({ where: { orderId: firstSale.orderId } })).toBe(1);
    expect(await onHand()).toBe(stock + 1);

    // A till return recorded before the key was kept on the return has it on its refund only: still recognised.
    // The key stays cleared, so the repeat after the shift closes (below) goes through the same fallback.
    await db.returnRequest.update({ where: { id: ret.id }, data: { idempotencyKey: null } });
    expect(await returnSale(admin, firstSale.orderId, input)).toEqual({ number: result.number, refundMinor: result.refundMinor, existing: true });
    expect(await db.returnRequest.count({ where: { orderId: firstSale.orderId } })).toBe(1);
    expect(await onHand()).toBe(stock + 1);
  });

  it("records a return with nothing to refund once, when the same form is sent twice at once and again later", async () => {
    // Three units sold; the whole payment is then held by a pending bank refund, so a till return refunds
    // nothing and writes no refund row that could carry the form's key.
    zeroRefundSale = await completeSale(cashier, await saleInput(cashier, 3));
    const payment = await db.payment.findFirstOrThrow({ where: { orderId: zeroRefundSale.orderId } });
    await requestRefund(admin, zeroRefundSale.orderId, { paymentId: payment.id, method: "BANK", amount: (payment.amountMinor / 100).toFixed(2), reason: "Refunded by bank transfer", idempotencyKey: key() });
    const line = await lineOf(zeroRefundSale.orderId);
    const stock = await onHand();
    const input = { lines: [{ orderItemId: line.id, quantity: 1, condition: "RESALEABLE" }], reason: "Wrong shade", idempotencyKey: key() };

    const pair = await Promise.all([returnSale(admin, zeroRefundSale.orderId, input), returnSale(admin, zeroRefundSale.orderId, input)]);
    const recorded = pair.find((r) => !r.existing)!;
    expect(pair.map((r) => r.existing).sort()).toEqual([false, true]);
    expect(recorded.refundMinor).toBe(0);
    expect(pair.find((r) => r.existing)).toEqual({ number: recorded.number, refundMinor: 0, existing: true });
    // Two units are still returnable, so before the fix this repeat recorded and restocked a second return.
    expect(await returnSale(admin, zeroRefundSale.orderId, input)).toEqual({ number: recorded.number, refundMinor: 0, existing: true });

    const returns = await db.returnRequest.findMany({ where: { orderId: zeroRefundSale.orderId } });
    expect(returns).toHaveLength(1);
    expect(returns[0]).toMatchObject({ number: recorded.number, status: "COMPLETED", resolution: "NO_REFUND", refundMinor: 0, idempotencyKey: `pos-return:${zeroRefundSale.orderId}:${input.idempotencyKey}` });
    expect(await db.refund.count({ where: { orderId: zeroRefundSale.orderId, returnId: { not: null } } })).toBe(0);
    expect(await onHand()).toBe(stock + 1);
    expect(await db.stockMovement.count({ where: { sourceType: "ReturnRequest", sourceId: returns[0]!.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "pos.return", entityId: zeroRefundSale.orderId } })).toBe(1);
    expect((await db.order.findUniqueOrThrow({ where: { id: zeroRefundSale.orderId } })).status).toBe("PARTIALLY_RETURNED");
  });

  it("refuses more units than are left to return", async () => {
    const line = await lineOf(firstSale.orderId);
    await expect(returnSale(admin, firstSale.orderId, { lines: [{ orderItemId: line.id, quantity: 2, condition: "RESALEABLE" }], reason: "Too many", idempotencyKey: key() })).rejects.toBeInstanceOf(ValidationError);
    expect(await db.returnRequest.count({ where: { orderId: firstSale.orderId } })).toBe(1);
  });

  it("does not restock a damaged unit, and the last unit refunds the whole payment", async () => {
    const line = await lineOf(firstSale.orderId);
    const stock = await onHand();
    const result = await returnSale(admin, firstSale.orderId, { lines: [{ orderItemId: line.id, quantity: 1, condition: "DAMAGED" }], reason: "Broken seal", idempotencyKey: key() });
    expect(await onHand()).toBe(stock);
    const refunds = await db.refund.findMany({ where: { orderId: firstSale.orderId, status: "SUCCEEDED" } });
    expect(refunds.reduce((n, r) => n + r.amountMinor, 0)).toBe(line.lineTotalMinor);
    expect(refunds.map((r) => r.amountMinor)).toContain(result.refundMinor);
    const order = await db.order.findUniqueOrThrow({ where: { id: firstSale.orderId }, include: { payments: true } });
    // One line, no shipping, the fixture's 0% default VAT: the line is the whole payment.
    expect(order.totalMinor).toBe(line.lineTotalMinor);
    expect(order).toMatchObject({ status: "RETURNED", paymentStatus: "REFUNDED" });
    expect(order.payments.map((p) => p.status)).toEqual(["REFUNDED"]);
    const damaged = await db.returnItem.findFirstOrThrow({ where: { returnRequest: { number: result.number } } });
    expect(damaged).toMatchObject({ condition: "DAMAGED", restock: false });
  });
});

describe("closing a shift", () => {
  async function expectedFromRows(id: string) {
    const shift = await db.posShift.findUniqueOrThrow({ where: { id }, include: { posSales: { include: { order: { select: { totalMinor: true } } } } } });
    const sales = shift.posSales.reduce((n, s) => n + s.order.totalMinor, 0);
    const refunds = (await db.refund.findMany({ where: { posShiftId: id, method: "CASH", status: "SUCCEEDED" } })).reduce((n, r) => n + r.amountMinor, 0);
    return shift.openingFloatMinor + sales - refunds;
  }

  it("computes expected cash as float + cash sales − cash refunds and needs a note for a difference", async () => {
    const expected = await expectedFromRows(shiftId);
    // Independent of the formula above: float 2000.00, sales of 2 + 1 + 1 + 3 units, both units of the first sale
    // refunded in cash, and the 3-unit sale refunded by bank (pending, not from the drawer), so 2000.00 plus
    // the first sale's total plus the 3-unit sale's total.
    expect(expected).toBe(200_000 + firstSale.totalMinor + zeroRefundSale.totalMinor);
    expect((await getShift(cashier, shiftId)).totals.expectedCashMinor).toBe(expected);
    const short = expected - 500;
    const counted = (short / 100).toFixed(2);

    await expect(closeShift(cashier, shiftId, { countedCash: counted })).rejects.toBeInstanceOf(ValidationError);
    expect((await db.posShift.findUniqueOrThrow({ where: { id: shiftId } })).status).toBe("OPEN");

    expect(await closeShift(cashier, shiftId, { countedCash: counted, note: "Five taka short" })).toMatchObject({ differenceMinor: -500 });
    expect(await db.posShift.findUniqueOrThrow({ where: { id: shiftId } })).toMatchObject({ status: "CLOSED", closedById: cashier.userId, expectedCashMinor: expected, countedCashMinor: short, differenceMinor: -500, closeNote: "Five taka short" });
    expect(await db.auditLog.count({ where: { action: "pos.shift_closed", entityId: shiftId } })).toBe(1);
  });

  it("is final: no second close, no sale and no till return on it afterwards", async () => {
    await expect(closeShift(cashier, shiftId, { countedCash: "0", note: "Again" })).rejects.toBeInstanceOf(ConflictError);
    expect(await getOpenShift(cashier)).toBeNull();
    await expect(completeSale(cashier, { items: [{ variantId, quantity: 1 }], tendered: "5000", expectedTotalMinor: 0, idempotencyKey: key() })).rejects.toMatchObject({ code: "NO_OPEN_SHIFT" });
    const sold = await db.posSale.findFirstOrThrow({ where: { shiftId, orderId: { notIn: [firstSale.orderId, zeroRefundSale.orderId] } } });
    const line = await db.orderItem.findFirstOrThrow({ where: { orderId: sold.orderId } });
    await expect(returnSale(admin, sold.orderId, { lines: [{ orderItemId: line.id, quantity: 1, condition: "RESALEABLE" }], reason: "After closing", idempotencyKey: key() })).rejects.toBeInstanceOf(ConflictError);
    expect(await db.returnRequest.count({ where: { orderId: sold.orderId } })).toBe(0);
    // A repeat of a till return that went through before the close answers with it, instead of "shift closed".
    const returns = await db.returnRequest.count({ where: { orderId: firstSale.orderId } });
    expect(await returnSale(admin, firstSale.orderId, firstReturn.input)).toEqual({ number: firstReturn.number, refundMinor: firstReturn.refundMinor, existing: true });
    expect(await db.returnRequest.count({ where: { orderId: firstSale.orderId } })).toBe(returns);
  });

  it("closes an exact count without a note", async () => {
    const other = await db.posShift.findFirstOrThrow({ where: { cashierId: cashier2.userId, status: "OPEN" } });
    const expected = await expectedFromRows(other.id);
    expect(expected).toBe(100_000);
    expect(await closeShift(cashier2, other.id, { countedCash: "1000" })).toMatchObject({ differenceMinor: 0 });
    expect(await db.posShift.findUniqueOrThrow({ where: { id: other.id } })).toMatchObject({ status: "CLOSED", expectedCashMinor: 100_000, countedCashMinor: 100_000, differenceMinor: 0, closeNote: null });
  });
});
