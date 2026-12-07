/**
 * Owner decisions of 2026-12-02 against a real Postgres (TEST_DATABASE_URL only; the suite resets it): purchase VAT
 * on receipts (D-072), automatic posting by ledger policy (D-073), leave balances (D-075), location limits (D-077),
 * the ticket SLA policy (D-069) and the export permission (D-071). Needs every migration through 20261202090000.
 * Policies are written as an owner would leave them after validating and switching on (the CHECK constraint
 * requires both); the values are test values only.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { businessToday } from "@/lib/calendar-day";
import { postDocuments, previewPostings } from "@/modules/accounting/posting.service";
import { createLeaveForEmployee, exportAttendanceCsv, getLeaveBalances } from "@/modules/hr/hr.service";
import type { StaffActor } from "@/modules/identity/actor";
import { adjustStock } from "@/modules/inventory/inventory.service";
import { createPurchaseOrder, getPurchaseOrderVat, listPurchaseOrders, placePurchaseOrder, receivePurchaseOrder, saveSupplier } from "@/modules/purchasing/purchasing.service";
import { createTicketByStaff } from "@/modules/support/ticket.service";
import { seedCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

let owner: StaffActor;
let businessId: string;
const SKU = "SER-HYDRA-30";
const today = businessToday();
const variant = () => db.productVariant.findFirstOrThrow({ where: { businessId, sku: SKU } });

async function activePolicy(key: string, config: Record<string, string>) {
  const now = new Date();
  await db.businessPolicy.create({ data: { businessId, key, config, enabled: true, version: 1, effectiveFrom: new Date(`${config.effectiveFrom}T00:00:00Z`), validatedAt: now, validatedById: owner.userId, activatedAt: now, activatedById: owner.userId, updatedById: owner.userId } });
}

/** Switches a module on; an upsert, so each test can ask for the modules it needs without depending on the order. */
async function enableModule(moduleKey: string) {
  await db.featureFlag.upsert({ where: { businessId_moduleKey: { businessId, moduleKey } }, create: { businessId, moduleKey, enabled: true }, update: { enabled: true } });
}

beforeAll(async () => {
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  await seedCatalog(owner);
  await adjustStock(owner, { variantId: (await variant()).id, quantity: 100, reason: "OPENING_BALANCE" });
});

describe("D-072 VAT on purchases", () => {
  it("records VAT on the receipt and values stock at net plus non-recoverable VAT", async () => {
    await activePolicy("purchase_vat", { effectiveFrom: "2020-01-01", priceMode: "EXCLUSIVE", rate: "10", treatment: "PARTIAL", recoverable: "50", rounding: "HALF_UP", scope: "ALL_PURCHASES" });
    const v = await variant();
    await db.productVariant.update({ where: { id: v.id }, data: { costMinor: null } });
    const supplier = await saveSupplier(owner, null, { name: `VAT supplier ${randomUUID().slice(0, 6)}`, isActive: true });
    const po = await createPurchaseOrder(owner, { supplierId: supplier.id, items: [{ variantId: v.id, quantity: 2, unitCost: "100" }] });
    expect(await db.purchaseOrderVat.findUniqueOrThrow({ where: { purchaseOrderId: po.id } })).toMatchObject({ treatment: "EXCLUSIVE", rateBasisPoints: 1000, recoveryBasisPoints: 5000, rounding: "HALF_UP", policyVersion: 1 });
    await placePurchaseOrder(owner, po.id);
    const item = await db.purchaseOrderItem.findFirstOrThrow({ where: { purchaseOrderId: po.id } });
    const receipt = await receivePurchaseOrder(owner, po.id, { lines: [{ itemId: item.id, quantity: 2 }] });
    // 2 × 100.00 = 200.00 net, 20.00 VAT, 10.00 recoverable: stock carries 210.00, i.e. 105.00 a unit.
    expect(await db.goodsReceiptVat.findUniqueOrThrow({ where: { receiptId: receipt.id } })).toMatchObject({ netMinor: 20_000n, vatMinor: 2_000n, recoverableMinor: 1_000n });
    expect((await db.goodsReceiptItem.findFirstOrThrow({ where: { receiptId: receipt.id } })).unitCostMinor).toBe(10_000);
    // The stock movement and the product cost carry 105.00: with no earlier cost the moving average is the receipt's cost.
    expect((await db.stockMovement.findFirstOrThrow({ where: { businessId, type: "RECEIPT", sourceType: "GoodsReceipt", sourceId: receipt.id } })).unitCostMinor).toBe(10_500);
    const stocked = await db.productVariant.findUniqueOrThrow({ where: { id: v.id } });
    expect(stocked.costMinor).toBe(10_500);
    expect((await getPurchaseOrderVat(owner, po.id))!.receipts).toHaveLength(1);
  });
});

describe("D-073 automatic posting by ledger policy", () => {
  it("posts a stock write-off with the accountant's accounts only while the policy is on", async () => {
    await enableModule("accounts");
    const [expense, inventory] = await Promise.all([
      db.accountingAccount.create({ data: { businessId, code: "6900", name: "Stock write-offs", type: "EXPENSE" } }),
      db.accountingAccount.create({ data: { businessId, code: "1300", name: "Inventory", type: "ASSET" } }),
    ]);
    const v = await variant();
    await db.productVariant.update({ where: { id: v.id }, data: { costMinor: 5_000 } });
    await adjustStock(owner, { variantId: v.id, quantity: -2, reason: "DAMAGED", note: "Crushed" });
    const movement = await db.stockMovement.findFirstOrThrow({ where: { businessId, type: "DAMAGE" }, orderBy: { createdAt: "desc" } });
    expect(movement.unitCostMinor).toBe(5_000);
    const range = { from: today, to: today, type: "StockWriteOff" };
    // Off: the write-off is not even offered for posting. (Preview amounts are bigint, hence the replacer.)
    const shown = async () => JSON.stringify(await previewPostings(owner, range), (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));
    expect(await shown()).not.toContain(movement.id);
    await activePolicy("ledger.stock_write_off", { effectiveFrom: "2020-01-01", debitAccountId: expense.id, creditAccountId: inventory.id });
    expect(await shown()).toContain(movement.id);
    const result = await postDocuments(owner, { keys: [`StockWriteOff:${movement.id}`] });
    expect(result.skipped).toEqual([]);
    const entry = await db.journalEntry.findFirstOrThrow({ where: { businessId, sourceType: "StockWriteOff", sourceId: movement.id }, include: { journalLines: true } });
    expect(entry.journalLines.map((l) => [l.accountId, l.debitMinor, l.creditMinor])).toEqual(expect.arrayContaining([[expense.id, 10_000n, 0n], [inventory.id, 0n, 10_000n]]));
    expect((await postDocuments(owner, { keys: [`StockWriteOff:${movement.id}`] })).skipped).toHaveLength(1);
  });
});

describe("D-075 leave balances", () => {
  it("refuses annual leave beyond the balance once the leave policy is on", async () => {
    await enableModule("hr");
    const employee = await db.employee.create({ data: { businessId, code: "E-1", name: "Test employee", status: "ACTIVE", joinedOn: new Date("2019-01-01T00:00:00Z") } });
    await activePolicy("leave", { effectiveFrom: "2020-01-01", annualDays: "2", sickDays: "1", accrual: "YEARLY", yearStartsIn: String(Number(today.slice(5, 7))), newJoiners: "PRORATED", dayCount: "CALENDAR_DAYS", carryForward: "NO", negativeBalance: "NO", approval: "REQUIRED" });
    const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    await expect(createLeaveForEmployee(owner, employee.id, { leaveType: "Annual leave", startsOn: day(1), endsOn: day(3), reason: "" })).rejects.toMatchObject({ code: "VALIDATION" });
    await createLeaveForEmployee(owner, employee.id, { leaveType: "Annual leave", startsOn: day(1), endsOn: day(2), reason: "" });
    expect((await getLeaveBalances(owner, employee.id))![0]).toMatchObject({ kind: "ANNUAL", earned: 200, pending: 200, available: 0 });
  });
});

describe("D-077 location limits and D-071 exports", () => {
  it("closes purchases to location-limited staff and needs reports.export for attendance", async () => {
    const manager = await createStaffActor(businessId, "inventory_operator");
    const staff = await db.staffMember.findFirstOrThrow({ where: { userId: manager.userId } });
    await db.staffScope.create({ data: { staffId: staff.id, assignedOnly: false, warehouseIds: [], locationIds: ["any-location"] } });
    await expect(listPurchaseOrders(manager)).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await enableModule("hr");
    const hr = await createStaffActor(businessId, "hr_manager");
    await expect(exportAttendanceCsv(hr, { from: today, to: today })).resolves.toMatchObject({ rowCount: expect.any(Number) });
    // A custom role that may see HR records but not export: the CSV is refused for the missing permission.
    await db.role.create({ data: { businessId, key: "hr_viewer", name: "HR viewer", permissions: ["hr.view"] } });
    const viewer = await createStaffActor(businessId, "hr_viewer");
    await expect(exportAttendanceCsv(viewer, { from: today, to: today })).rejects.toMatchObject({ code: "FORBIDDEN", permission: "reports.export" });
  });
});

describe("D-069 ticket SLA policy", () => {
  it("uses the owner's hours for new tickets", async () => {
    await activePolicy("support_sla", { effectiveFrom: "2020-01-01", urgent: "1", high: "2", normal: "3", low: "4" });
    const customer = await db.customer.create({ data: { businessId, name: "SLA customer", phoneE164: "+8801911111111" } });
    const before = Date.now();
    const ticket = await createTicketByStaff(owner, { customerId: customer.id, subject: "Where is my parcel", category: "DELIVERY", priority: "NORMAL", channel: "PHONE", body: "Asked by phone." });
    const due = (await db.supportTicket.findUniqueOrThrow({ where: { id: ticket.id } })).slaDueAt!.getTime();
    expect(due - before).toBeGreaterThan(2.9 * 3_600_000);
    expect(due - before).toBeLessThan(3.1 * 3_600_000);
  });
});
