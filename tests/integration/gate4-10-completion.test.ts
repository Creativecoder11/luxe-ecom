/**
 * Gates 4–10 completion against a real Postgres (TEST_DATABASE_URL only; the suite resets it): advance
 * payments, damaged stock, ticket escalation, reply templates, message language, record scope, approvals,
 * attribution and branch reports, retention. Needs every migration, including the three Gate 7–10 ones.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { withCorrelation } from "@/lib/correlation";
import { OUTBOX_HANDLERS } from "@/jobs/outbox";
import { buildReport } from "@/modules/accounting/report.service";
import { createChain, createRequest, decideRequest } from "@/modules/approvals/approvals.service";
import { decideAndApply, requestRecordApproval } from "@/modules/approvals/records.service";
import { recordAudit } from "@/modules/audit/service";
import { getOrCreateCart, setCartQuantity } from "@/modules/cart/cart.service";
import { placeOrder } from "@/modules/checkout/checkout.service";
import type { StaffActor } from "@/modules/identity/actor";
import { adjustStock, listStock } from "@/modules/inventory/inventory.service";
import { getMessageLocale, listTemplates, saveTemplate, setMessageLocale } from "@/modules/messaging/admin.service";
import { MESSAGE_EVENTS } from "@/modules/messaging/templates";
import { getAdminOrder } from "@/modules/orders/admin-orders";
import { changeOrderStatus } from "@/modules/orders/order-workflow";
import { recordAdvance, voidAdvance } from "@/modules/payments/advance.service";
import { usableWarehouses } from "@/modules/inventory/warehouse-choice";
import { createPurchaseOrder, getPurchaseOrder, getSupplierPerformance, placePurchaseOrder, receivePurchaseOrder, saveSupplier, updatePurchaseOrder } from "@/modules/purchasing/purchasing.service";
import { runReport } from "@/modules/reports/report.service";
import { runRetention } from "@/modules/retention/retention.job";
import { saveShippingZone } from "@/modules/settings/commerce.service";
import { ensureDefaultCourierProviders } from "@/modules/shipments/providers";
import { bookShipment } from "@/modules/shipments/shipment.service";
import { listReplyTemplates, saveReplyTemplate } from "@/modules/support/reply-template.service";
import { createTicketByStaff, escalateTicket, getTicket, slaHours } from "@/modules/support/ticket.service";
import { seedCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

let owner: StaffActor;
let agent: StaffActor;
let crm: StaffActor;
let finance: StaffActor;
let businessId: string;

const SKU = "SER-HYDRA-30";
const key = () => randomUUID().replace(/-/g, "");
const address = { name: "Karim Uddin", phone: "01912345678", email: "", district: "dhaka", upazila: "Mirpur", area: "", addressLine: "House 9, Road 4", note: "" };
const variant = () => db.productVariant.findFirstOrThrow({ where: { businessId, sku: SKU } });

async function placedOrder() {
  const cart = await getOrCreateCart(businessId, null, null);
  await setCartQuantity(businessId, cart.id, (await variant()).id, 1, "set");
  const placed = await placeOrder({ businessId, cartToken: cart.token, userId: null }, { ...address, paymentMethod: "COD", idempotencyKey: key() });
  return db.order.findUniqueOrThrow({ where: { publicToken: placed.publicToken } });
}

const codPayment = (orderId: string) => db.payment.findFirstOrThrow({ where: { orderId }, orderBy: { createdAt: "desc" } });

async function limitToAssigned(actor: StaffActor) {
  const staff = await db.staffMember.findFirstOrThrow({ where: { userId: actor.userId } });
  await db.staffScope.upsert({ where: { staffId: staff.id }, create: { staffId: staff.id, assignedOnly: true, warehouseIds: [], locationIds: [] }, update: { assignedOnly: true } });
}

beforeAll(async () => {
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  agent = await createStaffActor(businessId, "order_agent");
  crm = await createStaffActor(businessId, "crm_agent");
  finance = await createStaffActor(businessId, "finance_officer");
  await seedCatalog(owner);
  await saveShippingZone(owner, null, { name: "Inside Dhaka", districts: ["dhaka"], baseFee: "60", includedWeightGrams: 1000, extraPerKg: "20", estimate: "1–2 days" });
  await adjustStock(owner, { variantId: (await variant()).id, quantity: 100, reason: "OPENING_BALANCE" });
  await ensureDefaultCourierProviders(db, businessId);
});

// Switches the tests set themselves. Cleared before the first test as well, so a value in .env cannot leak in.
const TEST_SWITCHES = ["ADVANCE_PAYMENTS_ENABLED", "ADVANCE_PAYMENT_MAX_PERCENT", "RETENTION_JOB_RUN_DAYS", "RETENTION_GUEST_CART_DAYS", "APPROVAL_REQUIRED_FOR"];
const clearSwitches = () => {
  for (const name of TEST_SWITCHES) delete process.env[name];
};
beforeAll(clearSwitches);
afterEach(clearSwitches);

describe("advance payments (Gate 4)", () => {
  it("is refused while switched off", async () => {
    const o = await placedOrder();
    await expect(recordAdvance(owner, o.id, { amount: "100", method: "CASH", reference: "", idempotencyKey: key() })).rejects.toBeInstanceOf(DomainError);
    expect((await codPayment(o.id)).amountMinor).toBe(o.totalMinor);
  });

  it("lowers the COD amount once, also when the form is sent twice, and the courier collects the rest", async () => {
    process.env.ADVANCE_PAYMENTS_ENABLED = "true";
    const o = await placedOrder();
    const input = { amount: "100", method: "CASH", reference: "", idempotencyKey: key() };
    expect(await recordAdvance(owner, o.id, input)).toEqual({ existing: false });
    expect(await recordAdvance(owner, o.id, input)).toEqual({ existing: true });
    expect((await codPayment(o.id)).amountMinor).toBe(o.totalMinor - 10_000);
    expect(await db.auditLog.count({ where: { action: "payment.advance_recorded" } })).toBe(1);
    expect(await db.outboxEvent.count({ where: { type: "payment.received", payload: { path: ["orderId"], equals: o.id } } })).toBe(1);
    for (const to of ["CONFIRMED", "PROCESSING", "PACKED"]) await changeOrderStatus(owner, o.id, { to });
    const provider = await db.courierProvider.findFirstOrThrow({ where: { businessId, code: "pathao" } });
    await bookShipment(owner, o.id, { providerId: provider.id, trackingCode: `T-${key().slice(0, 8)}`, codAmount: "", charge: "" });
    expect((await db.shipment.findFirstOrThrow({ where: { orderId: o.id } })).codAmountMinor).toBe(o.totalMinor - 10_000);
    await expect(recordAdvance(owner, o.id, { ...input, idempotencyKey: key() })).rejects.toBeInstanceOf(DomainError);
  });

  it("takes an advance back before booking and refuses more than the limit", async () => {
    process.env.ADVANCE_PAYMENTS_ENABLED = "true";
    process.env.ADVANCE_PAYMENT_MAX_PERCENT = "10";
    const o = await placedOrder();
    await expect(recordAdvance(owner, o.id, { amount: String(o.totalMinor / 100), method: "CASH", reference: "", idempotencyKey: key() })).rejects.toBeInstanceOf(ValidationError);
    await recordAdvance(owner, o.id, { amount: "1", method: "CASH", reference: "", idempotencyKey: key() });
    const advance = await db.payment.findFirstOrThrow({ where: { orderId: o.id, method: "CASH" } });
    await voidAdvance(owner, o.id, { paymentId: advance.id, reason: "Entered twice" });
    expect((await codPayment(o.id)).amountMinor).toBe(o.totalMinor);
  });

  it("needs payments.advance to record (D-074) and payments.record to take back", async () => {
    process.env.ADVANCE_PAYMENTS_ENABLED = "true";
    const o = await placedOrder();
    // Finance may record payments but not take advances; the CRM agent has neither.
    await expect(recordAdvance(finance, o.id, { amount: "1", method: "CASH", reference: "", idempotencyKey: key() })).rejects.toMatchObject({ code: "FORBIDDEN", permission: "payments.advance" });
    await expect(recordAdvance(crm, o.id, { amount: "1", method: "CASH", reference: "", idempotencyKey: key() })).rejects.toMatchObject({ code: "FORBIDDEN", permission: "payments.advance" });
    // The order agent takes advances (D-074) but cannot take one back without payments.record.
    await recordAdvance(agent, o.id, { amount: "1", method: "CASH", reference: "", idempotencyKey: key() });
    const advance = await db.payment.findFirstOrThrow({ where: { orderId: o.id, method: "CASH" } });
    await expect(voidAdvance(agent, o.id, { paymentId: advance.id, reason: "Entered twice" })).rejects.toMatchObject({ code: "FORBIDDEN", permission: "payments.record" });
    expect((await codPayment(o.id)).amountMinor).toBe(o.totalMinor - 100);
  });
});

describe("damaged stock (Gate 4)", () => {
  it("counts write-offs apart from on hand", async () => {
    const v = await variant();
    const before = (await listStock(owner, { q: SKU })).rows.find((r) => r.variantId === v.id)!;
    await adjustStock(owner, { variantId: v.id, quantity: -3, reason: "DAMAGED", note: "Broken in storage" });
    const after = (await listStock(owner, { q: SKU, filter: "damaged" })).rows.find((r) => r.variantId === v.id)!;
    expect(after.damaged).toBe(before.damaged + 3);
    expect(after.onHand).toBe(before.onHand - 3);
  });
});

describe("support (Gate 5)", () => {
  async function ticket() {
    const o = await placedOrder();
    const created = await createTicketByStaff(crm, { customerId: o.customerId, subject: "Late parcel", category: "DELIVERY", priority: "NORMAL", channel: "PHONE", body: "Where is it?" });
    return db.supportTicket.findUniqueOrThrow({ where: { id: created.id } });
  }

  it("escalates: priority, assignee, internal note, follow-up and audit together", async () => {
    const t = await ticket();
    const other = await createStaffActor(businessId, "crm_agent");
    await escalateTicket(crm, t.id, { assigneeId: other.userId, reason: "Customer called three times" });
    expect(await db.supportTicket.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ priority: "HIGH", assigneeId: other.userId });
    expect(await db.supportMessage.count({ where: { ticketId: t.id, internal: true, body: { contains: "three times" } } })).toBe(1);
    expect(await db.followUpTask.count({ where: { ticketId: t.id, assigneeId: other.userId } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "ticket.escalated", entityId: t.id } })).toBe(1);
    // Not answered yet, so the due time is recalculated from the ticket's creation with the HIGH hours.
    const unanswered = await db.supportTicket.findUniqueOrThrow({ where: { id: t.id } });
    const { hours } = await slaHours(businessId);
    expect(t.slaDueAt!.getTime() - unanswered.slaDueAt!.getTime()).toBe((hours.NORMAL - hours.HIGH) * 3_600_000);
    expect(unanswered.slaDueAt!.getTime()).toBeLessThan(t.slaDueAt!.getTime());
  });

  it("refuses staff who cannot handle tickets, the same person and closed tickets", async () => {
    const t = await ticket();
    await expect(escalateTicket(crm, t.id, { assigneeId: finance.userId, reason: "Wrong person" })).rejects.toBeInstanceOf(ValidationError);
    const other = await createStaffActor(businessId, "crm_agent");
    await expect(escalateTicket(finance, t.id, { assigneeId: other.userId, reason: "No permission" })).rejects.toBeInstanceOf(ForbiddenError);
    await db.supportTicket.update({ where: { id: t.id }, data: { status: "CLOSED" } });
    await expect(escalateTicket(crm, t.id, { assigneeId: other.userId, reason: "Already closed" })).rejects.toBeInstanceOf(DomainError);
  });

  it("keeps reply templates apart from messages", async () => {
    await saveReplyTemplate(crm, null, { title: "Delay", body: "Hi {{customerName}}, sorry for the delay.", active: true });
    await expect(saveReplyTemplate(crm, null, { title: "Delay", body: "Another text", active: true })).rejects.toBeInstanceOf(ConflictError);
    await expect(saveReplyTemplate(crm, null, { title: "Bad", body: "Hi {{secret}}", active: true })).rejects.toBeInstanceOf(ValidationError);
    await expect(saveReplyTemplate(finance, null, { title: "No", body: "No permission", active: true })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await listReplyTemplates(crm)).map((t) => t.title)).toEqual(["Delay"]);
    // The customer message templates neither list nor use the reply template's text (the list length is fixed by
    // MESSAGE_EVENTS × 2 channels, so it proves nothing on its own).
    const messageTemplates = await listTemplates(owner);
    expect(messageTemplates).toHaveLength(MESSAGE_EVENTS.length * 2);
    expect(messageTemplates.filter((t) => t.isCustom || t.body.includes("sorry for the delay"))).toEqual([]);
  });
});

describe("message language (Gate 6)", () => {
  it("has a handler for every event that sends one", () => {
    for (const type of ["order.placed", "order.status_changed", "shipment.status_changed", "return.status_changed", "payment.received", "payment.refunded"]) expect(OUTBOX_HANDLERS).toHaveProperty([type]);
  });
  it("saves Bangla text apart from English and changes the default with an audit entry", async () => {
    await saveTemplate(owner, { event: "order.placed", channel: "SMS", locale: "bn", body: "{{storeName}}: অর্ডার {{orderNumber}} পেয়েছি।", active: true });
    expect((await listTemplates(owner, "bn")).find((t) => t.event === "order.placed" && t.channel === "SMS")).toMatchObject({ isCustom: true, locale: "bn" });
    expect((await listTemplates(owner)).find((t) => t.event === "order.placed" && t.channel === "SMS")).toMatchObject({ isCustom: false });
    await setMessageLocale(owner, { locale: "bn" });
    expect(await getMessageLocale(owner)).toBe("bn");
    expect(await db.auditLog.count({ where: { action: "messaging.language_changed" } })).toBe(1);
    await expect(setMessageLocale(owner, { locale: "fr" })).rejects.toBeInstanceOf(ZodError);
    expect(await getMessageLocale(owner)).toBe("bn");
    await expect(setMessageLocale(finance, { locale: "en" })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("record scope in orders, tickets and reports (Gates 7 and 8)", () => {
  it("shows an assigned-only agent only their orders, also in report figures", async () => {
    const mine = await placedOrder();
    const other = await placedOrder();
    const scoped = await createStaffActor(businessId, "order_agent");
    await db.orderAssignment.create({ data: { orderId: mine.id, assigneeId: scoped.userId } });
    await limitToAssigned(scoped);
    expect((await getAdminOrder(scoped, mine.id)).id).toBe(mine.id);
    await expect(getAdminOrder(scoped, other.id)).rejects.toBeInstanceOf(NotFoundError);
    const period = { start: null, end: new Date(Date.now() + 60_000), fromDay: null, toDay: new Date().toISOString().slice(0, 10) };
    const run = (actor: StaffActor) => runReport(actor, "attribution", { period, group: "month", by: "product" } as never);
    const total = (r: Awaited<ReturnType<typeof run>>) => r.metrics.find((m) => m.metric === "orders")!.value;
    const reportActor = { ...scoped, permissions: new Set([...scoped.permissions, "reports.view"]) } as StaffActor;
    expect(total(await run(reportActor))).toBe(1);
    expect(total(await run(owner))!).toBeGreaterThan(1);
  });

  it("hides tickets of others", async () => {
    const o = await placedOrder();
    const t = await createTicketByStaff(crm, { customerId: o.customerId, subject: "Other ticket", category: "DELIVERY", priority: "LOW", channel: "PHONE", body: "Text", assigneeId: crm.userId });
    const scoped = await createStaffActor(businessId, "crm_agent");
    await limitToAssigned(scoped);
    await expect(getTicket(scoped, t.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("audit correlation and retention (Gate 8)", () => {
  it("stores one id for all entries of a job", async () => {
    await withCorrelation(() => db.$transaction(async (tx) => {
      for (const action of ["test.one", "test.two"]) await recordAudit(tx, owner, { action, entityType: "Test" });
    }));
    const rows = await db.auditLog.findMany({ where: { action: { startsWith: "test." } } });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.correlationId).not.toBeNull();
    expect(rows[0]!.correlationId).toBe(rows[1]!.correlationId);
  });

  it("removes nothing without a period and only old finished rows with one", async () => {
    const old = new Date(Date.now() - 400 * 86_400_000);
    const cart = await db.cart.create({ data: { businessId, token: key() } });
    await db.$executeRaw`UPDATE "carts" SET "updatedAt" = ${old} WHERE "id" = ${cart.id}`;
    await db.jobRun.createMany({ data: [{ job: "x", businessId, status: "SUCCEEDED", startedAt: old }, { job: "x", businessId, status: "SUCCEEDED", startedAt: new Date() }, { job: "y", businessId, status: "SUCCEEDED", startedAt: old }] });
    expect(await runRetention(businessId)).toEqual({ messageTexts: 0, webhooks: 0, jobRuns: 0, guestCarts: 0 });
    process.env.RETENTION_JOB_RUN_DAYS = "30";
    process.env.RETENTION_GUEST_CART_DAYS = "30";
    // The only run of job "y" is its latest, so it stays.
    expect(await runRetention(businessId)).toMatchObject({ jobRuns: 1, guestCarts: 1 });
    expect(await runRetention(businessId)).toMatchObject({ jobRuns: 0, guestCarts: 0 });
  });
});

describe("warehouses and purchasing (Gate 9)", () => {
  async function draft(warehouseId?: string) {
    const supplier = await saveSupplier(owner, null, { name: `Supplier ${key().slice(0, 6)}`, isActive: true });
    return createPurchaseOrder(owner, { supplierId: supplier.id, warehouseId, items: [{ variantId: (await variant()).id, quantity: 10, unitCost: "50" }] });
  }

  it("offers only the main warehouse while transfers are off", async () => {
    const second = await db.warehouse.create({ data: { businessId, code: "WH-2", name: "Second", isDefault: false } });
    expect((await usableWarehouses(owner)).map((w) => w.isDefault)).toEqual([true]);
    await expect(draft(second.id)).rejects.toBeInstanceOf(ValidationError);
  });

  it("receives and adjusts in the chosen warehouse and averages the cost over all of them", async () => {
    await db.featureFlag.create({ data: { businessId, moduleKey: "transfers", enabled: true } });
    const second = await db.warehouse.findFirstOrThrow({ where: { businessId, code: "WH-2" } });
    const v = await variant();
    await db.productVariant.update({ where: { id: v.id }, data: { costMinor: 1000 } });
    const total = (await db.stockBalance.aggregate({ where: { variantId: v.id }, _sum: { onHand: true } }))._sum.onHand!;
    const po = await draft(second.id);
    await placePurchaseOrder(owner, po.id);
    const item = await db.purchaseOrderItem.findFirstOrThrow({ where: { purchaseOrderId: po.id } });
    // Two receipts at once: together they would exceed the order, so exactly one is accepted.
    const results = await Promise.allSettled([receivePurchaseOrder(owner, po.id, { lines: [{ itemId: item.id, quantity: 10 }] }), receivePurchaseOrder(owner, po.id, { lines: [{ itemId: item.id, quantity: 10 }] })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    // The other one is refused by the order lock, not by an unrelated failure (timeout, deadlock): once the first
    // receipt took all 10, the order is RECEIVED (or "just received") and the second gets a ConflictError.
    const refused = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(refused?.reason).toBeInstanceOf(ConflictError);
    expect((await db.stockBalance.findUniqueOrThrow({ where: { warehouseId_variantId: { warehouseId: second.id, variantId: v.id } } })).onHand).toBe(10);
    expect((await variant()).costMinor).toBe(Math.round((total * 1000 + 10 * 5000) / (total + 10)));
    await adjustStock(owner, { variantId: v.id, warehouseId: second.id, quantity: -1, reason: "DAMAGED" });
    const row = (await listStock(owner, { q: SKU, warehouseId: second.id })).rows.find((r) => r.variantId === v.id)!;
    expect(row).toMatchObject({ onHand: 9, damaged: 1 });
  });

  it("changes a draft only, and refuses a stale form", async () => {
    const po = await draft();
    const stored = await db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
    const input = { supplierId: stored.supplierId, items: [{ variantId: (await variant()).id, quantity: 3, unitCost: "60" }], version: stored.updatedAt.toISOString() };
    await updatePurchaseOrder(owner, po.id, input);
    expect(await db.purchaseOrderItem.findMany({ where: { purchaseOrderId: po.id }, select: { quantityOrdered: true, unitCostMinor: true } })).toEqual([{ quantityOrdered: 3, unitCostMinor: 6000 }]);
    await expect(updatePurchaseOrder(owner, po.id, input)).rejects.toBeInstanceOf(ConflictError);
    await placePurchaseOrder(owner, po.id);
    const placed = await db.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } });
    await expect(updatePurchaseOrder(owner, po.id, { ...input, version: placed.updatedAt.toISOString() })).rejects.toBeInstanceOf(ConflictError);
  });

  it("hides purchase orders of other warehouses from warehouse-limited staff", async () => {
    const second = await db.warehouse.findFirstOrThrow({ where: { businessId, code: "WH-2" } });
    const limited = await createStaffActor(businessId, "inventory_operator");
    const staff = await db.staffMember.findFirstOrThrow({ where: { userId: limited.userId } });
    await db.staffScope.create({ data: { staffId: staff.id, warehouseIds: [second.id], locationIds: [] } });
    const main = await draft();
    const theirs = await draft(second.id);
    await expect(getPurchaseOrder(limited, main.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await getPurchaseOrder(limited, theirs.id)).id).toBe(theirs.id);
    expect((await getSupplierPerformance(limited, main.supplierId)).recent).toEqual([]);
  });

  it("runs the module reports only while their module is on", async () => {
    const period = { preset: "all", start: null, end: new Date(Date.now() + 60_000), fromDay: null, toDay: new Date().toISOString().slice(0, 10), label: "All", problem: null };
    const filters = { period, group: "month", by: "product" } as never;
    for (const [key, moduleKey] of [["pos", "pos"], ["distribution", "wholesale"], ["production", "production"], ["trade", "import-export"]] as const) {
      await expect(runReport(owner, key, filters)).rejects.toMatchObject({ code: "MODULE_DISABLED" });
      await db.featureFlag.create({ data: { businessId, moduleKey, enabled: true } });
      expect((await runReport(owner, key, filters)).metrics.length).toBeGreaterThan(0);
    }
  });
});

describe("modules, approvals and branch results (Gates 9 and 10)", () => {
  it("refuses flagged modules while their flag is off", async () => {
    await expect(createRequest(owner, { chainId: "x", title: "Test" })).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(buildReport(owner, "branch-results", { from: "2026-01-01", to: "2026-12-31" })).rejects.toMatchObject({ code: "MODULE_DISABLED" });
  });

  it("never lets the requester approve their own request", async () => {
    await db.featureFlag.create({ data: { businessId, moduleKey: "approvals", enabled: true } });
    const role = await db.role.findUniqueOrThrow({ where: { businessId_key: { businessId, key: "owner" } } });
    const chain = await createChain(owner, { name: "Owner signs", steps: [{ kind: "ROLE", id: role.id }] });
    const request = await createRequest(owner, { chainId: chain.id, title: "Buy a printer", detail: "", entityType: "", entityId: "" });
    await expect(decideRequest(owner, request.id, { decision: "APPROVE", position: 1 })).rejects.toMatchObject({ code: "SELF_APPROVAL" });
    const second = await createStaffActor(businessId, "owner");
    expect(await decideRequest(second, request.id, { decision: "APPROVE", position: 1 })).toEqual({ status: "APPROVED" });
    await expect(decideRequest(second, request.id, { decision: "APPROVE", position: 1 })).rejects.toBeInstanceOf(ConflictError);
  });

  it("keeps a protected action blocked until its approval, and lets the last decision carry it out (D-065)", async () => {
    process.env.APPROVAL_REQUIRED_FOR = "PurchaseOrder";
    const role = await db.role.findUniqueOrThrow({ where: { businessId_key: { businessId, key: "owner" } } });
    const chain = await createChain(owner, { name: "Purchasing", steps: [{ kind: "ROLE", id: role.id }] });
    const decider = await createStaffActor(businessId, "owner");
    const supplier = await saveSupplier(owner, null, { name: "Approval supplier", isActive: true });
    const draft = async () => createPurchaseOrder(owner, { supplierId: supplier.id, items: [{ variantId: (await variant()).id, quantity: 1, unitCost: "10" }] });
    const request = async (id: string) => requestRecordApproval(owner, { entityType: "PurchaseOrder", entityId: id, chainId: chain.id });
    const status = async (id: string) => (await db.purchaseOrder.findUniqueOrThrow({ where: { id } })).status;

    const approved = await draft();
    await expect(placePurchaseOrder(owner, approved.id)).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    const asked = await request(approved.id);
    await expect(placePurchaseOrder(owner, approved.id)).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    expect((await decideAndApply(decider, asked.id, { decision: "APPROVE", position: 1 })).outcome).toEqual({ kind: "applied" });
    expect(await status(approved.id)).toBe("ORDERED");

    const rejected = await draft();
    await decideAndApply(decider, (await request(rejected.id)).id, { decision: "REJECT", position: 1, note: "Too much" });
    await expect(placePurchaseOrder(owner, rejected.id)).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    expect(await status(rejected.id)).toBe("DRAFT");

    process.env.APPROVAL_REQUIRED_FOR = "JournalEntry";
    await placePurchaseOrder(owner, rejected.id);
    expect(await status(rejected.id)).toBe("ORDERED");
  });

  it("builds the branch report from posted entries only", async () => {
    await db.featureFlag.create({ data: { businessId, moduleKey: "accounts", enabled: true } });
    const range = { from: "2026-01-01", to: "2026-12-31" };
    expect((await buildReport(owner, "branch-results", range)).rows).toEqual([]);
    // One posted and one draft entry, neither linked to an order: only the posted 500.00 may appear. Entries are
    // created as DRAFT (database guard) and posted once balanced.
    const [income, cash] = await Promise.all([
      db.accountingAccount.create({ data: { businessId, code: "4100", name: "Other income", type: "INCOME" } }),
      db.accountingAccount.create({ data: { businessId, code: "1010", name: "Cash", type: "ASSET" } }),
    ]);
    const entry = async (number: string, amount: bigint) =>
      db.journalEntry.create({
        data: { businessId, number, entryDate: new Date("2026-06-15T00:00:00Z"), memo: "Branch report test", journalLines: { create: [{ accountId: cash.id, debitMinor: amount }, { accountId: income.id, creditMinor: amount }] } },
      });
    const posted = await entry("JE-BR-1", 50_000n);
    await db.journalEntry.update({ where: { id: posted.id }, data: { status: "POSTED", postedAt: new Date(), postedById: owner.userId } });
    await entry("JE-BR-2", 90_000n);
    const report = await buildReport(owner, "branch-results", range);
    expect(report.rows.map((r) => r.cells)).toEqual([
      ["Other entries (not linked to a branch)", 50_000n, 0n, 50_000n],
      ["Total", 50_000n, 0n, 50_000n],
    ]);
    await expect(buildReport(agent, "branch-results", { from: "2026-01-01", to: "2026-12-31" })).rejects.toBeInstanceOf(ForbiddenError);
    const accountant = await createStaffActor(businessId, "accountant");
    await limitToAssigned(accountant);
    await expect(buildReport(accountant, "branch-results", { from: "2026-01-01", to: "2026-12-31" })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
  });
});
