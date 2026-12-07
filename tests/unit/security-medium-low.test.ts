import { beforeEach, describe, expect, it, vi } from "vitest";

/** Regression tests of the Medium and Low findings of the Gate 8 audit. Real services, in-memory client. */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
const limits = vi.hoisted(() => ({ keys: [] as string[], refuse: "" }));
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/modules/audit/service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/modules/features/flags", () => ({ isModuleEnabled: async () => true, assertModuleEnabled: async () => undefined, enabledModuleKeys: async () => new Set<string>() }));
vi.mock("@/lib/security/rate-limit", async (original) => ({
  ...(await original<object>()),
  consumeRateLimit: async (_db: unknown, rule: { name: string }, subject: string) => {
    const { RateLimitedError } = await import("@/lib/errors");
    if (limits.refuse === rule.name) throw new RateLimitedError(1);
    limits.keys.push(`${rule.name}:${subject}`);
  },
}));

import { RECORD_ACTIONS } from "@/modules/approvals/actions";
import { getRequest, listRequests } from "@/modules/approvals/approvals.service";
import { applyRequest, decideAndApply } from "@/modules/approvals/records.service";
import { getOrCreateCart, mergeCartsForUser } from "@/modules/cart/cart.service";
import { assignConversation, getConversation, linkConversationCustomer, linkConversationLead, listConversations, setConversationClosed, setMetaStatus } from "@/modules/channels/inbox.service";
import { removeCustomerIdentity } from "@/modules/crm/customer-360";
import { maskContactBlock } from "@/modules/crm/rules";
import { moveCommission } from "@/modules/distribution/commission.service";
import { createDealer } from "@/modules/distribution/dealer.service";
import { createSalesRep, updateSalesRep } from "@/modules/distribution/rep.service";
import { quoteWriter, repScope } from "@/modules/distribution/rep-scope";
import { ALL_WAREHOUSES_MODULES, BUSINESS_WIDE_MODULES } from "@/modules/features/rules";
import { listExpenses, recordExpense, saveExpenseCategory, voidExpense } from "@/modules/finance/expense.service";
import { saveAttendanceSheet } from "@/modules/hr/hr.service";
import type { StaffActor } from "@/modules/identity/actor";
import { adjustStock } from "@/modules/inventory/inventory.service";
import { assignTraceability, listTraceability, removeTraceability, unassignTraceability } from "@/modules/inventory/traceability.service";
import { retryOutboxEvent, runQueueNow, setMessagingProviderStatus } from "@/modules/messaging/admin.service";
import { getChannelStats } from "@/modules/orders/channels";
import { createManualOrder } from "@/modules/orders/manual-order";
import { listShifts } from "@/modules/pos/shift.service";
import { listWorkOrders } from "@/modules/production/production.service";
import { listBills } from "@/modules/purchasing/bill.service";
import { receivePurchaseOrder } from "@/modules/purchasing/purchasing.service";
import { getCatalogCounts, getCustomerSummary } from "@/modules/reports/dashboard";
import { completeReturn } from "@/modules/returns/return.service";
import { bookShipmentTx } from "@/modules/shipments/shipment.service";
import { reconcileRemittance } from "@/modules/shipments/remittance.service";
import { createTicketByCustomer, getTicket, replyAsCustomer } from "@/modules/support/ticket.service";
import { listShipments } from "@/modules/trade/trade.service";
import { createAccount, updateAccount } from "@/modules/wholesale/account.service";
import { exportStatementCsv } from "@/modules/wholesale/credit.service";

const B = "b1";
const actor = (id: string, granted: string[]) => ({ kind: "staff", businessId: B, userId: `u-${id}`, staffId: id, name: id, roleKey: "manager", permissions: new Set(granted) }) as unknown as StaffActor;
/** "mine" sees assigned records only; "depot" only warehouse w1; "branch" only location l1; "full" has no limit. */
const as = (id: "mine" | "depot" | "branch" | "full", ...granted: string[]) => actor(id, granted);
const OUT = { code: "OUT_OF_SCOPE" };
const FORBIDDEN = { code: "FORBIDDEN" };
const NOT_FOUND = { code: "NOT_FOUND" };
const CONFLICT = { code: "CONFLICT" };
const VALIDATION = { code: "VALIDATION" };
const SELF = { code: "SELF_APPROVAL" };

function seed(rows: Record<string, Record<string, unknown>[]> = {}) {
  fake.reset({
    staffScope: [
      { staffId: "mine", assignedOnly: true, warehouseIds: [], locationIds: [] },
      { staffId: "depot", assignedOnly: false, warehouseIds: ["w1"], locationIds: [] },
      { staffId: "branch", assignedOnly: false, warehouseIds: [], locationIds: ["l1"] },
    ],
    ...rows,
  });
}
beforeEach(() => {
  limits.keys = [];
  limits.refuse = "";
  seed();
});

describe("M2 customer contacts", () => {
  it("removing one needs the customer in scope", async () => {
    seed({ customerIdentity: [{ id: "i1", customerId: "c1", businessId: B, type: "PHONE" }], customer: [{ id: "c1", businessId: B, orders: [], leads: [], tasks: [], tickets: [] }] });
    await expect(removeCustomerIdentity(as("mine", "customers.manage", "customers.pii"), "c1", "i1")).rejects.toMatchObject(NOT_FOUND);
    expect(fake.table("customerIdentity")).toHaveLength(1);
    await removeCustomerIdentity(as("full", "customers.manage", "customers.pii"), "c1", "i1");
    expect(fake.table("customerIdentity")).toEqual([]);
  });
});

describe("M4 channel inbox", () => {
  const perms = ["channels.manage", "customers.manage"];
  beforeEach(() =>
    seed({
      channelConversation: [
        { id: "v1", businessId: B, assigneeId: "u-mine", closedAt: null, provider: "whatsapp", externalId: "8801711000001", channelMessages: [], customerId: null, leadId: null, displayName: null },
        { id: "v2", businessId: B, assigneeId: "u-full", closedAt: null, provider: "whatsapp", externalId: "8801711000002", channelMessages: [], customerId: null, leadId: null, displayName: null },
        { id: "v3", businessId: B, assigneeId: null, closedAt: null, provider: "whatsapp", externalId: "8801711000003", channelMessages: [], customerId: null, leadId: null, displayName: null },
      ],
      customer: [{ id: "c-other", businessId: B, phoneE164: "+8801711000009", name: "Other", orders: [], leads: [], tasks: [], tickets: [] }],
      lead: [{ id: "l-other", businessId: B, number: "LEAD-1", assigneeId: "u-full", customerId: "c-other" }],
    }),
  );
  it("shows and opens only conversations in scope", async () => {
    expect((await listConversations(as("mine", ...perms), {})).rows.map((r) => r.id)).toEqual(["v1"]);
    expect((await listConversations(as("mine", ...perms), { view: "unassigned" })).rows).toEqual([]);
    expect((await listConversations(as("full", ...perms), {})).rows).toHaveLength(3);
    for (const id of ["v2", "v3"]) await expect(getConversation(as("mine", ...perms), id)).rejects.toMatchObject(NOT_FOUND);
  });
  it("cannot be assigned, closed or linked from outside the scope", async () => {
    for (const run of [() => assignConversation(as("mine", ...perms), "v3", "u-mine"), () => setConversationClosed(as("mine", ...perms), "v2", true), () => linkConversationCustomer(as("mine", ...perms), "v2", { phone: "" }), () => linkConversationLead(as("mine", ...perms), "v2", { number: "" })])
      await expect(run()).rejects.toMatchObject(NOT_FOUND);
    expect(fake.writes()).toEqual([]);
  });
  it("does not link an own conversation to a customer or lead outside the scope", async () => {
    await expect(linkConversationCustomer(as("mine", ...perms), "v1", { phone: "01711000009" })).rejects.toMatchObject(VALIDATION);
    await expect(linkConversationLead(as("mine", ...perms), "v1", { number: "LEAD-1" })).rejects.toMatchObject(VALIDATION);
    await linkConversationCustomer(as("full", ...perms), "v1", { phone: "01711000009" });
    expect(fake.table("channelConversation")[0]!.customerId).toBe("c-other");
  });
});

describe("M5 batch and serial records follow the warehouse scope", () => {
  const perms = ["inventory.view", "inventory.adjust"];
  const record = (id: string, warehouseId: string, more: object = {}) => ({ id, businessId: B, warehouseId, variantId: "v", orderItemId: null, quantity: 5, orderItem: null, expiryDate: null, serialNo: null, batchNo: "b", lotNo: null, goodsReceipt: null, warehouse: { name: warehouseId }, variant: { sku: "S", title: "T", combinationKey: "k", product: { title: "P" } }, ...more });
  beforeEach(() => seed({ traceability: [record("r1", "w1"), record("r2", "w2"), record("r3", "w2", { orderItemId: "oi", orderItem: { order: { id: "o", number: "N", shippedAt: null, deliveredAt: null } } })], order: [] }));
  it("in the list and its counts", async () => {
    expect((await listTraceability(as("depot", ...perms), { filter: "all" })).rows.map((r) => r.id)).toEqual(["r1"]);
    expect((await listTraceability(as("full", ...perms), { filter: "all" })).total).toBe(3);
  });
  it("when assigning, unassigning and removing", async () => {
    await expect(assignTraceability(as("depot", ...perms), "r2", { orderNumber: "X", quantity: 1 })).rejects.toMatchObject(NOT_FOUND);
    await expect(unassignTraceability(as("depot", ...perms), "r3")).rejects.toMatchObject(NOT_FOUND);
    await expect(removeTraceability(as("depot", ...perms), "r2", { reason: "mistake" })).rejects.toMatchObject(NOT_FOUND);
    expect(fake.table("traceability")).toHaveLength(3);
    await removeTraceability(as("depot", ...perms), "r1", { reason: "mistake" });
    expect(fake.table("traceability")).toHaveLength(2);
  });
});

describe("M6, M7, M8 records that cannot be split are closed to limited staff", () => {
  it("import/export and supplier bills: to staff limited to records or warehouses", async () => {
    for (const id of ["mine", "depot"] as const) {
      await expect(listShipments(as(id, "trade.view"), {})).rejects.toMatchObject(OUT);
      await expect(listBills(as(id, "payables.view"), {})).rejects.toMatchObject(OUT);
    }
    expect((await listShipments(as("full", "trade.view"), {})).total).toBe(0);
    expect((await listBills(as("full", "payables.view"), {})).total).toBe(0);
    expect([...ALL_WAREHOUSES_MODULES].every((m) => BUSINESS_WIDE_MODULES.has(m))).toBe(true);
  });
  it("production: to staff limited to records, not to warehouses", async () => {
    await expect(listWorkOrders(as("mine", "production.view"), {})).rejects.toMatchObject(OUT);
    expect((await listWorkOrders(as("depot", "production.view"), {})).total).toBe(0);
  });
  it("wholesale and distribution: limited managers have what they have as a rep, and change nothing", async () => {
    const perms = ["wholesale.manage", "wholesale.credit", "distribution.manage", "commissions.approve"];
    expect(await repScope(as("mine", ...perms))).toEqual({ all: false, repId: null });
    expect(await quoteWriter(as("mine", ...perms))).toBeNull();
    expect((await repScope(as("full", ...perms))).all).toBe(true);
    for (const run of [() => createAccount(as("mine", ...perms), {}), () => updateAccount(as("mine", ...perms), "a", {}), () => createDealer(as("mine", ...perms), {}), () => updateSalesRep(as("mine", ...perms), "r", {}), () => moveCommission(as("mine", ...perms), "c", { to: "APPROVED" })])
      await expect(run()).rejects.toMatchObject(OUT);
  });
});

describe("M9 channel figures", () => {
  it("count only orders in scope", async () => {
    await getChannelStats(as("mine", "orders.view"));
    const groups = fake.calls.filter((c) => c.key === "order.groupBy");
    expect(groups).toHaveLength(2);
    for (const g of groups) expect(JSON.stringify(g.args)).toContain('"assigneeId":{"in":["u-mine"]}');
  });
});

describe("M10, M11 approvals", () => {
  const step = { position: 1, roleId: null, userId: "u-full", role: null, user: { name: "F" } };
  const request = (id: string, requestedById: string, more: object = {}) => ({ id, businessId: B, number: id, title: "T", detail: "secret", status: "PENDING", currentPosition: 1, requestedById, entityType: "PurchaseOrder", entityId: "po", appliedAt: null, chain: { name: "C", approvalSteps: [step] }, approvalDecisions: [], createdAt: new Date(), ...more });
  const full = as("full", "approvals.view", "approvals.decide", "purchasing.approve");
  beforeEach(() =>
    seed({
      approvalRequest: [request("a1", "u-x"), request("a2", "u-depot"), request("a3", "u-x", { status: "APPROVED", approvalDecisions: [{ position: 1, decidedById: "u-depot", onBehalfOfId: null }] })],
      purchaseOrder: [{ id: "po", businessId: B, number: "PO-1", status: "DRAFT", createdById: "u-full", warehouseId: "w2", updatedAt: new Date(0), supplier: { name: "S" }, items: [] }],
      staffMember: [{ id: "full", userId: "u-full", businessId: B, status: "ACTIVE", roleId: "r", role: { key: "manager", permissions: ["approvals.decide"] }, user: { status: "ACTIVE", kind: "STAFF" } }],
    }),
  );
  it("limited staff see the requests they made or decided", async () => {
    const depot = as("depot", "approvals.view");
    expect((await listRequests(depot, { view: "all" })).rows.map((r) => r.id)).toEqual(["a2", "a3"]);
    expect((await listRequests(full, { view: "all" })).total).toBe(3);
    await expect(getRequest(depot, "a1")).rejects.toMatchObject(NOT_FOUND);
    expect((await getRequest(depot, "a2")).id).toBe("a2");
  });
  it("limited staff apply a decision only on a record they can open", async () => {
    await expect(applyRequest(as("depot", "purchasing.approve", "purchasing.view"), "a3")).rejects.toBeInstanceOf(Error);
    expect(fake.writes()).toEqual([]);
  });
  it("the author of a record does not decide it, even when a colleague asked", async () => {
    await expect(decideAndApply(full, "a1", { decision: "APPROVE", position: 1 })).rejects.toMatchObject(SELF);
    expect(fake.writes()).toEqual([]);
    fake.table("purchaseOrder")[0]!.createdById = "u-someone";
    expect((await decideAndApply(full, "a1", { decision: "REJECT", position: 1, note: "Too expensive" })).status).toBe("REJECTED");
  });
  it("every record type names its authors", async () => {
    const people = { createdById: "u-a", employee: { name: "E", code: "1", userId: "u-a" }, salesRep: { code: "R", userId: "u-a", user: { name: "R" } } };
    const row = { id: "x", businessId: B, status: "DRAFT", updatedAt: new Date(), ...people, supplier: { name: "S" }, items: [], startsOn: new Date(), endsOn: new Date(), entryDate: new Date(), journalLines: [], order: { number: "O", currency: "BDT" }, amountMinor: 1, baseMinor: 1, direction: "IMPORT", currency: "BDT", goodsValueMinor: 0n, purchaseOrder: null, lcDocumentReferences: [] };
    seed({ purchaseOrder: [row], leaveRequest: [row], journalEntry: [row], commissionEntry: [row], importExportShipment: [row] });
    for (const action of Object.values(RECORD_ACTIONS)) expect((await action.facts(fake.db as never, B, "x"))!.authorIds).toEqual(["u-a"]);
  });
});

describe("M12 own commission and own rate", () => {
  const perms = ["commissions.approve", "distribution.manage"];
  const entry = (userId: string) => ({ id: "c1", businessId: B, status: "ACCRUED", updatedAt: new Date(), amountMinor: 1, baseMinor: 0, salesRep: { userId }, order: { number: "O", status: "DELIVERED", items: [], returns: [] } });
  it("nobody approves or pays their own", async () => {
    seed({ commissionEntry: [entry("u-full")] });
    await expect(moveCommission(as("full", ...perms), "c1", { to: "APPROVED" })).rejects.toMatchObject(SELF);
    fake.table("commissionEntry")[0]!.status = "APPROVED";
    await expect(moveCommission(as("full", ...perms), "c1", { to: "PAID", reference: "x" })).rejects.toMatchObject(SELF);
    seed({ commissionEntry: [entry("u-other")] });
    await moveCommission(as("full", ...perms), "c1", { to: "APPROVED" });
    expect(fake.table("commissionEntry")[0]!.status).toBe("APPROVED");
  });
  it("nobody sets their own rate", async () => {
    seed({ salesRep: [{ id: "r1", businessId: B, userId: "u-full", commissionBasisPoints: 100, isActive: true }, { id: "r2", businessId: B, userId: "u-x", commissionBasisPoints: 100, isActive: true }], staffMember: [{ id: "full", userId: "u-full", businessId: B, status: "ACTIVE" }] });
    await expect(updateSalesRep(as("full", ...perms), "r1", { rate: "50", isActive: true })).rejects.toMatchObject(SELF);
    await expect(createSalesRep(as("full", ...perms), { userId: "u-full", code: "REP1", rate: "50" })).rejects.toMatchObject(SELF);
    await updateSalesRep(as("full", ...perms), "r1", { rate: "1", isActive: false });
    await updateSalesRep(as("full", ...perms), "r2", { rate: "2", isActive: true });
    expect(fake.table("salesRep").map((r) => [r.commissionBasisPoints, r.isActive])).toEqual([[100, false], [200, true]]);
  });
});

describe("M13 store credit", () => {
  const item = { id: "ri", orderItemId: "oi", quantity: 1, orderItem: { lineTotalMinor: 100, quantity: 1, variantId: null, sku: "S" } };
  const input = (resolution: string) => ({ conditions: { oi: "DAMAGED" }, resolution, refund: "1" });
  beforeEach(() => seed({ returnRequest: [{ id: "r1", businessId: B, orderId: "o", number: "RET-1", status: "RECEIVED", items: [item], order: { id: "o", items: [], invoice: null, reservations: [], totalMinor: 100, status: "RETURN_APPROVED" } }] }));
  it("a refund of a positive amount needs payments.refund", async () => {
    await expect(completeReturn(as("full", "returns.manage"), "r1", input("REFUND"))).rejects.toMatchObject(FORBIDDEN);
    expect(fake.table("returnRequest")[0]!.status).toBe("RECEIVED");
  });
  it("is not an outcome in Release 1: money goes back to the original payment method (D-079)", async () => {
    await expect(completeReturn(as("full", "returns.manage", "payments.refund"), "r1", input("STORE_CREDIT"))).rejects.toThrow();
    expect(fake.table("returnRequest")[0]!.status).toBe("RECEIVED");
  });
});

describe("M14 cash on delivery", () => {
  const rows = () => ({
    order: [{ id: "o", businessId: B, number: "O", status: "PACKED", totalMinor: 1000, currency: "BDT", payments: [{ method: "COD", status: "COD_UNPAID", amountMinor: 1000 }] }],
    courierProvider: [{ id: "p", businessId: B, active: true, manualEnabled: true, name: "C", code: "c" }],
    shipment: [] as Record<string, unknown>[],
  });
  const book = (who: StaffActor, codAmountMinor: number | null) => bookShipmentTx(fake.db as never, who, "o", { providerId: "p", trackingCode: "TRK-1", codAmountMinor });
  it("the courier collects what is still to pay, unless someone who records payments decides otherwise", async () => {
    seed(rows());
    await expect(book(as("full", "couriers.manage"), 10)).rejects.toMatchObject({ ...VALIDATION, fieldErrors: { codAmount: expect.any(String) } });
    expect(fake.table("shipment")).toEqual([]);
    // The stock and status work after the booking is not part of this test.
    await book(as("full", "couriers.manage"), null).catch(() => undefined);
    expect(fake.table("shipment")[0]!.codAmountMinor).toBe(1000);
    seed(rows());
    await book(as("full", "couriers.manage", "payments.record"), 10).catch(() => undefined);
    expect(fake.table("shipment")[0]!.codAmountMinor).toBe(10);
  });
  it("a parcel booked for less does not settle the whole payment", async () => {
    seed({
      codRemittance: [{ id: "m", businessId: B, status: "DRAFT", number: "REM-1", statementRef: "S", currency: "BDT" }],
      codRemittanceItem: [{ id: "i", remittanceId: "m", result: "MATCHED", expectedMinor: 10, collectedMinor: 10, chargeMinor: 0, trackingCode: "T", paymentId: "pay", shipment: { id: "s", status: "DELIVERED", orderId: "o" } }],
      payment: [{ id: "pay", status: "COD_COLLECTION_PENDING", amountMinor: 1000 }],
    });
    await expect(reconcileRemittance(as("full", "couriers.reconcile"), "m")).rejects.toMatchObject({ code: "LINE_CHANGED" });
    expect(fake.table("payment")[0]!.status).toBe("COD_COLLECTION_PENDING");
  });
});

describe("M15 provider switches need settings.manage", () => {
  it("for messaging and Meta", async () => {
    await expect(setMessagingProviderStatus(as("full", "messaging.manage"), { channel: "SMS", status: "DISABLED" })).rejects.toMatchObject(FORBIDDEN);
    await expect(setMetaStatus(as("full", "channels.manage"), { status: "DISABLED" })).rejects.toMatchObject(FORBIDDEN);
    expect(fake.calls).toEqual([]);
  });
  it("and business-wide message operations are closed to limited staff", async () => {
    await expect(retryOutboxEvent(as("mine", "messaging.manage"), "e")).rejects.toMatchObject(OUT);
    await expect(runQueueNow(as("mine", "messaging.manage"))).rejects.toMatchObject(OUT);
  });
});

describe("M16 contact details in tickets", () => {
  const body = "Name: A\nPhone: 01711000001\nEmail: a@example.test\nOrder: ORD-1\n\nPhone: call me";
  it("are hidden without customers.pii, and only in the contact block", async () => {
    expect(maskContactBlock(body)).toBe("Name: A\nPhone: •••\nEmail: •••\nOrder: ORD-1\n\nPhone: call me");
    expect(maskContactBlock("Phone: 123\n\nhello")).toBe("Phone: 123\n\nhello");
    seed({ supportTicket: [{ id: "t", businessId: B, customer: null, requester: null, messages: [{ authorType: "CUSTOMER", body }, { authorType: "STAFF", body }] }] });
    const shown = (await getTicket(as("full", "support.view"), "t")).messages.map((m) => m.body.includes("01711000001"));
    expect(shown).toEqual([false, true]);
    expect((await getTicket(as("full", "support.view", "customers.pii"), "t")).messages[0]!.body).toBe(body);
  });
});

describe("M17 double submissions", () => {
  const stock = (onHand: number) => fake.onRaw((text) => (text.includes("RETURNING") && text.includes("stock_balances") ? [{ onHand, reserved: 0 }] : undefined));
  const input = { variantId: "v", warehouseId: "w1", quantity: "5", reason: "FOUND", note: "", seenOnHand: "10" };
  beforeEach(() => seed({ productVariant: [{ id: "v", businessId: B, sku: "S", trackInventory: true, product: { productType: "SIMPLE" } }], warehouse: [{ id: "w1", businessId: B, isActive: true, isDefault: true, name: "Main" }] }));
  it("an adjustment is refused when the stock is not what was seen", async () => {
    stock(20); // 15 were on hand, 10 were seen
    await expect(adjustStock(as("full", "inventory.adjust"), input)).rejects.toMatchObject(CONFLICT);
    expect(fake.table("stockMovement")).toEqual([]);
    stock(15);
    expect((await adjustStock(as("full", "inventory.adjust"), input)).onHand).toBe(15);
  });
  it("goods are not received twice from the same page", async () => {
    const po = { id: "po", businessId: B, status: "PARTIALLY_RECEIVED", warehouseId: "w1", items: [], receipts: [], supplier: {}, warehouse: {} };
    seed({ purchaseOrder: [po], purchaseOrderItem: [{ id: "i", purchaseOrderId: "po", variantId: "v", quantityOrdered: 10, quantityReceived: 5, unitCostMinor: 1 }] });
    fake.onRaw((text) => (text.includes("purchase_orders") ? [{ status: "PARTIALLY_RECEIVED" }] : undefined));
    await expect(receivePurchaseOrder(as("full", "purchasing.manage"), "po", { lines: [{ itemId: "i", quantity: 5, seenRemaining: 10 }] })).rejects.toMatchObject(CONFLICT);
    expect(fake.table("goodsReceipt")).toEqual([]);
  });
});

describe("Low findings: staff side", () => {
  it("expenses: limited staff are refused, branches are isolated, and a double click is refused", async () => {
    const perms = ["finance.view", "finance.manage"];
    seed({
      expenseCategory: [{ id: "cat", businessId: B, name: "Rent", isActive: true }],
      retailLocation: [{ id: "l1", businessId: B, isActive: true, name: "L1" }],
      expense: [{ id: "e1", businessId: B, branch: { locationId: "l1" }, voidedAt: null, spentOn: new Date("2026-01-15"), amountMinor: 1 }, { id: "e2", businessId: B, branch: { locationId: "l2" }, voidedAt: null, spentOn: new Date("2026-01-15"), amountMinor: 1 }, { id: "e3", businessId: B, branch: null, voidedAt: null, spentOn: new Date("2026-01-15"), amountMinor: 1 }],
      expenseBranch: [],
    });
    const input = { categoryId: "cat", amount: "100", method: "CASH", spentOn: "2026-01-15" };
    for (const run of [() => recordExpense(as("mine", ...perms), input), () => voidExpense(as("mine", ...perms), "e1", { reason: "wrong" }), () => saveExpenseCategory(as("mine", ...perms), null, { name: "New" })]) await expect(run()).rejects.toMatchObject(OUT);
    const period = { fromDay: "2026-01-01", toDay: "2026-12-31" };
    expect((await listExpenses(as("branch", ...perms), { period }))!.rows.map((r) => r.id)).toEqual(["e1"]);
    expect((await listExpenses(as("branch", ...perms), { period, locationId: "l2" }))!.rows).toEqual([]);
    expect((await listExpenses(as("full", ...perms), { period }))!.total).toBe(3);
    for (const id of ["e2", "e3"]) await expect(voidExpense(as("branch", ...perms), id, { reason: "wrong" })).rejects.toMatchObject(NOT_FOUND);
    await expect(recordExpense(as("branch", ...perms), input)).rejects.toMatchObject({ ...VALIDATION, fieldErrors: { locationId: expect.any(String) } });
    await recordExpense(as("full", ...perms), input);
    await expect(recordExpense(as("full", ...perms), input)).rejects.toMatchObject(CONFLICT);
    await recordExpense(as("full", ...perms), { ...input, reference: "second" });
    expect(fake.table("expense")).toHaveLength(5);
  });
  it("till shifts: pos.manage does not lift a record limit", async () => {
    seed({ posShift: [{ id: "s1", businessId: B, cashierId: "u-mine" }, { id: "s2", businessId: B, cashierId: "u-x" }], user: [] });
    expect((await listShifts(as("mine", "pos.sell", "pos.manage"), {})).rows.map((r) => r.id)).toEqual(["s1"]);
    expect((await listShifts(as("full", "pos.sell", "pos.manage"), {})).rows).toHaveLength(2);
    expect((await listShifts(as("full", "pos.sell"), {})).rows).toEqual([]);
  });
  it("statements need reports.export; entering an order as confirmed needs orders.update", async () => {
    await expect(exportStatementCsv(as("full", "wholesale.view"), "a", { from: "2026-01-01", to: "2026-01-31" })).rejects.toMatchObject(FORBIDDEN);
    const order = { idempotencyKey: "k".repeat(32), source: "PHONE", name: "Someone", phone: "01711000001", division: "Dhaka", district: "dhaka", upazila: "Dhanmondi", area: "", addressLine: "House 1, Road 2", confirmNow: true, items: [{ variantId: "v", quantity: 1 }], lines: [{ variantId: "v", quantity: 1 }] };
    await expect(createManualOrder(as("full", "orders.create"), order)).rejects.toMatchObject(FORBIDDEN);
    expect(fake.writes()).toEqual([]);
  });
  it("nobody records their own attendance", async () => {
    seed({ employee: [{ id: "e", businessId: B, code: "E", userId: "u-full", joinedOn: null, leftOn: null, attendances: [] }], attendance: [] });
    await expect(saveAttendanceSheet(as("full", "hr.manage"), { day: "2026-01-15", rows: [{ employeeId: "e", status: "PRESENT" }] })).rejects.toMatchObject(VALIDATION);
    expect(fake.table("attendance")).toEqual([]);
    fake.table("employee")[0]!.userId = "u-x";
    await saveAttendanceSheet(as("full", "hr.manage"), { day: "2026-01-15", rows: [{ employeeId: "e", status: "PRESENT" }] });
    expect(fake.table("attendance")).toHaveLength(1);
  });
  it("the dashboard names suppliers and customers only to staff who may see them", async () => {
    fake.onRaw((text) => (text.includes("FROM suppliers") ? [{ id: "s", name: "Secret Supplier", orders: 1n }] : text.includes("JOIN customers") ? [{ id: "c", name: "Secret Customer", spent: 1n, orders: 1n }] : []));
    expect((await getCatalogCounts(as("full", "reports.view"))).suppliers.top).toEqual([]);
    expect((await getCatalogCounts(as("depot", "reports.view", "purchasing.view"))).suppliers.top).toEqual([]);
    expect((await getCatalogCounts(as("full", "reports.view", "purchasing.view"))).suppliers.top).toHaveLength(1);
    expect((await getCustomerSummary(as("full", "reports.view"), "30d" as never)).top).toEqual([]);
    expect((await getCustomerSummary(as("full", "reports.view", "customers.view"), "30d" as never)).top).toHaveLength(1);
  });
});

describe("Low findings: customer side", () => {
  it("a cart of an account is not taken over on the same browser", async () => {
    seed({ cart: [{ id: "k1", businessId: B, token: "tok", userId: "u1", items: [] }, { id: "k2", businessId: B, token: "guest", userId: null, items: [] }] });
    expect((await getOrCreateCart(B, "tok", "u1")).id).toBe("k1");
    for (const other of ["u2", null]) expect((await getOrCreateCart(B, "tok", other)).id).not.toBe("k1");
    expect((await getOrCreateCart(B, "guest", "u2")).id).toBe("k2");
    await mergeCartsForUser(B, "tok", "u2");
    expect(fake.table("cart").find((c) => c.id === "k1")!.userId).toBe("u1");
  });
  it("tickets and replies are limited per account", async () => {
    seed({ supportTicket: [], customer: [], supportMessage: [] });
    limits.refuse = "ticket:user";
    const user = { id: "u1", name: "U" };
    await expect(createTicketByCustomer(B, user, { subject: "Subject", category: "OTHER", body: "Long enough text" })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await expect(replyAsCustomer(B, user, "T", { body: "hello" })).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(fake.writes()).toEqual([]);
    limits.refuse = "";
    await createTicketByCustomer(B, user, { subject: "Subject", category: "OTHER", body: "Long enough text" });
    expect(limits.keys).toEqual(["ticket:user:u1"]);
  });
});
