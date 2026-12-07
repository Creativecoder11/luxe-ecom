/**
 * Finance and reports against a real Postgres (TEST_DATABASE_URL only; the suite resets it): the COD register,
 * expenses, the purchase cost register and the operational finance figures (P13.1); the chart of accounts, journals,
 * period close, automatic posting, bank statement lines and receivables/payables aging (P13.2); branch reporting
 * (P13.5); every report definition's SQL (P15.2) and every report filter (P15.3), iterated over REPORT_KEYS and each
 * definition's filters so a new report or filter is covered without editing this file. Needs every migration.
 * NOT RUN YET: written without a database; run it with `pnpm test:integration` against a *_test database.
 * The describe blocks depend on each other in file order (orders, expenses and receipts made early are reported later).
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { addDays, businessToday } from "@/lib/calendar-day";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { chartOfAccounts, createStandardAccounts, listAccounts, listMappings, saveAccount } from "@/modules/accounting/account.service";
import { getReconciliation, importStatement, matchStatementLine, deleteStatementLine, unmatchStatementLine } from "@/modules/accounting/bank.service";
import { createDraft, deleteDraft, getEntry, postEntry, reverseEntry, updateDraft } from "@/modules/accounting/journal.service";
import { closePeriod, createPeriod, reopenPeriod } from "@/modules/accounting/period.service";
import { postDocuments } from "@/modules/accounting/posting.service";
import { buildReport, exportReportCsv as exportLedgerCsv, REPORTS as LEDGER_REPORTS, type ReportKey as LedgerReportKey, type ReportTable as LedgerTable } from "@/modules/accounting/report.service";
import { STANDARD_ACCOUNTS } from "@/modules/accounting/rules";
import { getOrCreateCart, setCartQuantity } from "@/modules/cart/cart.service";
import { placeOrder } from "@/modules/checkout/checkout.service";
import { priceOrder } from "@/modules/checkout/pricing";
import { listExpenses, recordExpense, saveExpenseCategory, setExpenseCategoryActive, voidExpense } from "@/modules/finance/expense.service";
import { exportFinanceCsv, getPurchaseCosts, getSettlements } from "@/modules/finance/register.service";
import { BUSINESS_WIDE_HIDDEN } from "@/modules/finance/scope";
import type { StaffActor } from "@/modules/identity/actor";
import type { Permission } from "@/modules/identity/permissions";
import { adjustStock } from "@/modules/inventory/inventory.service";
import { changeOrderStatus } from "@/modules/orders/order-workflow";
import { recordPaymentOperation } from "@/modules/payments/payment.service";
import { completeSale, getSellSettings, searchPosItems } from "@/modules/pos/sale.service";
import { saveLocation, saveRegister } from "@/modules/pos/setup.service";
import { openShift } from "@/modules/pos/shift.service";
import { createBill, getPayablesAging, recordSupplierPayment, voidBill } from "@/modules/purchasing/bill.service";
import { createPurchaseOrder, placePurchaseOrder, receivePurchaseOrder, saveSupplier } from "@/modules/purchasing/purchasing.service";
import {
  METRICS,
  OPERATIONAL_NOTICE,
  REPORT_FILTERS,
  REPORT_KEYS,
  reportDefinition,
  type MetricKey,
  type ReportFilterKey,
  type ReportKey,
  type ReportResult,
} from "@/modules/reports/report-definitions";
import { parseReportFilters, PRESETS, PRODUCT_GROUPS, SOURCES, type RawParams, type ReportFilters } from "@/modules/reports/report-filters";
import { exportReportCsv, getReportFilterOptions, openReports, runReport } from "@/modules/reports/report.service";
import { saveShippingZone } from "@/modules/settings/commerce.service";
import { ensureDefaultCourierProviders } from "@/modules/shipments/providers";
import { recordCourierCharge } from "@/modules/shipments/remittance.service";
import { bookShipment } from "@/modules/shipments/shipment.service";
import { createAccount, setAccountStatus } from "@/modules/wholesale/account.service";
import { recordAdjustment } from "@/modules/wholesale/credit.service";
import { seedCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

let businessId: string;
let owner: StaffActor;
let finance: StaffActor;
let accountant: StaffActor;
let crm: StaffActor;
/** finance_officer limited to assigned records (S5.4). */
let assignedFinance: StaffActor;

// Filled in as the suite runs.
let orderA: { id: string; number: string; totalMinor: number };
let orderB: { id: string; number: string; totalMinor: number };
let rentId: string;
let rentExpenseId: string;
let receiptCostMinor: number;
let secondWarehouseId: string;
let dhakaId: string;
let ctgId: string;
let dhakaSale: { orderId: string; totalMinor: number; taxMinor: number };
let ctgSale: { orderId: string; totalMinor: number; taxMinor: number };
let cashierDhaka: StaffActor;
let supplierId: string;

const SKU = "SER-HYDRA-30";
const RENT_MINOR = 120_050;
const today = businessToday();
const key = () => randomUUID().replace(/-/g, "");
const variant = () => db.productVariant.findFirstOrThrow({ where: { businessId, sku: SKU } });
const enable = (moduleKey: string) => db.featureFlag.create({ data: { businessId, moduleKey, enabled: true } });
const account = (code: string) => db.accountingAccount.findFirstOrThrow({ where: { businessId, code } });

/** Report filters as the report page builds them from its query string. */
const filtersOf = (raw: RawParams = { period: "all" }, now: Date = new Date()): ReportFilters => parseReportFilters(raw, now);
const all = () => filtersOf({ period: "all" });
const metric = (r: ReportResult, k: MetricKey) => r.metrics.find((m) => m.metric === k)?.value;
/** Zero, or shown without a value. A metric missing from the result (undefined) is not zero. */
const zeroOrNull = (v: number | null | undefined) => v === 0 || v === null;
const without = (actor: StaffActor, ...drop: Permission[]): StaffActor => ({ ...actor, permissions: new Set([...actor.permissions].filter((p) => !drop.includes(p))) });

async function setScope(actor: StaffActor, scope: { assignedOnly?: boolean; warehouseIds?: string[]; locationIds?: string[] }) {
  const staff = await db.staffMember.findFirstOrThrow({ where: { userId: actor.userId } });
  const row = { assignedOnly: scope.assignedOnly ?? false, warehouseIds: scope.warehouseIds ?? [], locationIds: scope.locationIds ?? [] };
  await db.staffScope.upsert({ where: { staffId: staff.id }, create: { staffId: staff.id, ...row }, update: row });
}

async function placedOrder() {
  const cart = await getOrCreateCart(businessId, null, null);
  await setCartQuantity(businessId, cart.id, (await variant()).id, 1, "set");
  const placed = await placeOrder(
    { businessId, cartToken: cart.token, userId: null },
    { name: "Karim Uddin", phone: "01912345678", email: "", district: "dhaka", upazila: "Mirpur", area: "", addressLine: "House 9, Road 4", note: "", paymentMethod: "COD", idempotencyKey: key() },
  );
  return db.order.findUniqueOrThrow({ where: { publicToken: placed.publicToken } });
}

/** A COD order booked with Pathao: SHIPPED, payment COD_COLLECTION_PENDING. */
async function shippedOrder() {
  const o = await placedOrder();
  for (const to of ["CONFIRMED", "PROCESSING", "PACKED"]) await changeOrderStatus(owner, o.id, { to });
  const provider = await db.courierProvider.findFirstOrThrow({ where: { businessId, code: "pathao" } });
  await bookShipment(owner, o.id, { providerId: provider.id, trackingCode: `T-${key().slice(0, 10)}`, codAmount: "", charge: "" });
  return db.order.findUniqueOrThrow({ where: { id: o.id } });
}

/** A cash sale of `quantity` units at the cashier's open till, priced as the sell screen prices it. */
async function tillSale(cashier: StaffActor, quantity: number) {
  const { exact } = await searchPosItems(cashier, SKU);
  if (!exact) throw new Error(`no exact match for ${SKU}`);
  const { pricesIncludeTax } = await getSellSettings(cashier);
  const { weightGrams } = await db.productVariant.findUniqueOrThrow({ where: { id: exact.variantId } });
  const expectedTotalMinor = priceOrder({ lines: [{ key: exact.variantId, unitPriceMinor: exact.unitPriceMinor, quantity, taxRateBasisPoints: exact.taxRateBasisPoints, weightGrams }], pricesIncludeTax, coupon: null, zone: null, paymentMethod: null }).totalMinor;
  const sale = await completeSale(cashier, { items: [{ variantId: exact.variantId, quantity }], tendered: String(Math.ceil(expectedTotalMinor / 100) + 100), expectedTotalMinor, idempotencyKey: key() });
  const order = await db.order.findUniqueOrThrow({ where: { id: sale.orderId } });
  return { orderId: order.id, totalMinor: order.totalMinor, taxMinor: order.taxMinor };
}

const sumMinor = (rows: readonly { amountMinor: number }[]) => rows.reduce((n, r) => n + r.amountMinor, 0);
const ledgerRow = (report: LedgerTable, label: string) => report.rows.find((r) => r.cells.some((c) => c === label));

beforeAll(async () => {
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  finance = await createStaffActor(businessId, "finance_officer");
  accountant = await createStaffActor(businessId, "accountant");
  crm = await createStaffActor(businessId, "crm_agent");
  assignedFinance = await createStaffActor(businessId, "finance_officer");
  await setScope(assignedFinance, { assignedOnly: true });
  await seedCatalog(owner);
  await saveShippingZone(owner, null, { name: "Inside Dhaka", districts: ["dhaka"], baseFee: "60", includedWeightGrams: 1000, extraPerKg: "20", estimate: "1–2 days" });
  await adjustStock(owner, { variantId: (await variant()).id, quantity: 100, reason: "OPENING_BALANCE" });
  await ensureDefaultCourierProviders(db, businessId);
});

// ---------------------------------------------------------------------------
// P13.1 COD register
// ---------------------------------------------------------------------------

describe("COD register (P13.1)", () => {
  it("records collection after shipping and remittance after collection, once each", async () => {
    const a = await shippedOrder();
    const b = await shippedOrder();
    const unshipped = await placedOrder();
    orderA = { id: a.id, number: a.number, totalMinor: a.totalMinor };
    orderB = { id: b.id, number: b.number, totalMinor: b.totalMinor };
    await expect(recordPaymentOperation(finance, unshipped.id, { op: "collect" })).rejects.toMatchObject({ code: "INVALID_PAYMENT_CHANGE" });
    await expect(recordPaymentOperation(finance, a.id, { op: "remit" })).rejects.toMatchObject({ code: "INVALID_PAYMENT_CHANGE" });
    await expect(recordPaymentOperation(crm, a.id, { op: "collect" })).rejects.toBeInstanceOf(ForbiddenError);
    await recordPaymentOperation(finance, a.id, { op: "collect", reference: "Rider cash" });
    await recordPaymentOperation(finance, a.id, { op: "remit", reference: "Deposit slip 7" });
    await expect(recordPaymentOperation(finance, a.id, { op: "remit" })).rejects.toMatchObject({ code: "INVALID_PAYMENT_CHANGE" });
    expect(await db.payment.findFirstOrThrow({ where: { orderId: a.id } })).toMatchObject({ status: "REMITTED", amountMinor: a.totalMinor });
    expect((await db.payment.findFirstOrThrow({ where: { orderId: b.id } })).status).toBe("COD_COLLECTION_PENDING");
    expect(await db.auditLog.count({ where: { action: { in: ["payment.collect", "payment.remit"] } } })).toBe(2);
  });

  it("lists COD settled in the period with totals, and nothing for an earlier period", async () => {
    const period = all().period;
    const settled = await getSettlements(finance, period, {});
    expect(settled).toMatchObject({ assignedOnly: false, statementsHidden: false });
    expect(settled.payments.rows.map((p) => p.order.id)).toEqual([orderA.id]);
    expect(settled.totals).toMatchObject({ collectedMinor: orderA.totalMinor, remittedMinor: orderA.totalMinor, receivedMinor: 0 });
    expect(settled.remittances.total).toBe(0);
    const old = await getSettlements(finance, filtersOf({ from: "2001-01-01", to: "2001-01-31" }).period, {});
    expect(old.payments.total).toBe(0);
    expect(old.totals.collectedMinor).toBe(0);
    await expect(getSettlements(crm, period, {})).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("limits the register to assigned orders and hides courier statements from such staff", async () => {
    const period = all().period;
    expect(await getSettlements(assignedFinance, period, {})).toMatchObject({ assignedOnly: true, statementsHidden: true, payments: { total: 0 } });
    await db.orderAssignment.create({ data: { orderId: orderA.id, assigneeId: assignedFinance.userId } });
    const mine = await getSettlements(assignedFinance, period, {});
    expect(mine.payments.rows.map((p) => p.order.id)).toEqual([orderA.id]);
    expect(mine.remittances.rows).toEqual([]);
    await expect(exportFinanceCsv(assignedFinance, "remittances", { period })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    expect((await exportFinanceCsv(assignedFinance, "cod-payments", { period }))!.rowCount).toBe(1);
  });

  it("exports the register only with reports.export, and audits the export", async () => {
    const period = all().period;
    const before = await db.auditLog.count({ where: { action: "finance.exported" } });
    const file = await exportFinanceCsv(finance, "cod-payments", { period });
    expect(file!.rowCount).toBe(1);
    expect(file!.csv).toContain(orderA.number);
    await expect(exportFinanceCsv(without(finance, "reports.export"), "cod-payments", { period })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.auditLog.count({ where: { action: "finance.exported" } })).toBe(before + 1);
  });

  it("records a courier charge once per form", async () => {
    const shipment = await db.shipment.findFirstOrThrow({ where: { orderId: orderA.id } });
    const form = { kind: "DELIVERY", amount: "50", note: "Delivery charge", idempotencyKey: key() };
    expect(await recordCourierCharge(finance, shipment.id, form)).toEqual({ duplicate: false });
    expect(await recordCourierCharge(finance, shipment.id, form)).toEqual({ duplicate: true });
    await expect(recordCourierCharge(finance, shipment.id, { ...form, amount: "0", idempotencyKey: key() })).rejects.toBeInstanceOf(ValidationError);
    expect(await db.courierCharge.count({ where: { shipmentId: shipment.id } })).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// P13.1 expenses
// ---------------------------------------------------------------------------

describe("expense register (P13.1)", () => {
  it("keeps category names unique regardless of case and spaces, and needs finance.manage", async () => {
    rentId = (await saveExpenseCategory(finance, null, { name: "Rent" })).id;
    await expect(saveExpenseCategory(finance, null, { name: "  rent " })).rejects.toBeInstanceOf(ValidationError);
    await saveExpenseCategory(finance, null, { name: "Utilities" });
    await expect(saveExpenseCategory(accountant, null, { name: "Travel" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveExpenseCategory(crm, null, { name: "Travel" })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.expenseCategory.count({ where: { businessId } })).toBe(2);
  });

  it("records an expense once with a number and refuses bad amounts, future dates and inactive categories", async () => {
    const input = { categoryId: rentId, amount: "1200.50", method: "CASH", spentOn: today, payee: "Landlord" };
    const saved = await recordExpense(finance, input);
    rentExpenseId = saved.id;
    expect(saved.number).toMatch(/^EXP-/);
    expect(await db.expense.findUniqueOrThrow({ where: { id: saved.id } })).toMatchObject({ amountMinor: RENT_MINOR, method: "CASH", voidedAt: null, recordedById: finance.userId });
    // The same form sent twice within half a minute is one expense.
    await expect(recordExpense(finance, input)).rejects.toBeInstanceOf(ConflictError);
    await expect(recordExpense(finance, { ...input, amount: "0" })).rejects.toMatchObject({ fieldErrors: { amount: expect.any(String) } });
    await expect(recordExpense(finance, { ...input, amount: "twelve" })).rejects.toBeInstanceOf(ValidationError);
    await expect(recordExpense(finance, { ...input, amount: "10", spentOn: addDays(today, 1) })).rejects.toMatchObject({ fieldErrors: { spentOn: expect.any(String) } });
    await expect(recordExpense(finance, { ...input, amount: "10", method: "CARD" })).rejects.toThrow();
    const utilities = await db.expenseCategory.findFirstOrThrow({ where: { businessId, name: "Utilities" } });
    await setExpenseCategoryActive(finance, utilities.id, false);
    await expect(setExpenseCategoryActive(finance, utilities.id, false)).rejects.toBeInstanceOf(ConflictError);
    await expect(recordExpense(finance, { ...input, categoryId: utilities.id, amount: "10" })).rejects.toMatchObject({ fieldErrors: { categoryId: expect.any(String) } });
    await expect(recordExpense(assignedFinance, { ...input, amount: "11" })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    expect(await db.expense.count({ where: { businessId } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "expense.recorded" } })).toBe(1);
  });

  it("voids an expense once, keeps its row and number, and leaves it out of the totals", async () => {
    const wrong = await recordExpense(finance, { categoryId: rentId, amount: "300", method: "BANK", spentOn: today, reference: "TRX-1" });
    await expect(voidExpense(finance, wrong.id, { reason: "x" })).rejects.toThrow();
    await voidExpense(finance, wrong.id, { reason: "Entered twice" });
    await expect(voidExpense(finance, wrong.id, { reason: "Entered twice" })).rejects.toBeInstanceOf(ConflictError);
    expect(await db.expense.findUniqueOrThrow({ where: { id: wrong.id } })).toMatchObject({ number: wrong.number, voidReason: "Entered twice", voidedById: finance.userId });
    const listed = (await listExpenses(finance, { period: all().period }))!;
    expect(listed).toMatchObject({ total: 2, activeCount: 1, activeTotalMinor: RENT_MINOR });
    expect((await listExpenses(finance, { period: all().period, state: "voided" }))!.rows.map((r) => r.id)).toEqual([wrong.id]);
    await expect(listExpenses(assignedFinance, { period: all().period })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    const file = (await exportFinanceCsv(finance, "expenses", { period: all().period }))!;
    expect(file.rowCount).toBe(2);
    expect(file.csv).toContain(wrong.number);
  });
});

// ---------------------------------------------------------------------------
// P13.1 purchase cost register
// ---------------------------------------------------------------------------

describe("purchase cost register (P13.1)", () => {
  it("values goods received at quantity × unit cost, dated by receipt", async () => {
    const supplier = await saveSupplier(owner, null, { name: "Cost supplier", isActive: true });
    supplierId = supplier.id;
    const po = await createPurchaseOrder(owner, { supplierId: supplier.id, items: [{ variantId: (await variant()).id, quantity: 10, unitCost: "50" }] });
    await placePurchaseOrder(owner, po.id);
    const item = await db.purchaseOrderItem.findFirstOrThrow({ where: { purchaseOrderId: po.id } });
    await receivePurchaseOrder(owner, po.id, { lines: [{ itemId: item.id, quantity: 10 }] });
    const receipts = await db.goodsReceipt.findMany({ where: { businessId }, include: { items: { select: { quantity: true, unitCostMinor: true } } } });
    receiptCostMinor = receipts.flatMap((r) => r.items).reduce((n, i) => n + i.quantity * i.unitCostMinor, 0);
    expect(receiptCostMinor).toBe(10 * 5_000);
    const costs = await getPurchaseCosts(finance, all().period);
    expect(costs).toMatchObject({ total: 1, units: 10, costMinor: receiptCostMinor });
    expect(costs.rows[0]).toMatchObject({ units: 10, costMinor: receiptCostMinor, purchaseOrder: { id: po.id, supplier: { name: "Cost supplier" } } });
    expect((await getPurchaseCosts(finance, filtersOf({ from: "2001-01-01", to: "2001-01-31" }).period)).costMinor).toBe(0);
    expect((await exportFinanceCsv(finance, "purchases", { period: all().period }))!.rowCount).toBe(1);
  });

  it("covers only the warehouses of warehouse-limited staff and is closed to assigned-only staff", async () => {
    secondWarehouseId = (await db.warehouse.create({ data: { businessId, code: "WH-2", name: "Second", isDefault: false } })).id;
    const limited = await createStaffActor(businessId, "finance_officer");
    await setScope(limited, { warehouseIds: [secondWarehouseId] });
    expect(await getPurchaseCosts(limited, all().period)).toMatchObject({ total: 0, costMinor: 0, units: 0, rows: [] });
    await expect(getPurchaseCosts(assignedFinance, all().period)).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await expect(exportFinanceCsv(assignedFinance, "purchases", { period: all().period })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await expect(getPurchaseCosts(crm, all().period)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

// ---------------------------------------------------------------------------
// P13.1 finance metrics
// ---------------------------------------------------------------------------

describe("operational finance figures (P13.1)", () => {
  it("states COD, purchases, courier charges and expenses exactly as recorded", async () => {
    const r = await runReport(finance, "finance", all());
    const cod = (statuses: ("COD_COLLECTED" | "REMITTED" | "COD_COLLECTION_PENDING")[]) => db.payment.findMany({ where: { method: "COD", status: { in: statuses }, order: { businessId } }, select: { amountMinor: true } });
    const expected = {
      codCollected: sumMinor(await cod(["COD_COLLECTED", "REMITTED"])),
      codRemitted: sumMinor(await cod(["REMITTED"])),
      codOutstanding: sumMinor(await cod(["COD_COLLECTION_PENDING", "COD_COLLECTED"])),
      purchases: receiptCostMinor,
      courierCharges: sumMinor(await db.courierCharge.findMany({ where: { voidedAt: null, shipment: { businessId } }, select: { amountMinor: true } })),
      expenses: sumMinor(await db.expense.findMany({ where: { businessId, voidedAt: null }, select: { amountMinor: true } })),
      returns: 0,
      refundsPaid: 0,
    } satisfies Partial<Record<MetricKey, number>>;
    expect(expected).toMatchObject({ codCollected: orderA.totalMinor, codRemitted: orderA.totalMinor, codOutstanding: orderB.totalMinor, courierCharges: 5_000, expenses: RENT_MINOR });
    for (const [k, v] of Object.entries(expected)) expect(metric(r, k as MetricKey), k).toBe(v);
    expect(r.notes).toContain(OPERATIONAL_NOTICE);
    const table = (k: string) => r.tables.find((t) => t.key === k)!;
    expect(table("suppliers").rows).toEqual([expect.objectContaining({ cells: { name: "Cost supplier", units: 10, amount: receiptCostMinor } })]);
    expect(table("expenses").rows).toEqual([expect.objectContaining({ key: rentId, cells: { name: "Rent", entries: 1, amount: RENT_MINOR } })]);
    expect(table("outstanding").total).toMatchObject({ payments: 1, amount: orderB.totalMinor });
    expect(table("months").total).toMatchObject({ collected: orderA.totalMinor, remitted: orderA.totalMinor, purchases: receiptCostMinor, expenses: RENT_MINOR });
  });

  it("dates movements by the period but COD outstanding as of now", async () => {
    const r = await runReport(finance, "finance", filtersOf({ from: "2001-01-01", to: "2001-01-31" }));
    for (const k of ["codCollected", "codRemitted", "purchases", "courierCharges", "expenses"] as const) expect(metric(r, k), k).toBe(0);
    expect(metric(r, "codOutstanding")).toBe(orderB.totalMinor);
  });

  it("hides business-wide figures from staff limited to assigned records", async () => {
    const r = await runReport(assignedFinance, "finance", all());
    expect(r.metrics.map((m) => m.metric)).not.toEqual(expect.arrayContaining(["purchases"]));
    expect(r.metrics.map((m) => m.metric)).not.toEqual(expect.arrayContaining(["expenses"]));
    expect(metric(r, "codCollected")).toBe(orderA.totalMinor);
    expect(metric(r, "codOutstanding")).toBe(0);
    expect(r.notes).toContain(BUSINESS_WIDE_HIDDEN);
    expect(r.tables.map((t) => t.key).sort()).toEqual(["months", "outstanding"]);
    expect(r.tables.find((t) => t.key === "months")!.columns.map((c) => c.key)).not.toEqual(expect.arrayContaining(["purchases"]));
  });

  it("exports the summary with every definition only with reports.export, and audits it", async () => {
    const before = await db.auditLog.count({ where: { action: "report.exported" } });
    const summary = await exportReportCsv(finance, "finance", all(), "summary");
    expect(summary.rowCount).toBe(reportDefinition("finance").metrics.length);
    for (const k of reportDefinition("finance").metrics) expect(summary.csv).toContain(METRICS[k].label);
    expect(summary.csv).toContain("Operational records only");
    await expect(exportReportCsv(without(finance, "reports.export"), "finance", all(), "summary")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(exportReportCsv(finance, "finance", all(), "no-such-table")).rejects.toBeInstanceOf(NotFoundError);
    expect(await db.auditLog.count({ where: { action: "report.exported" } })).toBe(before + 1);
  });
});

// ---------------------------------------------------------------------------
// P13.5 branches (operational side; the ledger side is after the ledger)
// ---------------------------------------------------------------------------

describe("branch reporting (P13.5)", () => {
  it("ignores a branch filter while POS is off", async () => {
    const plain = await runReport(owner, "sales", all());
    expect(metric(plain, "orders")).toBe(3);
    expect(metric(await runReport(owner, "sales", { ...all(), branchId: "no-such-branch" }), "orders")).toBe(3);
    expect((await getReportFilterOptions(owner, "sales")).branches).toEqual([]);
  });

  it("splits till sales by branch, for the sales report's branch, source and agent filters", async () => {
    await enable("pos");
    const mainWarehouseId = (await db.warehouse.findFirstOrThrow({ where: { businessId, code: "MAIN" } })).id;
    dhakaId = (await saveLocation(owner, null, { code: "DHK-1", name: "Dhaka shop", warehouseId: mainWarehouseId, isActive: true })).id;
    ctgId = (await saveLocation(owner, null, { code: "CTG-1", name: "Chattogram shop", warehouseId: mainWarehouseId, isActive: true })).id;
    const tillDhaka = await saveRegister(owner, null, { locationId: dhakaId, code: "TILL-1", name: "Till 1", isActive: true });
    const tillCtg = await saveRegister(owner, null, { locationId: ctgId, code: "TILL-2", name: "Till 2", isActive: true });
    cashierDhaka = await createStaffActor(businessId, "pos_cashier");
    const cashierCtg = await createStaffActor(businessId, "pos_cashier");
    await openShift(cashierDhaka, { registerId: tillDhaka.id, openingFloat: "1000" });
    await openShift(cashierCtg, { registerId: tillCtg.id, openingFloat: "1000" });
    dhakaSale = await tillSale(cashierDhaka, 1);
    ctgSale = await tillSale(cashierCtg, 2);

    const orders = async (f: Partial<ReportFilters>) => metric(await runReport(owner, "sales", { ...all(), ...f }), "orders");
    expect(await orders({})).toBe(5);
    expect(await orders({ branchId: dhakaId })).toBe(1);
    expect(await orders({ branchId: ctgId })).toBe(1);
    expect(await orders({ branchId: "no-such-branch" })).toBe(0);
    expect(await orders({ source: "POS" })).toBe(2);
    expect(await orders({ source: "WEBSITE" })).toBe(3);
    // The agent is whoever entered the order: web orders have none, till sales their cashier.
    expect(await orders({ agentId: cashierDhaka.userId })).toBe(1);
    expect(await orders({ agentId: owner.userId })).toBe(0);
    const value = async (f: Partial<ReportFilters>) => metric(await runReport(owner, "sales", { ...all(), ...f }), "orderValue");
    expect(await value({ branchId: dhakaId })).toBe(dhakaSale.totalMinor);
    expect(await value({ branchId: ctgId })).toBe(ctgSale.totalMinor);
    expect((await getReportFilterOptions(owner, "sales")).branches.map((b) => b.id).sort()).toEqual([dhakaId, ctgId].sort());
  });

  it("shows branch-limited staff only their branch in the POS report and its filter", async () => {
    const limited = await createStaffActor(businessId, "store_admin");
    await setScope(limited, { locationIds: [ctgId] });
    const mine = await runReport(limited, "pos", all());
    expect(metric(mine, "tillReceipts")).toBe(1);
    expect(metric(mine, "tillSales")).toBe(ctgSale.totalMinor);
    expect(mine.tables.find((t) => t.key === "locations")!.rows.map((r) => r.key)).toEqual([ctgId]);
    // Asking for another branch does not widen the scope.
    expect(metric(await runReport(limited, "pos", { ...all(), branchId: dhakaId }), "tillReceipts")).toBe(0);
    expect((await getReportFilterOptions(limited, "pos")).branches.map((b) => b.id)).toEqual([ctgId]);
    const everyone = await runReport(owner, "pos", all());
    expect(metric(everyone, "tillReceipts")).toBe(2);
    expect(metric(everyone, "tillSales")).toBe(dhakaSale.totalMinor + ctgSale.totalMinor);
    expect(metric(await runReport(owner, "pos", { ...all(), branchId: dhakaId }), "tillSales")).toBe(dhakaSale.totalMinor);
  });

  it("records expenses for a branch and shows branch-limited finance staff only theirs", async () => {
    const limited = await createStaffActor(businessId, "finance_officer");
    await setScope(limited, { locationIds: [ctgId] });
    await recordExpense(finance, { categoryId: rentId, amount: "700", method: "CASH", spentOn: today, locationId: dhakaId });
    await expect(recordExpense(limited, { categoryId: rentId, amount: "450", method: "CASH", spentOn: today })).rejects.toMatchObject({ fieldErrors: { locationId: expect.any(String) } });
    await expect(recordExpense(limited, { categoryId: rentId, amount: "450", method: "CASH", spentOn: today, locationId: dhakaId })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await recordExpense(limited, { categoryId: rentId, amount: "450", method: "CASH", spentOn: today, locationId: ctgId });

    const theirs = (await listExpenses(limited, { period: all().period }))!;
    expect(theirs.rows.map((r) => r.branch)).toEqual(["Chattogram shop"]);
    expect(theirs.activeTotalMinor).toBe(45_000);
    // Choosing another branch shows nothing rather than that branch.
    expect((await listExpenses(limited, { period: all().period, locationId: dhakaId }))!.total).toBe(0);
    expect((await listExpenses(owner, { period: all().period, locationId: dhakaId }))!.activeTotalMinor).toBe(70_000);
    expect(metric(await runReport(limited, "finance", all()), "expenses")).toBe(45_000);
    expect(metric(await runReport(owner, "finance", all()), "expenses")).toBe(RENT_MINOR + 70_000 + 45_000);
    expect((await exportFinanceCsv(limited, "expenses", { period: all().period }))!.rowCount).toBe(1);
  });

  it("closes purchases, courier statements and the ledger to branch-limited staff (D-077)", async () => {
    const limited = await createStaffActor(businessId, "finance_officer");
    await setScope(limited, { locationIds: [ctgId] });
    await expect(getPurchaseCosts(limited, all().period)).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await expect(exportFinanceCsv(limited, "remittances", { period: all().period })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    expect((await getSettlements(limited, all().period, {})).statementsHidden).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// P13.2 general ledger
// ---------------------------------------------------------------------------

describe("general ledger (P13.2)", () => {
  let bankId: string;
  let equityId: string;
  let depositId: string;

  const lines = (debitAccount: string, creditAccount: string, debit: string, credit = debit) => [
    { accountId: debitAccount, debit, credit: "", memo: "" },
    { accountId: creditAccount, debit: "", credit, memo: "" },
  ];

  it("is closed while the accounts module is off", async () => {
    await expect(listAccounts(accountant)).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(createStandardAccounts(accountant)).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await enable("accounts");
  });

  it("creates the standard chart and its posting rules once", async () => {
    await expect(createStandardAccounts(finance)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await createStandardAccounts(accountant)).toEqual({ count: STANDARD_ACCOUNTS.length });
    await expect(createStandardAccounts(accountant)).rejects.toBeInstanceOf(ConflictError);
    expect((await listMappings(accountant)).missing).toEqual([]);
    expect((await chartOfAccounts(accountant)).map((a) => a.code)).toEqual(expect.arrayContaining(STANDARD_ACCOUNTS.map((a) => a.code)));
    bankId = (await account("1010")).id;
    equityId = (await account("3000")).id;
    await expect(listAccounts(assignedFinance)).rejects.toBeInstanceOf(ForbiddenError);
    const limited = await createStaffActor(businessId, "accountant");
    await setScope(limited, { locationIds: [ctgId] });
    await expect(listAccounts(limited)).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
  });

  it("keeps the chart consistent: unique codes, same-type parents, mapped accounts stay active and typed", async () => {
    const cash = await account("1000");
    await expect(saveAccount(accountant, null, { code: "1010", name: "Second bank", type: "ASSET" })).rejects.toMatchObject({ fieldErrors: { code: expect.any(String) } });
    await expect(saveAccount(accountant, null, { code: "1001", name: "Petty cash", type: "ASSET", parentId: equityId })).rejects.toMatchObject({ fieldErrors: { parentId: expect.any(String) } });
    const petty = await saveAccount(accountant, null, { code: "1001", name: "Petty cash", type: "ASSET", parentId: cash.id });
    expect((await chartOfAccounts(accountant)).find((a) => a.id === petty.id)).toMatchObject({ depth: 1, parentId: cash.id });
    await expect(saveAccount(accountant, cash.id, { code: "1000", name: "Cash", type: "ASSET", isActive: false })).rejects.toMatchObject({ fieldErrors: { isActive: expect.any(String) } });
    await expect(saveAccount(accountant, cash.id, { code: "1000", name: "Cash", type: "EXPENSE" })).rejects.toMatchObject({ fieldErrors: { type: expect.any(String) } });
    await expect(saveAccount(finance, null, { code: "9999", name: "No permission", type: "ASSET" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("refuses unbalanced and one-sided entries, in the service and in the database", async () => {
    await expect(createDraft(accountant, { entryDate: today, memo: "Unbalanced", lines: lines(bankId, equityId, "500", "400") })).rejects.toMatchObject({ fieldErrors: { lines: expect.stringMatching(/must be equal/) } });
    await expect(createDraft(accountant, { entryDate: today, memo: "Both sides", lines: [{ accountId: bankId, debit: "5", credit: "5" }, { accountId: equityId, credit: "5" }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(createDraft(accountant, { entryDate: today, memo: "One line", lines: [{ accountId: bankId, debit: "5" }] })).rejects.toThrow();
    await expect(createDraft(accountant, { entryDate: today, memo: "Unknown account", lines: lines("no-such-account", equityId, "5") })).rejects.toBeInstanceOf(ValidationError);
    const draft = await createDraft(accountant, { entryDate: today, memo: "Tampered", lines: lines(bankId, equityId, "5") });
    const debitLine = await db.journalLine.findFirstOrThrow({ where: { entryId: draft.id, debitMinor: { gt: 0n } } });
    await db.journalLine.update({ where: { id: debitLine.id }, data: { debitMinor: 600n } });
    await expect(postEntry(accountant, draft.id)).rejects.toBeInstanceOf(ValidationError);
    await expect(db.journalEntry.update({ where: { id: draft.id }, data: { status: "POSTED", postedAt: new Date() } })).rejects.toThrow(/not balanced/);
    await expect(db.journalEntry.create({ data: { businessId, number: "JE-FORGED", entryDate: new Date(`${today}T00:00:00Z`), memo: "Forged", status: "POSTED" } })).rejects.toThrow(/created as DRAFT/);
    await deleteDraft(accountant, draft.id);
    expect(await db.journalEntry.count({ where: { businessId } })).toBe(0);
  });

  it("posts a balanced entry once, with accounting.post, and never changes it afterwards", async () => {
    const draft = await createDraft(accountant, { entryDate: today, memo: "Owner deposit", lines: lines(bankId, equityId, "500") });
    depositId = draft.id;
    await expect(postEntry(finance, draft.id)).rejects.toBeInstanceOf(ForbiddenError);
    await postEntry(accountant, draft.id);
    expect(await getEntry(accountant, draft.id)).toMatchObject({ status: "POSTED", totalMinor: 50_000n, postedById: accountant.userId, canReverse: true });
    await expect(postEntry(accountant, draft.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(updateDraft(accountant, draft.id, { entryDate: today, memo: "Changed", lines: lines(bankId, equityId, "600") })).rejects.toBeInstanceOf(ConflictError);
    await expect(deleteDraft(accountant, draft.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(db.journalEntry.update({ where: { id: draft.id }, data: { memo: "Rewritten" } })).rejects.toThrow(/can no longer change/);
    await expect(db.journalLine.updateMany({ where: { entryId: draft.id }, data: { memo: "Rewritten" } })).rejects.toThrow(/can no longer change/);
    expect(await db.auditLog.count({ where: { action: "journal_entry.posted", entityId: draft.id } })).toBe(1);
  });

  it("closes a period only without drafts, refuses entries in it, and reopens it with a reason", async () => {
    const period = await createPeriod(accountant, { name: "January 2025", startsOn: "2025-01-01", endsOn: "2025-01-31" });
    await expect(createPeriod(accountant, { name: "Overlap", startsOn: "2025-01-15", endsOn: "2025-02-15" })).rejects.toBeInstanceOf(ValidationError);
    const old = await createDraft(accountant, { entryDate: "2025-01-15", memo: "January deposit", lines: lines(bankId, equityId, "10") });
    await expect(closePeriod(accountant, period.id)).rejects.toMatchObject({ code: "PERIOD_HAS_DRAFTS" });
    expect((await db.fiscalPeriod.findUniqueOrThrow({ where: { id: period.id } })).status).toBe("OPEN");
    await postEntry(accountant, old.id);
    await expect(closePeriod(finance, period.id)).rejects.toBeInstanceOf(ForbiddenError);
    await closePeriod(accountant, period.id);
    await expect(closePeriod(accountant, period.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(createDraft(accountant, { entryDate: "2025-01-20", memo: "Late entry", lines: lines(bankId, equityId, "1") })).rejects.toMatchObject({ code: "PERIOD_CLOSED" });
    // A posted entry of a closed period is corrected by a reversal dated in an open period, never inside the closed one.
    await expect(reverseEntry(accountant, old.id, { entryDate: "2025-01-31", reason: "Wrong account" })).rejects.toMatchObject({ code: "PERIOD_CLOSED" });
    await reverseEntry(accountant, old.id, { entryDate: today, reason: "Wrong account" });
    await expect(reverseEntry(accountant, old.id, { entryDate: today, reason: "Again" })).rejects.toBeInstanceOf(ConflictError);
    await expect(reopenPeriod(accountant, period.id, { reason: "No" })).rejects.toThrow();
    await reopenPeriod(accountant, period.id, { reason: "Bank fee was missed" });
    const late = await createDraft(accountant, { entryDate: "2025-01-20", memo: "Late entry", lines: lines(bankId, equityId, "1") });
    await deleteDraft(accountant, late.id);
    expect(await db.auditLog.count({ where: { action: { in: ["fiscal_period.closed", "fiscal_period.reopened"] }, entityId: period.id } })).toBe(2);
  });

  it("posts documents automatically from their records, once each", async () => {
    const receipt = await db.goodsReceipt.findFirstOrThrow({ where: { businessId } });
    const keys = [`Expense:${rentExpenseId}`, `GoodsReceipt:${receipt.id}`, `OrderSale:${dhakaSale.orderId}`, `OrderSale:${ctgSale.orderId}`];
    await expect(postDocuments(finance, { keys })).rejects.toBeInstanceOf(ForbiddenError);
    const first = await postDocuments(accountant, { keys });
    expect(first.skipped).toEqual([]);
    expect(first.posted).toHaveLength(4);
    const again = await postDocuments(accountant, { keys });
    expect(again.posted).toEqual([]);
    expect(again.skipped).toHaveLength(4);
    expect((await postDocuments(accountant, { keys: ["Nonsense:1"] })).skipped).toEqual([expect.objectContaining({ label: "Unknown document" })]);

    const entryOf = (sourceType: string, sourceId: string) => db.journalEntry.findFirstOrThrow({ where: { businessId, sourceType, sourceId }, include: { journalLines: true } });
    const pairs = (e: Awaited<ReturnType<typeof entryOf>>) => e.journalLines.map((l) => [l.accountId, l.debitMinor, l.creditMinor]);
    const [opex, cash, inventory, payable, sales, vat] = await Promise.all(["6000", "1000", "1300", "2000", "4000", "2100"].map(account));
    expect(pairs(await entryOf("Expense", rentExpenseId))).toEqual(expect.arrayContaining([[opex!.id, BigInt(RENT_MINOR), 0n], [cash!.id, 0n, BigInt(RENT_MINOR)]]));
    expect(pairs(await entryOf("GoodsReceipt", receipt.id))).toEqual(expect.arrayContaining([[inventory!.id, BigInt(receiptCostMinor), 0n], [payable!.id, 0n, BigInt(receiptCostMinor)]]));
    const sale = await entryOf("OrderSale", dhakaSale.orderId);
    expect(sale.status).toBe("POSTED");
    expect(pairs(sale)).toEqual(expect.arrayContaining([[cash!.id, BigInt(dhakaSale.totalMinor), 0n], [sales!.id, 0n, BigInt(dhakaSale.totalMinor - dhakaSale.taxMinor)]]));
    // VAT is credited exactly when the sale carried tax (zero lines are dropped by the posting rules).
    if (dhakaSale.taxMinor > 0) expect(pairs(sale)).toEqual(expect.arrayContaining([[vat!.id, 0n, BigInt(dhakaSale.taxMinor)]]));
    else expect(pairs(sale).filter(([accountId]) => accountId === vat!.id)).toEqual([]);
  });

  it("balances: trial balance, balance sheet and profit and loss agree with what was posted", async () => {
    const range = { from: "2000-01-01", to: today };
    const tb = await buildReport(accountant, "trial-balance", range);
    expect(tb.warning).toBeNull();
    const tbTotal = tb.rows.find((r) => r.kind === "total")!;
    expect(tbTotal.cells[4]).toBe(tbTotal.cells[5]);
    expect((await buildReport(accountant, "balance-sheet", range)).warning).toBeNull();
    const pl = await buildReport(accountant, "profit-and-loss", range);
    const income = BigInt(dhakaSale.totalMinor - dhakaSale.taxMinor + ctgSale.totalMinor - ctgSale.taxMinor);
    const net = pl.rows.find((r) => r.kind === "total" && typeof r.cells[1] === "string" && r.cells[1].startsWith("Net result"))!;
    expect(net.cells[2]).toBe(income - BigInt(RENT_MINOR));
    // The bank account holds the deposit only: the January entry and its reversal cancel out.
    const gl = await buildReport(accountant, "general-ledger", { ...range, accountId: bankId });
    expect(gl.rows.at(-1)!.cells[5]).toBe(50_000n);
  });

  it("builds every ledger report with one cell per column, and exports CSV only with reports.export", async () => {
    for (const k of Object.keys(LEDGER_REPORTS) as LedgerReportKey[]) {
      const report = await buildReport(accountant, k, { from: "2000-01-01", to: today, accountId: bankId });
      expect(report.key).toBe(k);
      for (const row of report.rows) expect(row.cells, `${k} row`).toHaveLength(report.columns.length);
    }
    await expect(buildReport(accountant, "general-ledger", { from: "2000-01-01", to: today })).rejects.toBeInstanceOf(ValidationError);
    await expect(buildReport(accountant, "trial-balance", { from: today, to: "2000-01-01" })).rejects.toBeInstanceOf(ValidationError);
    const before = await db.auditLog.count({ where: { action: "accounting_report.exported" } });
    expect(await exportLedgerCsv(accountant, "trial-balance", { from: "2000-01-01", to: today })).toContain("Total");
    await expect(exportLedgerCsv(without(accountant, "reports.export"), "trial-balance", { from: "2000-01-01", to: today })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.auditLog.count({ where: { action: "accounting_report.exported" } })).toBe(before + 1);
  });

  // ---------- Bank statement lines ----------

  it("imports a statement after checking every row, and skips rows imported before", async () => {
    const csv = `date,description,amount,reference\n${today},Cash deposit,500.00,DEP-1\n${today},Bank charge,-75.00,\n`;
    await expect(importStatement(accountant, bankId, "date,amount\n2026-01-01,5\n", { apply: true })).resolves.toMatchObject({ applied: false, issues: [expect.objectContaining({ message: expect.stringContaining("description") })] });
    const bad = await importStatement(accountant, bankId, `date,description,amount\n${today},Deposit,abc\n`, { apply: true });
    expect(bad).toMatchObject({ applied: false, issues: [expect.objectContaining({ line: 2 })] });
    expect(await db.bankStatementLine.count({ where: { businessId } })).toBe(0);
    expect(await importStatement(accountant, bankId, csv, { apply: false })).toMatchObject({ applied: false, rows: 2, newRows: 2, duplicates: 0 });
    expect(await db.bankStatementLine.count({ where: { businessId } })).toBe(0);
    expect(await importStatement(accountant, bankId, csv, { apply: true })).toMatchObject({ applied: true, rows: 2, newRows: 2, duplicates: 0 });
    expect(await importStatement(accountant, bankId, csv, { apply: true })).toMatchObject({ applied: true, newRows: 0, duplicates: 2 });
    await expect(importStatement(accountant, equityId, csv, { apply: true })).rejects.toBeInstanceOf(NotFoundError);
    await expect(importStatement(finance, bankId, csv, { apply: true })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("matches a statement line to one posted ledger line of the same account and amount", async () => {
    const deposit = await db.bankStatementLine.findFirstOrThrow({ where: { businessId, amountMinor: 50_000n } });
    const bankLine = await db.journalLine.findFirstOrThrow({ where: { entryId: depositId, accountId: bankId } });
    const equityLine = await db.journalLine.findFirstOrThrow({ where: { entryId: depositId, accountId: equityId } });
    const january = await db.journalLine.findFirstOrThrow({ where: { accountId: bankId, debitMinor: 1_000n } });
    await expect(matchStatementLine(accountant, { statementLineId: deposit.id, journalLineId: january.id })).rejects.toBeInstanceOf(ValidationError);
    await expect(matchStatementLine(accountant, { statementLineId: deposit.id, journalLineId: equityLine.id })).rejects.toBeInstanceOf(NotFoundError);
    await matchStatementLine(accountant, { statementLineId: deposit.id, journalLineId: bankLine.id });
    await expect(matchStatementLine(accountant, { statementLineId: deposit.id, journalLineId: bankLine.id })).rejects.toBeInstanceOf(ConflictError);
    await expect(reverseEntry(accountant, depositId, { entryDate: today, reason: "Matched" })).rejects.toBeInstanceOf(ConflictError);
    await expect(deleteStatementLine(accountant, deposit.id)).rejects.toBeInstanceOf(ConflictError);
    await unmatchStatementLine(accountant, deposit.id);
    await expect(unmatchStatementLine(accountant, deposit.id)).rejects.toBeInstanceOf(ConflictError);
    await matchStatementLine(accountant, { statementLineId: deposit.id, journalLineId: bankLine.id });

    const rec = await getReconciliation(accountant, bankId, { asOf: today, view: "unmatched" });
    expect(rec.summary).toMatchObject({ ledgerMinor: 50_000n, statementMinor: 42_500n, openBankMinor: -7_500n, openBankCount: 1, openLedgerMinor: 0n, expectedBankMinor: 42_500n });
    expect(rec.lines.map((l) => l.amountMinor)).toEqual([-7_500n]);
    const charge = await db.bankStatementLine.findFirstOrThrow({ where: { businessId, amountMinor: -7_500n } });
    await deleteStatementLine(accountant, charge.id);
    expect(await db.bankStatementLine.count({ where: { businessId } })).toBe(1);
  });

  // ---------- Receivables and payables ----------

  it("ages wholesale receivables by due date", async () => {
    await enable("wholesale");
    const customer = await db.customer.create({ data: { businessId, name: "Dealer customer", phoneE164: "+8801700000099" } });
    const { id } = await createAccount(owner, { customerId: customer.id, companyName: "Aging Dealer", priceListId: "", paymentTermsDays: 0, minOrder: "", creditLimit: "100000", note: "" });
    await setAccountStatus(owner, id, { to: "ACTIVE" });
    await recordAdjustment(owner, id, { direction: "increase", amount: "250", reason: "Opening balance", idempotencyKey: randomUUID() });
    const row = (r: LedgerTable) => r.rows.find((x) => x.cells[0] === "Aging Dealer")!;
    // Columns: account, five age buckets, unused credit, total.
    expect(row(await buildReport(accountant, "ar-aging", { from: today, to: today })).cells).toEqual(["Aging Dealer", 25_000n, 0n, 0n, 0n, 0n, 0n, 25_000n]);
    expect(row(await buildReport(accountant, "ar-aging", { from: today, to: addDays(today, 45) })).cells).toEqual(["Aging Dealer", 0n, 0n, 25_000n, 0n, 0n, 0n, 25_000n]);
  });

  it("ages unpaid supplier bills, less payments, never paying more than the balance", async () => {
    await expect(createBill(accountant, { supplierId, supplierRef: "INV-1", billDate: today, amount: "300" })).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await enable("payables");
    await expect(createBill(accountant, { supplierId, supplierRef: "INV-1", billDate: addDays(today, 1), amount: "300" })).rejects.toMatchObject({ fieldErrors: { billDate: expect.any(String) } });
    await expect(createBill(accountant, { supplierId, supplierRef: "INV-1", billDate: today, dueDate: addDays(today, -1), amount: "300" })).rejects.toMatchObject({ fieldErrors: { dueDate: expect.any(String) } });
    const bill = await createBill(accountant, { supplierId, supplierRef: "INV-1", billDate: addDays(today, -40), dueDate: addDays(today, -35), amount: "300" });
    await expect(createBill(accountant, { supplierId, supplierRef: "INV-1", billDate: today, amount: "5" })).rejects.toMatchObject({ fieldErrors: { supplierRef: expect.any(String) } });
    const voided = await createBill(accountant, { supplierId, supplierRef: "INV-2", billDate: today, amount: "999" });
    await voidBill(accountant, voided.id, { reason: "Duplicate bill" });
    const pay = { amount: "100", method: "BANK", paidOn: today, reference: "", idempotencyKey: key() };
    expect(await recordSupplierPayment(accountant, bill.id, pay)).toEqual({ duplicate: false });
    expect(await recordSupplierPayment(accountant, bill.id, pay)).toEqual({ duplicate: true });
    await expect(recordSupplierPayment(accountant, bill.id, { ...pay, amount: "250", idempotencyKey: key() })).rejects.toBeInstanceOf(ValidationError);
    await expect(voidBill(accountant, bill.id, { reason: "Paid in part" })).rejects.toMatchObject({ code: "BILL_NOT_VOIDABLE" });
    expect(await db.supplierBill.findUniqueOrThrow({ where: { id: bill.id } })).toMatchObject({ status: "PARTIAL", paidMinor: 10_000n });
    expect(await getPayablesAging(accountant)).toMatchObject({ owedMinor: 20_000, overdueMinor: 20_000, openBills: 1 });
    const ap = await buildReport(accountant, "ap-aging", { from: today, to: today });
    // Columns: supplier, open bills, five age buckets, total. 35 days late is "31–60 days".
    expect(ap.rows.find((r) => r.cells[0] === "Cost supplier")!.cells).toEqual(["Cost supplier", "1", 0n, 0n, 20_000n, 0n, 0n, 20_000n]);
    await expect(createBill(finance, { supplierId, supplierRef: "INV-3", billDate: today, amount: "1" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  // ---------- P13.5 on the ledger ----------

  it("splits posted till sales by branch in the branch results, and other entries apart (P13.5)", async () => {
    const report = await buildReport(accountant, "branch-results", { from: today, to: today });
    const dhakaNet = BigInt(dhakaSale.totalMinor - dhakaSale.taxMinor);
    const ctgNet = BigInt(ctgSale.totalMinor - ctgSale.taxMinor);
    expect(ledgerRow(report, "Dhaka shop")!.cells).toEqual(["Dhaka shop", dhakaNet, 0n, dhakaNet]);
    expect(ledgerRow(report, "Chattogram shop")!.cells).toEqual(["Chattogram shop", ctgNet, 0n, ctgNet]);
    expect(report.rows.map((r) => r.cells[0]).slice(0, 2)).toEqual(["Chattogram shop", "Dhaka shop"]);
    expect(ledgerRow(report, "Other entries (not linked to a branch)")!.cells.slice(1)).toEqual([0n, BigInt(RENT_MINOR), -BigInt(RENT_MINOR)]);
    expect(report.rows.at(-1)!).toMatchObject({ kind: "total", cells: ["Total", dhakaNet + ctgNet, BigInt(RENT_MINOR), dhakaNet + ctgNet - BigInt(RENT_MINOR)] });
    const limited = await createStaffActor(businessId, "accountant");
    await setScope(limited, { locationIds: [dhakaId] });
    await expect(buildReport(limited, "branch-results", { from: today, to: today })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
  });
});

// ---------------------------------------------------------------------------
// P15.2 every report definition runs; P15.3 every filter
// ---------------------------------------------------------------------------

/**
 * The figure each report counts things with: zero for a period before any record and for an unknown filter value.
 * A Record over ReportKey, so a new report does not compile until it is given one.
 */
const VOLUME: Record<ReportKey, MetricKey> = {
  sales: "orders",
  products: "unitsSold",
  channels: "orders",
  attribution: "orders",
  inventory: "onHand",
  couriers: "shipments",
  crm: "leads",
  finance: "codCollected",
  pos: "tillReceipts",
  distribution: "wholesaleOrders",
  production: "workOrders",
  trade: "tradeShipments",
};

/** Sales filtered by category or brand reports matching order lines, counted by orders with those items. */
const itemMode = (key: ReportKey, f: ReportFilters) => key === "sales" && Boolean(f.categoryId || f.brandId);
const volume = (key: ReportKey, f: ReportFilters, r: ReportResult) => metric(r, itemMode(key, f) ? "itemOrders" : VOLUME[key]);

/** A value for every filter a report does not offer: the report must ignore all of them. */
const STRAY: Record<ReportFilterKey, string | null> = {
  period: null,
  group: null,
  by: "brand",
  source: "OTHER",
  category: "no-such-id",
  brand: "no-such-id",
  agent: "no-such-id",
  courier: "no-such-id",
  warehouse: "no-such-id",
  branch: "no-such-id",
};

type IdFilter = Exclude<ReportFilterKey, "period" | "group" | "by" | "source">;
const OPTIONS_OF: Record<IdFilter, "categories" | "brands" | "agents" | "couriers" | "warehouses" | "branches"> = {
  category: "categories",
  brand: "brands",
  agent: "agents",
  courier: "couriers",
  warehouse: "warehouses",
  branch: "branches",
};
/** Each record has exactly one of these, so the figures of all values add up to the unfiltered one. */
const PARTITIONS: readonly ReportFilterKey[] = ["courier", "warehouse"];

function expectWellFormed(key: ReportKey, f: ReportFilters, r: ReportResult) {
  const offered = reportDefinition(key).metrics as readonly MetricKey[];
  expect(r.metrics.length, `${key} metrics`).toBeGreaterThan(0);
  for (const m of r.metrics) {
    expect(Object.keys(METRICS), key).toContain(m.metric);
    if (!itemMode(key, f)) expect(offered, `${key} shows ${m.metric}, which its definition does not publish`).toContain(m.metric);
    if (m.value !== null) expect(Number.isFinite(m.value), `${key}.${m.metric}`).toBe(true);
  }
  const tableKeys = r.tables.map((t) => t.key);
  expect(new Set(tableKeys).size, `${key} table keys`).toBe(tableKeys.length);
  for (const t of r.tables) {
    expect(t.columns.length, `${key}/${t.key} columns`).toBeGreaterThan(0);
    const rowKeys = t.rows.map((row) => row.key);
    expect(new Set(rowKeys).size, `${key}/${t.key} row keys`).toBe(rowKeys.length);
  }
  for (const c of r.charts) for (const s of c.series) expect(s.values, `${key} chart ${c.title}`).toHaveLength(c.labels.length);
}

describe("report definitions (P15.2)", () => {
  it("offers module reports only while their module is on", async () => {
    const { keys } = await openReports(owner);
    expect(keys).toEqual(expect.arrayContaining(["pos", "distribution"]));
    expect(keys).not.toEqual(expect.arrayContaining(["production"]));
    expect(keys).not.toEqual(expect.arrayContaining(["trade"]));
    await expect(runReport(owner, "production", all())).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    for (const moduleKey of ["production", "import-export"]) await enable(moduleKey);
    expect((await openReports(owner)).keys).toEqual(REPORT_KEYS);
  });

  for (const key of REPORT_KEYS) {
    it(`${key}: runs with default filters for unlimited, assigned-only, warehouse- and branch-limited staff`, async () => {
      const def = reportDefinition(key);
      const plain = await runReport(owner, key, filtersOf({}));
      expectWellFormed(key, filtersOf({}), plain);
      for (const k of def.metrics) if (!(key === "crm" && ["firstResponse", "slaMet", "resolution"].includes(k))) expect(plain.metrics.map((m) => m.metric), `${key} lacks ${k}`).toContain(k);
      // Scoped staff take other SQL paths (assignment, warehouse and location conditions).
      const scoped = await Promise.all([{ assignedOnly: true }, { warehouseIds: [secondWarehouseId] }, { locationIds: [ctgId] }].map(async (scope) => {
        const actor = await createStaffActor(businessId, "store_admin");
        await setScope(actor, scope);
        return actor;
      }));
      for (const actor of scoped) expectWellFormed(key, all(), await runReport(actor, key, all()));
      // Assigned-only staff own none of the orders: their order figures are zero.
      if (["sales", "channels", "products"].includes(key)) expect(zeroOrNull(volume(key, all(), await runReport(scoped[0]!, key, all())))).toBe(true);
    });
  }

  for (const key of REPORT_KEYS) {
    it(`${key}: needs reports.view plus exactly the permissions of its definition`, async () => {
      const needed = reportDefinition(key).permissions as readonly Permission[];
      const bare = { ...owner, roleKey: "custom", permissions: new Set<Permission>(["reports.view"]) } as StaffActor;
      if (needed.length) await expect(runReport(bare, key, all())).rejects.toBeInstanceOf(ForbiddenError);
      else expectWellFormed(key, all(), await runReport(bare, key, all()));
      const exact = { ...bare, permissions: new Set<Permission>(["reports.view", ...needed]) } as StaffActor;
      expectWellFormed(key, all(), await runReport(exact, key, all()));
      await expect(runReport({ ...exact, permissions: new Set(needed) } as StaffActor, key, all())).rejects.toBeInstanceOf(ForbiddenError);
    });
  }

  for (const key of REPORT_KEYS) {
    it(`${key}: exports its summary and every table as CSV only with reports.export`, async () => {
      const f = all();
      const result = await runReport(owner, key, f);
      const before = await db.auditLog.count({ where: { action: "report.exported", entityId: key } });
      const summary = await exportReportCsv(owner, key, f, "summary");
      expect(summary.rowCount).toBe(result.metrics.length);
      for (const m of result.metrics) expect(summary.csv).toContain(METRICS[m.metric].label);
      for (const t of result.tables) {
        const file = await exportReportCsv(owner, key, f, t.key);
        expect(file.rowCount, `${key}/${t.key}`).toBe(t.rows.length);
        expect(file.csv.split("\r\n")[0]).toContain(t.columns[0]!.label);
      }
      expect(await db.auditLog.count({ where: { action: "report.exported", entityId: key } })).toBe(before + 1 + result.tables.length);
      await expect(exportReportCsv(without(owner, "reports.export"), key, f, "summary")).rejects.toBeInstanceOf(ForbiddenError);
      await expect(exportReportCsv(owner, key, f, "no-such-table")).rejects.toBeInstanceOf(NotFoundError);
    });
  }
});

describe("report filters (P15.3)", () => {
  for (const key of REPORT_KEYS) {
    it(`${key}: ignores every filter it does not offer`, async () => {
      const offered = reportDefinition(key).filters as readonly ReportFilterKey[];
      const now = new Date();
      const stray: RawParams = { period: "all" };
      for (const filter of REPORT_FILTERS) if (!offered.includes(filter) && STRAY[filter] !== null) stray[filter] = STRAY[filter]!;
      const plain = await runReport(owner, key, filtersOf({ period: "all" }, now));
      expect((await runReport(owner, key, filtersOf(stray, now))).metrics).toEqual(plain.metrics);
    });

    it(`${key}: runs with every value of every filter it offers`, async () => {
      const offered = reportDefinition(key).filters as readonly ReportFilterKey[];
      const options = await getReportFilterOptions(owner, key);
      const run = async (raw: RawParams) => {
        const f = filtersOf(raw);
        const r = await runReport(owner, key, f);
        expectWellFormed(key, f, r);
        // The counted figure must be in the result, or every comparison below would pass on a missing metric.
        expect(r.metrics.map((m) => m.metric), `${key} lacks its counted figure`).toContain(itemMode(key, f) ? "itemOrders" : VOLUME[key]);
        return volume(key, f, r);
      };
      const base = await run({ period: "all" });
      for (const filter of offered) {
        if (filter === "period") {
          for (const preset of PRESETS) expect((await run({ period: preset })) ?? 0, `${key} ${preset}`).toBeLessThanOrEqual(base ?? 0);
          expect(zeroOrNull(await run({ from: "2001-01-01", to: "2001-01-31" })), `${key} before any record`).toBe(true);
          await run({ from: today });
          await run({ to: today });
          // Invalid dates fall back to the preset instead of failing.
          expect(await run({ period: "all", from: "2001-02-30" })).toBe(base);
        } else if (filter === "group") {
          const byGroup = [await run({ period: "30d", group: "day" }), await run({ period: "30d", group: "month" })];
          expect(byGroup[0], `${key} by day vs month`).toBe(byGroup[1]);
          expect(await run({ period: "all", group: "day" })).toBe(base);
        } else if (filter === "by") {
          for (const by of PRODUCT_GROUPS) expect(await run({ period: "all", by }), `${key} by ${by}`).toBe(base);
        } else if (filter === "source") {
          let total = 0;
          for (const source of SOURCES) total += (await run({ period: "all", source })) ?? 0;
          expect(total, `${key}: every record has one source`).toBe(base ?? 0);
          expect(await run({ period: "all", source: "NOT-A-SOURCE" })).toBe(base);
        } else {
          const ids = options[OPTIONS_OF[filter]].map((o) => o.id);
          expect(zeroOrNull(await run({ period: "all", [filter]: "no-such-id" })), `${key} ${filter}=unknown`).toBe(true);
          const values: number[] = [];
          for (const id of PARTITIONS.includes(filter) ? ids : ids.slice(0, 3)) values.push((await run({ period: "all", [filter]: id })) ?? 0);
          for (const v of values) expect(v, `${key} ${filter}`).toBeLessThanOrEqual(base ?? 0);
          if (PARTITIONS.includes(filter)) expect(values.reduce((a, b) => a + b, 0), `${key}: the ${filter} figures add up`).toBe(base ?? 0);
        }
      }
    });
  }

  it("narrows sales and products to a category's and brand's order lines", async () => {
    const product = await db.product.findUniqueOrThrow({ where: { id: (await variant()).productId } });
    const sales = await runReport(owner, "sales", { ...all(), categoryId: product.primaryCategoryId });
    expect(metric(sales, "itemOrders")).toBe(5);
    const units = (await db.orderItem.findMany({ where: { order: { businessId }, sku: SKU }, select: { quantity: true } })).reduce((n, i) => n + i.quantity, 0);
    expect(metric(await runReport(owner, "products", { ...all(), categoryId: product.primaryCategoryId }), "unitsSold")).toBe(units);
    // The fixture gives this product a brand (Aurora Beauty), so the brand filter is always exercised.
    expect(product.brandId).toBeTruthy();
    expect(metric(await runReport(owner, "products", { ...all(), brandId: product.brandId! }), "unitsSold")).toBe(units);
    expect(metric(await runReport(owner, "inventory", { ...all(), warehouseId: secondWarehouseId }), "onHand")).toBe(0);
  });
});
