/**
 * OMS extensions against a real Postgres (TEST_DATABASE_URL only; the suite resets it): refunds and their
 * limits (FR-PAY, DB guards on refunds), order risk flags (PRD §7), the packing slip data, the damaged stock
 * figure, multi-warehouse transfers (module "transfers", Gate 9), courier and payment webhook intake, and the
 * integration settings page staying UNCONFIGURED without credentials (D-055). Needs every migration,
 * including the Gate 7–10 ones (refunds, risk flags, transfers, webhook events, integration references).
 * No network: provider secrets are set in process.env by the tests, adapters only verify signatures and
 * tokens locally, and global fetch is replaced by a spy that must never be called.
 * NOT RUN YET: written without a database; run it with `pnpm test:integration` against a *_test database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi, type MockInstance } from "vitest";
import { ZodError } from "zod";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { COURIER_ADAPTERS } from "@/integrations/courier";
import { PAYMENT_GATEWAYS } from "@/integrations/payment";
import { BKASH_SNS_TOPIC_ENV } from "@/integrations/payment/bkash-webhook";
import { sslcommerzSignature } from "@/integrations/payment/sslcommerz";
import { recordPiiAccess } from "@/modules/audit/pii";
import { getOrCreateCart, setCartQuantity } from "@/modules/cart/cart.service";
import { placeOrder } from "@/modules/checkout/checkout.service";
import type { StaffActor } from "@/modules/identity/actor";
import { adjustStock, listStock } from "@/modules/inventory/inventory.service";
import { getAvailability, InsufficientStockError } from "@/modules/inventory/ledger";
import { cancelTransfer, createTransfer, dispatchTransfer, getTransfer, listTransfers, receiveTransfer } from "@/modules/inventory/transfer.service";
import { getAdminOrder } from "@/modules/orders/admin-orders";
import { changeOrderStatus } from "@/modules/orders/order-workflow";
import { checkOrderRisk, flagOrder, listOrderRiskFlags, resolveRiskFlag } from "@/modules/orders/risk.service";
import { recordPaymentOperation } from "@/modules/payments/payment.service";
import { closeRefund, completeGatewayRefundTx, failGatewayRefundTx, getOrderRefunds, markRefundPaidOut, requestRefund } from "@/modules/payments/refund.service";
import { approveReturn, completeReturn, createReturn } from "@/modules/returns/return.service";
import { saveShippingZone } from "@/modules/settings/commerce.service";
import { getStoreIdentity } from "@/modules/settings/identity.service";
import { checkIntegration, listIntegrations, setIntegrationStatus } from "@/modules/settings/integrations.service";
import { ensureDefaultCourierProviders } from "@/modules/shipments/providers";
import { bookShipment } from "@/modules/shipments/shipment.service";
import { processPendingWebhooks, processWebhookEvent, receiveCourierWebhook, receivePaymentWebhook } from "@/modules/webhooks/webhook.service";
import { seedCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

let businessId: string;
let owner: StaffActor;
let finance: StaffActor; // finance_officer: payments.refund
let agent: StaffActor; // order_agent: payments.view, no payments.refund, no orders.assign
let crm: StaffActor; // crm_agent: orders.view only
let fetchSpy: MockInstance<typeof fetch>;

const MUG = "HOM-MUG-4";
const key = () => randomUUID().replace(/-/g, "");
const major = (minor: number) => (minor / 100).toFixed(2);
const phone = () => `017${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
const address = { name: "Karim Uddin", phone: "01912345678", email: "", district: "dhaka", upazila: "Mirpur", area: "", addressLine: "House 9, Road 4", note: "" };

const variantBySku = (sku: string) => db.productVariant.findFirstOrThrow({ where: { businessId, sku } });
/** Variants of products with axes have generated SKUs: take them by prefix, in a stable order. */
const variantByPrefix = async (prefix: string, index = 0) => (await db.productVariant.findMany({ where: { businessId, sku: { startsWith: `${prefix}-` } }, orderBy: { sku: "asc" } }))[index]!;
const stockOf = async (variantId: string) => (await getAvailability(db, businessId, [variantId])).get(variantId)!;

async function websiteOrder(lines: [variantId: string, qty: number][], extra: Partial<typeof address> = {}) {
  const cart = await getOrCreateCart(businessId, null, null);
  for (const [variantId, qty] of lines) await setCartQuantity(businessId, cart.id, variantId, qty, "set");
  const placed = await placeOrder({ businessId, cartToken: cart.token, userId: null }, { ...address, ...extra, paymentMethod: "COD", idempotencyKey: key() });
  return db.order.findUniqueOrThrow({ where: { publicToken: placed.publicToken } });
}

async function shipAndDeliver(orderId: string) {
  for (const to of ["CONFIRMED", "PROCESSING", "PACKED"]) await changeOrderStatus(owner, orderId, { to });
  await changeOrderStatus(owner, orderId, { to: "SHIPPED", courierName: "Pathao (manual)", trackingCode: `PTH-${key().slice(0, 8)}` });
  await changeOrderStatus(owner, orderId, { to: "DELIVERED" });
}

async function limitToAssigned(actor: StaffActor) {
  const staff = await db.staffMember.findFirstOrThrow({ where: { userId: actor.userId } });
  await db.staffScope.upsert({ where: { staffId: staff.id }, create: { staffId: staff.id, assignedOnly: true, warehouseIds: [], locationIds: [] }, update: { assignedOnly: true } });
}

async function limitToWarehouses(actor: StaffActor, warehouseIds: string[]) {
  const staff = await db.staffMember.findFirstOrThrow({ where: { userId: actor.userId } });
  await db.staffScope.upsert({ where: { staffId: staff.id }, create: { staffId: staff.id, assignedOnly: false, warehouseIds, locationIds: [] }, update: { warehouseIds } });
}

// Every provider secret the adapters read. Snapshotted and removed before the suite (dotenv may load real
// ones), restored afterwards; tests set only what they need, and each test starts without any.
const ENV_NAMES = [
  ...new Set([
    "INTEGRATIONS_ENABLED",
    BKASH_SNS_TOPIC_ENV,
    "PATHAO_WEBHOOK_INTEGRATION_SECRET",
    ...Object.values(COURIER_ADAPTERS).flatMap((a) => [...a.requiredEnv, a.webhookEnv]),
    ...Object.values(PAYMENT_GATEWAYS).flatMap((g) => [...g.requiredEnv]),
  ]),
];
const savedEnv = new Map<string, string | undefined>();
const clearIntegrationEnv = () => {
  for (const name of ENV_NAMES) delete process.env[name];
};

beforeAll(async () => {
  for (const name of ENV_NAMES) savedEnv.set(name, process.env[name]);
  clearIntegrationEnv();
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.reject(new Error("network is disabled in this test")));
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  finance = await createStaffActor(businessId, "finance_officer");
  agent = await createStaffActor(businessId, "order_agent");
  crm = await createStaffActor(businessId, "crm_agent");
  await seedCatalog(owner);
  await saveShippingZone(owner, null, { name: "Inside Dhaka", districts: ["dhaka"], baseFee: "60", includedWeightGrams: 1000, extraPerKg: "20", estimate: "1–2 days" });
  await adjustStock(owner, { variantId: (await variantBySku(MUG)).id, quantity: 300, reason: "OPENING_BALANCE" });
  await adjustStock(owner, { variantId: (await variantByPrefix("TEE-CREW")).id, quantity: 100, reason: "OPENING_BALANCE" });
  await adjustStock(owner, { variantId: (await variantByPrefix("KRT-CLASSIC", 0)).id, quantity: 50, reason: "OPENING_BALANCE" });
  await adjustStock(owner, { variantId: (await variantByPrefix("KRT-CLASSIC", 1)).id, quantity: 4, reason: "OPENING_BALANCE" });
  await ensureDefaultCourierProviders(db, businessId);
});

afterEach(() => clearIntegrationEnv());

afterAll(() => {
  fetchSpy.mockRestore();
  for (const [name, value] of savedEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

// ---------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------

describe("refunds (FR-PAY)", () => {
  /** A delivered COD order whose cash was collected: the customer has paid. */
  async function paidCodOrder() {
    const order = await websiteOrder([[(await variantBySku(MUG)).id, 1]]);
    await shipAndDeliver(order.id);
    await recordPaymentOperation(owner, order.id, { op: "collect", reference: "Rider receipt 7" });
    const payment = await db.payment.findFirstOrThrow({ where: { orderId: order.id }, orderBy: { createdAt: "desc" } });
    expect(payment.status).toBe("COD_COLLECTED");
    return { order, payment };
  }

  /** An order paid online (the gateway verification is outside this suite, so the paid row is written directly). */
  async function gatewayPaidOrder() {
    const order = await websiteOrder([[(await variantBySku(MUG)).id, 1]]);
    const payment = await db.payment.create({ data: { orderId: order.id, method: "GATEWAY", status: "PAID", amountMinor: order.totalMinor } });
    await db.order.update({ where: { id: order.id }, data: { paymentStatus: "PAID" } });
    return { order, payment };
  }

  const input = (paymentId: string, amountMinor: number, extra: Record<string, unknown> = {}) => ({ paymentId, method: "CASH", amount: major(amountMinor), reason: "Customer returned the parcel", idempotencyKey: key(), ...extra });
  const held = async (orderId: string) => (await db.refund.aggregate({ where: { orderId, status: { in: ["PENDING", "SUCCEEDED"] } }, _sum: { amountMinor: true } }))._sum.amountMinor ?? 0;

  it("needs payments.refund and valid input, and refuses money that was never collected", async () => {
    const { order, payment } = await paidCodOrder();
    await expect(requestRefund(crm, order.id, input(payment.id, 100))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requestRefund(agent, order.id, input(payment.id, 100))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requestRefund(owner, order.id, input(payment.id, 0, { amount: "abc" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(requestRefund(owner, order.id, input(payment.id, 0))).rejects.toBeInstanceOf(ValidationError);
    await expect(requestRefund(owner, order.id, input(payment.id, 100, { reason: "x" }))).rejects.toBeInstanceOf(ZodError);
    await expect(requestRefund(owner, order.id, input(payment.id, 100, { idempotencyKey: "short" }))).rejects.toBeInstanceOf(ZodError);
    await expect(requestRefund(owner, order.id, input(payment.id, 100, { method: "COD" }))).rejects.toBeInstanceOf(ZodError);
    await expect(requestRefund(owner, order.id, input("not-a-payment", 100))).rejects.toBeInstanceOf(ValidationError);
    // A gateway refund only for an online payment.
    await expect(requestRefund(owner, order.id, input(payment.id, 100, { method: "GATEWAY" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(requestRefund(owner, "no-such-order", input(payment.id, 100))).rejects.toBeInstanceOf(NotFoundError);

    const unpaid = await websiteOrder([[(await variantBySku(MUG)).id, 1]]);
    const cod = await db.payment.findFirstOrThrow({ where: { orderId: unpaid.id } });
    await expect(requestRefund(owner, unpaid.id, input(cod.id, 100))).rejects.toMatchObject({ code: "NOT_PAID" });
    expect(await db.refund.count({ where: { orderId: { in: [order.id, unpaid.id] } } })).toBe(0);
  });

  it("creates one PENDING refund per idempotency key, also when the form is sent twice at once", async () => {
    const { order, payment } = await paidCodOrder();
    const same = input(payment.id, 10_000);
    const [a, b] = await Promise.all([requestRefund(finance, order.id, same), requestRefund(finance, order.id, same)]);
    expect(a.id).toBe(b.id);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    expect(a.number).toMatch(/^RFD-\d{6}$/);
    const rows = await db.refund.findMany({ where: { orderId: order.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "PENDING", method: "CASH", amountMinor: 10_000, paymentId: payment.id, requestedById: finance.userId, completedAt: null });
    expect(await db.auditLog.count({ where: { action: "refund.requested", entityId: a.id } })).toBe(1);
    // The same key on another order is a different request.
    const other = await paidCodOrder();
    expect((await requestRefund(finance, other.order.id, { ...same, paymentId: other.payment.id })).created).toBe(true);
    // Nothing was paid out yet: the payment keeps its state and no customer message is queued.
    expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("COD_COLLECTED");
    expect(await db.outboxEvent.count({ where: { type: "payment.refunded", payload: { path: ["orderId"], equals: order.id } } })).toBe(0);
  });

  it("never refunds more than was paid, counting PENDING and SUCCEEDED refunds, also under concurrency", async () => {
    const { order, payment } = await paidCodOrder();
    const paid = payment.amountMinor;
    await expect(requestRefund(finance, order.id, input(payment.id, paid + 1))).rejects.toBeInstanceOf(ValidationError);
    const first = await requestRefund(finance, order.id, input(payment.id, 5_000));
    await markRefundPaidOut(finance, first.id, { reference: "" });
    await requestRefund(finance, order.id, input(payment.id, 3_000));
    const left = paid - 8_000;
    await expect(requestRefund(finance, order.id, input(payment.id, left + 1))).rejects.toThrow(/At most/);
    const view = await getOrderRefunds(finance, order.id);
    expect(view.available).toBe(true);
    expect(view.payments.find((p) => p.id === payment.id)?.refundableMinor).toBe(left);
    // Two people refund the rest at the same moment: the order lock lets exactly one through.
    const results = await Promise.allSettled([requestRefund(finance, order.id, input(payment.id, left)), requestRefund(owner, order.id, input(payment.id, left))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(ValidationError);
    expect(await held(order.id)).toBe(paid);
    await expect(requestRefund(finance, order.id, input(payment.id, 1))).rejects.toThrow(/already refunded or waiting/);
    expect((await getOrderRefunds(finance, order.id)).payments).toEqual([]);
  });

  it("keeps a refund within what its completed return allows", async () => {
    const order = await websiteOrder([[(await variantBySku(MUG)).id, 2]]);
    await shipAndDeliver(order.id);
    await recordPaymentOperation(owner, order.id, { op: "collect", reference: "Rider receipt 8" });
    const payment = await db.payment.findFirstOrThrow({ where: { orderId: order.id }, orderBy: { createdAt: "desc" } });
    const item = await db.orderItem.findFirstOrThrow({ where: { orderId: order.id } });
    const ret = await createReturn(owner, order.id, { reason: "One mug arrived chipped", lines: [{ orderItemId: item.id, quantity: 1 }] });
    // Not completed yet: it cannot carry a refund.
    await expect(requestRefund(finance, order.id, input(payment.id, 100, { returnId: ret.id }))).rejects.toBeInstanceOf(ValidationError);
    await approveReturn(owner, ret.id, {});
    const done = await completeReturn(owner, ret.id, { conditions: { [item.id]: "RESALEABLE" }, resolution: "REFUND", refund: "" });
    expect(done.refundMinor).toBeGreaterThan(0);
    await expect(requestRefund(finance, order.id, input(payment.id, done.refundMinor + 1, { returnId: ret.id }))).rejects.toThrow(/left to refund/);
    const r = await requestRefund(finance, order.id, input(payment.id, done.refundMinor, { returnId: ret.id }));
    expect((await db.refund.findUniqueOrThrow({ where: { id: r.id } })).returnId).toBe(ret.id);
    await expect(requestRefund(finance, order.id, input(payment.id, 1, { returnId: ret.id }))).rejects.toBeInstanceOf(ValidationError);
    // Without the return, the rest of the payment is still refundable.
    expect((await requestRefund(finance, order.id, input(payment.id, 1))).created).toBe(true);
  });

  it("frees the amount again when a refund is cancelled or its payout failed", async () => {
    const { order, payment } = await paidCodOrder();
    const all = payment.amountMinor;
    const a = await requestRefund(finance, order.id, input(payment.id, all));
    await expect(closeRefund(finance, a.id, "CANCELLED", { reason: "x" })).rejects.toBeInstanceOf(ZodError);
    await expect(closeRefund(agent, a.id, "CANCELLED", { reason: "Entered twice" })).rejects.toBeInstanceOf(ForbiddenError);
    await closeRefund(finance, a.id, "CANCELLED", { reason: "Entered twice" });
    expect(await db.refund.findUniqueOrThrow({ where: { id: a.id } })).toMatchObject({ status: "CANCELLED", failure: "Entered twice", completedAt: null });
    expect(await db.auditLog.count({ where: { action: "refund.cancelled", entityId: a.id } })).toBe(1);
    await expect(closeRefund(finance, a.id, "FAILED", { reason: "Again" })).rejects.toBeInstanceOf(ConflictError);
    await expect(markRefundPaidOut(finance, a.id, {})).rejects.toBeInstanceOf(ConflictError);

    const b = await requestRefund(finance, order.id, input(payment.id, all, { method: "BANK" }));
    await closeRefund(finance, b.id, "FAILED", { reason: "Bank rejected the account number" });
    expect((await db.refund.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("FAILED");
    expect(await held(order.id)).toBe(0);
    expect((await requestRefund(finance, order.id, input(payment.id, all))).created).toBe(true);
    expect(await held(order.id)).toBe(all);
    await expect(closeRefund(finance, "no-such-refund", "CANCELLED", { reason: "Missing" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("records a payout once: bank payouts need the transfer reference, and the customer is told once", async () => {
    const { order, payment } = await paidCodOrder();
    const bank = await requestRefund(finance, order.id, input(payment.id, 2_000, { method: "BANK" }));
    await expect(markRefundPaidOut(agent, bank.id, { reference: "TRX-1" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(markRefundPaidOut(finance, bank.id, { reference: "  " })).rejects.toBeInstanceOf(ValidationError);
    expect((await db.refund.findUniqueOrThrow({ where: { id: bank.id } })).status).toBe("PENDING");
    await markRefundPaidOut(finance, bank.id, { reference: "TRX-9001" });
    const paidOut = await db.refund.findUniqueOrThrow({ where: { id: bank.id } });
    expect(paidOut).toMatchObject({ status: "SUCCEEDED", providerRef: "TRX-9001", completedById: finance.userId });
    expect(paidOut.completedAt).not.toBeNull();
    await expect(markRefundPaidOut(finance, bank.id, { reference: "TRX-9002" })).rejects.toBeInstanceOf(ConflictError);
    await expect(closeRefund(finance, bank.id, "CANCELLED", { reason: "Too late" })).rejects.toBeInstanceOf(ConflictError);
    expect(await db.auditLog.count({ where: { action: "refund.paid_out", entityId: bank.id } })).toBe(1);
    expect(await db.outboxEvent.count({ where: { type: "payment.refunded", payload: { path: ["refundId"], equals: bank.id } } })).toBe(1);
    // A COD ledger state never turns into REFUNDED (only PAID payments do).
    expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("COD_COLLECTED");

    // Payout and cancellation of the same refund at once: exactly one of them happens.
    const raced = await requestRefund(finance, order.id, input(payment.id, 1_000));
    const results = await Promise.allSettled([markRefundPaidOut(finance, raced.id, {}), closeRefund(owner, raced.id, "CANCELLED", { reason: "Customer changed mind" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    expect(await db.auditLog.count({ where: { action: { in: ["refund.paid_out", "refund.cancelled"] }, entityId: raced.id } })).toBe(1);
  });

  it("lets only the gateway complete a gateway refund, idempotently, and then marks payment and order REFUNDED", async () => {
    const { order, payment } = await gatewayPaidOrder();
    const r = await requestRefund(finance, order.id, input(payment.id, payment.amountMinor, { method: "GATEWAY" }));
    await expect(markRefundPaidOut(finance, r.id, { reference: "BY-HAND" })).rejects.toMatchObject({ code: "GATEWAY_REFUND" });
    await expect(closeRefund(finance, r.id, "FAILED", { reason: "Gave up waiting" })).rejects.toMatchObject({ code: "GATEWAY_REFUND" });
    await expect(db.$transaction((tx) => completeGatewayRefundTx(tx, { refundId: r.id, providerRef: "  " }))).rejects.toMatchObject({ code: "NO_PROVIDER_REF" });
    expect(await db.$transaction((tx) => completeGatewayRefundTx(tx, { refundId: r.id, providerRef: "SSL-RF-1" }))).toEqual({ changed: true });
    expect(await db.$transaction((tx) => completeGatewayRefundTx(tx, { refundId: r.id, providerRef: "SSL-RF-1" }))).toEqual({ changed: false });
    expect(await db.refund.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ status: "SUCCEEDED", providerRef: "SSL-RF-1", completedById: null });
    expect((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).status).toBe("REFUNDED");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).paymentStatus).toBe("REFUNDED");
    expect(await db.auditLog.count({ where: { action: "payment.refunded", entityId: payment.id } })).toBe(1);
    expect(await db.outboxEvent.count({ where: { type: "payment.refunded", payload: { path: ["refundId"], equals: r.id } } })).toBe(1);
    // A different reference for a completed refund is refused.
    await expect(db.$transaction((tx) => completeGatewayRefundTx(tx, { refundId: r.id, providerRef: "SSL-RF-2" }))).rejects.toBeInstanceOf(ConflictError);
    await expect(requestRefund(finance, order.id, input(payment.id, 1, { method: "GATEWAY" }))).rejects.toBeInstanceOf(ValidationError);

    // A cash refund is not the gateway's to complete.
    const cash = await paidCodOrder();
    const c = await requestRefund(finance, cash.order.id, input(cash.payment.id, 500));
    await expect(db.$transaction((tx) => completeGatewayRefundTx(tx, { refundId: c.id, providerRef: "X" }))).rejects.toMatchObject({ code: "NOT_GATEWAY_REFUND" });
  });

  it("cancels a gateway refund only before the gateway was asked; afterwards only its answer closes it", async () => {
    const first = await gatewayPaidOrder();
    const notSent = await requestRefund(finance, first.order.id, input(first.payment.id, 1_000, { method: "GATEWAY" }));
    await closeRefund(finance, notSent.id, "CANCELLED", { reason: "Customer took store credit" });
    expect((await db.refund.findUniqueOrThrow({ where: { id: notSent.id } })).status).toBe("CANCELLED");

    const sent = await requestRefund(finance, first.order.id, input(first.payment.id, 1_000, { method: "GATEWAY" }));
    await db.paymentTransaction.create({ data: { businessId, paymentId: first.payment.id, provider: "sslcommerz", kind: "REFUND", status: "PENDING", amountMinor: 1_000, idempotencyKey: `test-refund:${sent.id}` } });
    await expect(closeRefund(finance, sent.id, "CANCELLED", { reason: "Changed our mind" })).rejects.toMatchObject({ code: "GATEWAY_REFUND" });
    expect(await db.$transaction((tx) => failGatewayRefundTx(tx, { refundId: sent.id, failure: "Insufficient merchant balance" }))).toEqual({ changed: true });
    expect(await db.$transaction((tx) => failGatewayRefundTx(tx, { refundId: sent.id, failure: "Insufficient merchant balance" }))).toEqual({ changed: false });
    expect(await db.refund.findUniqueOrThrow({ where: { id: sent.id } })).toMatchObject({ status: "FAILED", failure: "Insufficient merchant balance" });
    // A FAILED refund is final in the database too (guard_refund as tightened by 20261202090000_role_decisions).
    await expect(db.refund.update({ where: { id: sent.id }, data: { status: "PENDING", failure: null } })).rejects.toThrow(/can no longer change/);
    expect(await db.auditLog.count({ where: { action: "refund.failed", entityId: sent.id } })).toBe(1);
    // Nothing was refunded: the payment stays PAID and the amount is free again.
    expect((await db.payment.findUniqueOrThrow({ where: { id: first.payment.id } })).status).toBe("PAID");
    expect(await held(first.order.id)).toBe(0);
  });

  it("is guarded by the database: a paid refund never changes, no refund is deleted, amounts are fixed", async () => {
    const { order, payment } = await paidCodOrder();
    const done = await requestRefund(finance, order.id, input(payment.id, 700));
    await markRefundPaidOut(finance, done.id, {});
    await expect(db.refund.update({ where: { id: done.id }, data: { reason: "Rewritten later" } })).rejects.toThrow(/can no longer change/);
    await expect(db.refund.update({ where: { id: done.id }, data: { status: "CANCELLED", completedAt: null } })).rejects.toThrow(/can no longer change/);
    await expect(db.refund.delete({ where: { id: done.id } })).rejects.toThrow(/never deleted/);

    const pending = await requestRefund(finance, order.id, input(payment.id, 800));
    await expect(db.refund.update({ where: { id: pending.id }, data: { amountMinor: 1 } })).rejects.toThrow(/can no longer change/);
    await expect(db.refund.update({ where: { id: pending.id }, data: { method: "BANK" } })).rejects.toThrow(/can no longer change/);
    await expect(db.refund.delete({ where: { id: pending.id } })).rejects.toThrow(/never deleted/);
    // CHECK: SUCCEEDED exactly when completedAt is set.
    await expect(db.refund.update({ where: { id: pending.id }, data: { status: "SUCCEEDED" } })).rejects.toThrow();
    await expect(db.refund.update({ where: { id: pending.id }, data: { completedAt: new Date() } })).rejects.toThrow();
    expect(await db.refund.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({ status: "PENDING", amountMinor: 800, method: "CASH", completedAt: null });
    // CHECK: positive amounts, refund methods only, a paid gateway refund has the gateway's reference.
    const base = { businessId, orderId: order.id, paymentId: payment.id, currency: "BDT", reason: "Direct insert" };
    await expect(db.refund.create({ data: { ...base, number: `T-${key()}`, method: "CASH", amountMinor: 0, idempotencyKey: key() } })).rejects.toThrow();
    await expect(db.refund.create({ data: { ...base, number: `T-${key()}`, method: "COD", amountMinor: 100, idempotencyKey: key() } })).rejects.toThrow();
    await expect(db.refund.create({ data: { ...base, number: `T-${key()}`, method: "GATEWAY", status: "SUCCEEDED", completedAt: new Date(), amountMinor: 100, idempotencyKey: key() } })).rejects.toThrow();
    expect(await db.refund.count({ where: { orderId: order.id } })).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Risk flags
// ---------------------------------------------------------------------------

describe("order risk flags (PRD §7)", () => {
  const order = async (p: string) => websiteOrder([[(await variantBySku(MUG)).id, 1]], { phone: p });
  const flags = (orderId: string) => db.orderRiskFlag.findMany({ where: { orderId }, orderBy: { kind: "asc" } });

  it("flags repeat cancellations from the shop's own records without touching the order", async () => {
    const p = phone();
    for (let i = 0; i < 2; i++) {
      const cancelled = await order(p);
      await changeOrderStatus(owner, cancelled.id, { to: "CANCELLED", cancelReason: "Customer unreachable" });
    }
    const o = await order(p);
    expect(await checkOrderRisk(owner, o.id)).toBe(1);
    const [flag] = await flags(o.id);
    expect(flag).toMatchObject({ kind: "REPEAT_CANCELLED", status: "OPEN", note: "2 other orders for this number were cancelled." });
    const after = await db.order.findUniqueOrThrow({ where: { id: o.id } });
    expect([after.status, after.paymentStatus]).toEqual([o.status, o.paymentStatus]);
    expect(await db.auditLog.count({ where: { action: "order.risk_checked", entityId: o.id } })).toBe(1);
    // Checking again keeps one flag per kind.
    await checkOrderRisk(owner, o.id);
    expect(await flags(o.id)).toHaveLength(1);
  });

  it("flags several open orders for one number, and an order close to the COD limit", async () => {
    const p = phone();
    await order(p);
    await order(p);
    const third = await order(p);
    expect(await checkOrderRisk(agent, third.id)).toBe(1);
    expect((await flags(third.id)).map((f) => [f.kind, f.note])).toEqual([["SEVERAL_OPEN_ORDERS", "3 open orders for this number, this one included."]]);

    const single = await order(phone());
    await db.businessSettings.update({ where: { businessId }, data: { codMaxOrderMinor: single.totalMinor } });
    try {
      expect(await checkOrderRisk(owner, single.id)).toBe(1);
      expect((await flags(single.id)).map((f) => f.kind)).toEqual(["HIGH_VALUE"]);
    } finally {
      await db.businessSettings.update({ where: { businessId }, data: { codMaxOrderMinor: null } });
    }
    const clean = await order(phone());
    expect(await checkOrderRisk(owner, clean.id)).toBe(0);
    expect(await flags(clean.id)).toEqual([]);
    expect(await db.auditLog.count({ where: { action: "order.risk_checked", entityId: clean.id } })).toBe(1);
  });

  it("keeps a decided kind decided, and resolves a flag once, also when two people resolve it together", async () => {
    const p = phone();
    for (let i = 0; i < 2; i++) await changeOrderStatus(owner, (await order(p)).id, { to: "CANCELLED", cancelReason: "Fake order" });
    const o = await order(p);
    await checkOrderRisk(owner, o.id);
    const [flag] = await flags(o.id);
    const other = await createStaffActor(businessId, "owner");
    const results = await Promise.allSettled([
      resolveRiskFlag(owner, o.id, flag!.id, { status: "CLEARED", note: "Called the customer, genuine" }),
      resolveRiskFlag(other, o.id, flag!.id, { status: "CONFIRMED", note: "Same address as the fake ones" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    const resolved = await db.orderRiskFlag.findUniqueOrThrow({ where: { id: flag!.id } });
    expect(["CLEARED", "CONFIRMED"]).toContain(resolved.status);
    expect(resolved.resolvedAt).not.toBeNull();
    expect(resolved.note).toMatch(/^2 other orders for this number were cancelled\.\n(Cleared|Confirmed) by /);
    // A new check finds the same facts but does not reopen or rewrite the decision.
    await checkOrderRisk(owner, o.id);
    expect(await db.orderRiskFlag.findUniqueOrThrow({ where: { id: flag!.id } })).toMatchObject({ status: resolved.status, note: resolved.note });
    await expect(resolveRiskFlag(owner, o.id, flag!.id, { status: "CLEARED", note: "Again" })).rejects.toBeInstanceOf(ConflictError);
    await expect(resolveRiskFlag(owner, o.id, flag!.id, { status: "OPEN", note: "Reopen" })).rejects.toBeInstanceOf(ZodError);
    await expect(resolveRiskFlag(owner, o.id, "no-such-flag", { status: "CLEARED", note: "Checked" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("keeps one manual flag per order that can be reopened after a decision", async () => {
    const o = await order(phone());
    await expect(flagOrder(owner, o.id, { note: "x" })).rejects.toBeInstanceOf(ZodError);
    await flagOrder(agent, o.id, { note: "Customer asked to ship to a different district" });
    await expect(flagOrder(owner, o.id, { note: "Second look" })).rejects.toMatchObject({ code: "ALREADY_FLAGGED" });
    const manual = await db.orderRiskFlag.findUniqueOrThrow({ where: { orderId_kind: { orderId: o.id, kind: "MANUAL" } } });
    await resolveRiskFlag(owner, o.id, manual.id, { status: "CONFIRMED", note: "Address does not exist" });
    await flagOrder(owner, o.id, { note: "Customer called back with a new address" });
    const reopened = await db.orderRiskFlag.findUniqueOrThrow({ where: { orderId_kind: { orderId: o.id, kind: "MANUAL" } } });
    expect(reopened).toMatchObject({ id: manual.id, status: "OPEN", note: "Customer called back with a new address", resolvedAt: null, resolvedById: null });
    expect(await db.auditLog.count({ where: { action: "order.risk_flagged", entityId: o.id } })).toBe(2);
    const listed = await listOrderRiskFlags(crm, o.id);
    expect(listed.available).toBe(true);
    expect(listed.flags.map((f) => [f.kind, f.status])).toEqual([["MANUAL", "OPEN"]]);
    await expect(flagOrder(owner, "no-such-order", { note: "Missing order" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("checks permissions and record scope", async () => {
    const o = await order(phone());
    await expect(checkOrderRisk(crm, o.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(flagOrder(crm, o.id, { note: "Looks odd" })).rejects.toBeInstanceOf(ForbiddenError);
    await flagOrder(owner, o.id, { note: "Looks odd" });
    const flag = await db.orderRiskFlag.findFirstOrThrow({ where: { orderId: o.id } });
    // Resolving needs orders.assign, which order agents do not have.
    await expect(resolveRiskFlag(agent, o.id, flag.id, { status: "CLEARED", note: "Fine" })).rejects.toBeInstanceOf(ForbiddenError);
    const scoped = await createStaffActor(businessId, "order_agent");
    await limitToAssigned(scoped);
    await expect(listOrderRiskFlags(scoped, o.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(checkOrderRisk(scoped, o.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(flagOrder(scoped, o.id, { note: "Not mine" })).rejects.toBeInstanceOf(NotFoundError);
    expect(await db.orderRiskFlag.count({ where: { orderId: o.id } })).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Packing slip (/admin/orders/[id]/packing-slip: getAdminOrder + getStoreIdentity + recordPiiAccess)
// ---------------------------------------------------------------------------

describe("packing slip data", () => {
  async function slipOrder() {
    const mug = await variantBySku(MUG);
    const tee = await variantByPrefix("TEE-CREW");
    return websiteOrder([[mug.id, 2], [tee.id, 1]], { note: "Ring the bell twice" });
  }

  it("lists every item and unit with the full address for staff with customers.pii", async () => {
    const o = await slipOrder();
    const [slip, store] = await Promise.all([getAdminOrder(owner, o.id), getStoreIdentity(businessId)]);
    expect(store.storeName).toBe("Test Store");
    expect(slip.items.map((i) => [i.sku, i.quantity]).sort()).toEqual([[MUG, 2], [(await variantByPrefix("TEE-CREW")).sku, 1]].sort());
    expect(slip.items.reduce((n, i) => n + i.quantity, 0)).toBe(3);
    expect(slip.items.every((i) => i.productTitle.length > 0)).toBe(true);
    expect(slip.addressDisplay).toMatchObject({ addressLine: "House 9, Road 4", upazila: "Mirpur", district: "dhaka" });
    expect(slip.contactPhoneDisplay).toBe(o.contactPhoneE164);
    expect(slip.customerNote).toBe("Ring the bell twice");

    await db.businessSettings.update({ where: { businessId }, data: { supportPhone: "01700000000" } });
    expect((await getStoreIdentity(businessId)).supportPhone).toBe("01700000000");
  });

  it("masks the address and phone for staff without customers.pii, and records PII views once per day", async () => {
    const o = await slipOrder();
    const operator = await createStaffActor(businessId, "courier_operator");
    const slip = await getAdminOrder(operator, o.id);
    expect(slip.items.reduce((n, i) => n + i.quantity, 0)).toBe(3);
    expect(slip.addressDisplay.addressLine).toMatch(/requires customer PII permission/);
    expect(slip.contactPhoneDisplay).toContain("•");
    expect(slip.contactPhoneDisplay).not.toContain(o.contactPhoneE164.slice(-8, -2));
    expect(String(slip.addressDisplay.phone)).toContain("•");

    await recordPiiAccess(operator, "Order", o.id);
    await Promise.all([recordPiiAccess(owner, "Order", o.id), recordPiiAccess(owner, "Order", o.id)]);
    await recordPiiAccess(owner, "Order", o.id);
    expect(await db.auditLog.count({ where: { action: "customer.pii_viewed", entityId: o.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "customer.pii_viewed", entityId: o.id, actorId: operator.userId } })).toBe(0);
  });

  it("needs orders.view and respects record scope", async () => {
    const o = await slipOrder();
    const marketing = await createStaffActor(businessId, "marketing_manager");
    await expect(getAdminOrder(marketing, o.id)).rejects.toBeInstanceOf(ForbiddenError);
    const scoped = await createStaffActor(businessId, "order_agent");
    await limitToAssigned(scoped);
    await expect(getAdminOrder(scoped, o.id)).rejects.toBeInstanceOf(NotFoundError);
    await db.orderAssignment.create({ data: { orderId: o.id, assigneeId: scoped.userId } });
    expect((await getAdminOrder(scoped, o.id)).id).toBe(o.id);
    await expect(getAdminOrder(owner, "no-such-order")).rejects.toBeInstanceOf(NotFoundError);
  });
});

// ---------------------------------------------------------------------------
// Damaged stock
// ---------------------------------------------------------------------------

describe("damaged stock figure", () => {
  const row = async (actor: StaffActor, sku: string) => (await listStock(actor, { q: sku })).rows.find((r) => r.sku === sku)!;

  it("never writes off units reserved for orders, and keeps on hand, reserved, available and damaged apart", async () => {
    const v = await variantByPrefix("KRT-CLASSIC", 1); // opening balance 4
    await websiteOrder([[v.id, 3]]);
    expect(await row(owner, v.sku)).toMatchObject({ onHand: 4, reserved: 3, available: 1, damaged: 0 });
    await expect(adjustStock(owner, { variantId: v.id, quantity: 2, reason: "DAMAGED" })).rejects.toBeInstanceOf(ZodError);
    await expect(adjustStock(owner, { variantId: v.id, quantity: -2, reason: "DAMAGED", note: "Water damage" })).rejects.toBeInstanceOf(InsufficientStockError);
    expect(await db.stockMovement.count({ where: { variantId: v.id, type: "DAMAGE" } })).toBe(0);
    await adjustStock(owner, { variantId: v.id, quantity: -1, reason: "DAMAGED", note: "Water damage" });
    expect(await row(owner, v.sku)).toMatchObject({ onHand: 3, reserved: 3, available: 0, damaged: 1, status: "out" });
    expect((await listStock(owner, { q: v.sku, filter: "damaged" })).rows.map((r) => r.variantId)).toEqual([v.id]);
    expect(await db.stockMovement.count({ where: { variantId: v.id, type: "DAMAGE" } })).toBe(1);
  });

  it("refuses a write-off from a stale form", async () => {
    const v = await variantByPrefix("KRT-CLASSIC", 0); // opening balance 50, nothing reserved
    const before = await row(owner, v.sku);
    await expect(adjustStock(owner, { variantId: v.id, quantity: -1, reason: "DAMAGED", seenOnHand: before.onHand + 1 })).rejects.toBeInstanceOf(ConflictError);
    expect(await row(owner, v.sku)).toMatchObject({ onHand: before.onHand, damaged: before.damaged });
    expect(await db.stockMovement.count({ where: { variantId: v.id, type: "DAMAGE" } })).toBe(0);
  });

  it("counts units returned damaged in the main warehouse, but not for warehouse-limited staff", async () => {
    const v = await variantByPrefix("KRT-CLASSIC", 0);
    const o = await websiteOrder([[v.id, 2]]);
    await shipAndDeliver(o.id);
    const item = await db.orderItem.findFirstOrThrow({ where: { orderId: o.id } });
    const before = await row(owner, v.sku);
    const ret = await createReturn(owner, o.id, { reason: "Torn seams", lines: [{ orderItemId: item.id, quantity: 2 }] });
    await approveReturn(owner, ret.id, {});
    await completeReturn(owner, ret.id, { conditions: { [item.id]: "DAMAGED" }, resolution: "NO_REFUND" });
    const after = await row(owner, v.sku);
    expect(after.damaged).toBe(before.damaged + 2);
    expect([after.onHand, after.reserved]).toEqual([before.onHand, before.reserved]);

    const main = await db.warehouse.findFirstOrThrow({ where: { businessId, isDefault: true } });
    const limited = await createStaffActor(businessId, "inventory_operator");
    await limitToWarehouses(limited, [main.id]);
    expect((await row(limited, v.sku)).damaged).toBe(before.damaged);
  });
});

// ---------------------------------------------------------------------------
// Stock transfers
// ---------------------------------------------------------------------------

describe("stock transfers between warehouses (Gate 9, module transfers)", () => {
  let main: { id: string };
  let second: { id: string };
  let third: { id: string };
  let closed: { id: string };
  let tee: { id: string; sku: string };
  let mug: { id: string; sku: string };

  const balance = async (warehouseId: string, variantId: string) => (await db.stockBalance.findUnique({ where: { warehouseId_variantId: { warehouseId, variantId } } }))?.onHand ?? 0;
  const items = (transferId: string) => db.stockTransferItem.findMany({ where: { transferId }, orderBy: { variantId: "asc" } });

  beforeAll(async () => {
    main = await db.warehouse.findFirstOrThrow({ where: { businessId, isDefault: true } });
    second = await db.warehouse.create({ data: { businessId, code: "WH-2", name: "Chattogram" } });
    third = await db.warehouse.create({ data: { businessId, code: "WH-3", name: "Sylhet" } });
    closed = await db.warehouse.create({ data: { businessId, code: "WH-OLD", name: "Closed depot", isActive: false } });
    tee = await variantByPrefix("TEE-CREW");
    mug = await variantBySku(MUG);
  });

  it("is refused while the module is off, and needs inventory.transfer", async () => {
    await expect(listTransfers(owner, {})).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await expect(createTransfer(owner, { fromWarehouseId: main.id, toWarehouseId: second.id, items: [{ variantId: tee.id, quantity: 1 }] })).rejects.toMatchObject({ code: "MODULE_DISABLED" });
    await db.featureFlag.create({ data: { businessId, moduleKey: "transfers", enabled: true } });
    const operator = await createStaffActor(businessId, "inventory_operator");
    await expect(createTransfer(operator, { fromWarehouseId: main.id, toWarehouseId: second.id, items: [{ variantId: tee.id, quantity: 1 }] })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await db.stockTransfer.count({ where: { businessId } })).toBe(0);
  });

  it("validates warehouses, items and the unreserved stock at the source", async () => {
    const ok = { fromWarehouseId: main.id, toWarehouseId: second.id };
    await expect(createTransfer(owner, { ...ok, toWarehouseId: main.id, items: [{ variantId: tee.id, quantity: 1 }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(createTransfer(owner, { ...ok, toWarehouseId: closed.id, items: [{ variantId: tee.id, quantity: 1 }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(createTransfer(owner, { ...ok, items: [{ variantId: tee.id, quantity: 1 }, { variantId: tee.id, quantity: 2 }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(createTransfer(owner, { ...ok, items: [] })).rejects.toBeInstanceOf(ZodError);
    await expect(createTransfer(owner, { ...ok, items: [{ variantId: tee.id, quantity: 0 }] })).rejects.toBeInstanceOf(ZodError);
    await expect(createTransfer(owner, { ...ok, items: [{ variantId: "no-such-variant", quantity: 1 }] })).rejects.toBeInstanceOf(ValidationError);
    const available = (await stockOf(tee.id)).available;
    const tooMany = await createTransfer(owner, { ...ok, items: [{ variantId: tee.id, quantity: available + 1 }] }).catch((e: unknown) => e);
    expect(tooMany).toBeInstanceOf(ValidationError);
    expect((tooMany as ValidationError).fieldErrors["items.0.quantity"]).toBe(`Only ${available} available`);
    expect(await db.stockTransfer.count({ where: { businessId } })).toBe(0);
  });

  it("moves stock out on dispatch and in on receipt, with every shortage returned or recorded as lost", async () => {
    const teeMain = await balance(main.id, tee.id);
    const mugMain = await balance(main.id, mug.id);
    const t = await createTransfer(owner, { fromWarehouseId: main.id, toWarehouseId: second.id, note: "Weekly top-up", items: [{ variantId: tee.id, quantity: 5 }, { variantId: mug.id, quantity: 4 }] });
    expect(t).toMatchObject({ status: "DRAFT", createdById: owner.userId });
    expect(t.number).toMatch(/^TRF-\d{6}$/);
    expect([await balance(main.id, tee.id), await balance(main.id, mug.id)]).toEqual([teeMain, mugMain]);

    expect(await dispatchTransfer(owner, t.id)).toBe(t.number);
    expect(await db.stockTransfer.findUniqueOrThrow({ where: { id: t.id } })).toMatchObject({ status: "IN_TRANSIT", dispatchedById: owner.userId });
    expect([await balance(main.id, tee.id), await balance(main.id, mug.id)]).toEqual([teeMain - 5, mugMain - 4]);
    expect(await db.stockMovement.count({ where: { sourceType: "StockTransfer", sourceId: t.id, type: "TRANSFER_OUT", warehouseId: main.id } })).toBe(2);
    await expect(dispatchTransfer(owner, t.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(cancelTransfer(owner, t.id, { reason: "Too late to cancel" })).rejects.toBeInstanceOf(ConflictError);

    const [a, b] = await items(t.id);
    const line = (itemId: string, receivedQty: string, shortage = "") => ({ itemId, receivedQty, shortage });
    const teeItem = [a!, b!].find((i) => i.variantId === tee.id)!;
    const mugItem = [a!, b!].find((i) => i.variantId === mug.id)!;
    // Invalid receipts are rolled back completely: still in transit, nothing at the destination.
    const noChoice = await receiveTransfer(owner, t.id, { reason: "", lines: [line(teeItem.id, "3"), line(mugItem.id, "4")] }).catch((e: unknown) => e);
    expect(noChoice).toBeInstanceOf(ValidationError);
    expect((noChoice as ValidationError).fieldErrors[`shortage.${teeItem.id}`]).toBe("Choose what happened to 2 missing");
    await expect(receiveTransfer(owner, t.id, { lines: [line(teeItem.id, "6"), line(mugItem.id, "4")] })).rejects.toBeInstanceOf(ValidationError);
    await expect(receiveTransfer(owner, t.id, { reason: "", lines: [line(teeItem.id, "3", "RETURN"), line(mugItem.id, "4")] })).rejects.toBeInstanceOf(ValidationError);
    await expect(receiveTransfer(owner, t.id, { lines: [line(teeItem.id, "5")] })).rejects.toBeInstanceOf(ValidationError);
    await expect(receiveTransfer(owner, t.id, { lines: [line(teeItem.id, "-1"), line(mugItem.id, "4")] })).rejects.toBeInstanceOf(ZodError);
    expect((await db.stockTransfer.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("IN_TRANSIT");
    expect([await balance(second.id, tee.id), await balance(second.id, mug.id)]).toEqual([0, 0]);

    await receiveTransfer(owner, t.id, { reason: "Box torn in transit", lines: [line(teeItem.id, "3", "RETURN"), line(mugItem.id, "3", "LOST")] });
    expect([await balance(second.id, tee.id), await balance(second.id, mug.id)]).toEqual([3, 3]);
    expect([await balance(main.id, tee.id), await balance(main.id, mug.id)]).toEqual([teeMain - 3, mugMain - 4]);
    expect((await items(t.id)).map((i) => i.receivedQty)).toEqual([3, 3]);
    const received = await db.stockTransfer.findUniqueOrThrow({ where: { id: t.id } });
    expect(received).toMatchObject({ status: "RECEIVED", receivedById: owner.userId });
    expect(received.note).toContain("Weekly top-up");
    expect(received.note).toContain(`Returned to source: 2× ${tee.sku}`);
    expect(received.note).toContain(`Recorded as lost: 1× ${mug.sku}`);
    expect(await db.auditLog.count({ where: { action: "transfer.shortage_lost", entityId: t.id } })).toBe(1);
    const view = await getTransfer(owner, t.id);
    expect(view.items.find((i) => i.sku === tee.sku)).toMatchObject({ quantity: 5, receivedQty: 3, returnedQty: 2, lostQty: 0 });
    expect(view.items.find((i) => i.sku === mug.sku)).toMatchObject({ quantity: 4, receivedQty: 3, returnedQty: 0, lostQty: 1 });
    await expect(receiveTransfer(owner, t.id, { lines: [line(teeItem.id, "5"), line(mugItem.id, "4")] })).rejects.toBeInstanceOf(ConflictError);
  });

  it("never dispatches units reserved for orders after the draft was made, and cancels drafts only", async () => {
    const available = (await stockOf(tee.id)).available;
    const t = await createTransfer(owner, { fromWarehouseId: main.id, toWarehouseId: second.id, items: [{ variantId: tee.id, quantity: available }] });
    // A draft holds nothing: the shop keeps selling.
    await websiteOrder([[tee.id, 1]]);
    await expect(dispatchTransfer(owner, t.id)).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK" });
    expect((await db.stockTransfer.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("DRAFT");
    expect(await db.stockMovement.count({ where: { sourceType: "StockTransfer", sourceId: t.id } })).toBe(0);
    expect((await stockOf(tee.id)).available).toBe(available - 1);
    await expect(cancelTransfer(owner, t.id, { reason: "x" })).rejects.toBeInstanceOf(ZodError);
    await cancelTransfer(owner, t.id, { reason: "Order came in first" });
    expect((await db.stockTransfer.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("CANCELLED");
    expect(await db.auditLog.count({ where: { action: "transfer.cancelled", entityId: t.id } })).toBe(1);
    await expect(dispatchTransfer(owner, t.id)).rejects.toBeInstanceOf(ConflictError);
    await expect(cancelTransfer(owner, t.id, { reason: "Twice" })).rejects.toBeInstanceOf(ConflictError);
  });

  it("dispatches once when two people press dispatch together", async () => {
    const before = await balance(main.id, mug.id);
    const t = await createTransfer(owner, { fromWarehouseId: main.id, toWarehouseId: third.id, items: [{ variantId: mug.id, quantity: 2 }] });
    const results = await Promise.allSettled([dispatchTransfer(owner, t.id), dispatchTransfer(owner, t.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    expect(await db.stockMovement.count({ where: { sourceType: "StockTransfer", sourceId: t.id, type: "TRANSFER_OUT" } })).toBe(1);
    expect(await balance(main.id, mug.id)).toBe(before - 2);
  });

  it("limits warehouse-scoped staff to transfers touching their warehouses, and each side to its own staff", async () => {
    const limited = await createStaffActor(businessId, "store_admin");
    await limitToWarehouses(limited, [second.id]);
    await expect(createTransfer(limited, { fromWarehouseId: main.id, toWarehouseId: second.id, items: [{ variantId: mug.id, quantity: 1 }] })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });

    const toThem = await createTransfer(owner, { fromWarehouseId: main.id, toWarehouseId: second.id, items: [{ variantId: mug.id, quantity: 1 }] });
    const elsewhere = await createTransfer(owner, { fromWarehouseId: main.id, toWarehouseId: third.id, items: [{ variantId: mug.id, quantity: 1 }] });
    const view = await getTransfer(limited, toThem.id);
    expect([view.sourceAllowed, view.destinationAllowed]).toEqual([false, true]);
    await expect(getTransfer(limited, elsewhere.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(dispatchTransfer(limited, elsewhere.id)).rejects.toBeInstanceOf(NotFoundError);
    expect((await listTransfers(limited, {})).rows.map((r) => r.id)).not.toContain(elsewhere.id);
    // The source side dispatches, the destination side receives.
    await expect(dispatchTransfer(limited, toThem.id)).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await dispatchTransfer(owner, toThem.id);
    const [item] = await items(toThem.id);
    // Returning a shortage to the source needs the source warehouse too.
    await expect(receiveTransfer(limited, toThem.id, { reason: "Not in the box", lines: [{ itemId: item!.id, receivedQty: "0", shortage: "RETURN" }] })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    const before = await balance(second.id, mug.id);
    await receiveTransfer(limited, toThem.id, { lines: [{ itemId: item!.id, receivedQty: "1" }] });
    expect(await balance(second.id, mug.id)).toBe(before + 1);
    expect((await db.stockTransfer.findUniqueOrThrow({ where: { id: toThem.id } })).receivedById).toBe(limited.userId);
  });
});

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

describe("courier and payment webhooks", () => {
  const TOKEN = "steadfast-test-token-123";
  const PASSWORD = "ssl-test-password";
  const courierUrl = new URL("https://shop.example.test/api/webhooks/couriers/steadfast");
  let consignmentId: string;
  let shipmentId: string;

  const connectSteadfast = () => {
    process.env.INTEGRATIONS_ENABLED = "true";
    process.env.STEADFAST_API_KEY = "test-api-key";
    process.env.STEADFAST_SECRET_KEY = "test-secret-key";
    process.env.STEADFAST_WEBHOOK_TOKEN = TOKEN;
  };
  const courierRequest = (body: unknown, token: string | null = TOKEN) => ({
    headers: new Headers(token === null ? {} : { authorization: `Bearer ${token}` }),
    url: courierUrl,
    rawBody: typeof body === "string" ? body : JSON.stringify(body),
  });
  const statusBody = (consignment: string, status: string, at = "2026-12-01 10:00:00") => ({ notification_type: "delivery_status", consignment_id: consignment, status, updated_at: at });

  const signedSslBody = (tranId: string, password = PASSWORD) => {
    const params = new URLSearchParams({ tran_id: tranId, val_id: `VAL-${tranId}`, status: "VALID", verify_key: "status,tran_id,val_id" });
    params.set("verify_sign", sslcommerzSignature(params, password)!);
    return params.toString();
  };

  beforeAll(async () => {
    // Booked by hand while the courier is still UNCONFIGURED, then connected (as a successful check would).
    const o = await websiteOrder([[(await variantBySku(MUG)).id, 1]]);
    for (const to of ["CONFIRMED", "PROCESSING", "PACKED"]) await changeOrderStatus(owner, o.id, { to });
    const steadfast = await db.courierProvider.findUniqueOrThrow({ where: { businessId_code: { businessId, code: "steadfast" } } });
    consignmentId = `SF-C-${key().slice(0, 10)}`;
    await bookShipment(owner, o.id, { providerId: steadfast.id, trackingCode: `SF-${key().slice(0, 8)}`, consignmentId, codAmount: "", charge: "" });
    shipmentId = (await db.shipment.findFirstOrThrow({ where: { orderId: o.id } })).id;
  });

  it("answers not_found unless the courier is known, connected and has a webhook secret", async () => {
    const body = statusBody(consignmentId, "delivered");
    connectSteadfast();
    // The provider row is still UNCONFIGURED.
    expect(await receiveCourierWebhook(businessId, "steadfast", courierRequest(body))).toEqual({ result: "not_found" });
    await db.courierProvider.updateMany({ where: { businessId, code: "steadfast" }, data: { apiStatus: "ACTIVE", credentialRef: "STEADFAST_API_KEY", verifiedAt: new Date() } });
    expect(await receiveCourierWebhook(businessId, "dhl", courierRequest(body))).toEqual({ result: "not_found" });
    expect(await receiveCourierWebhook(businessId, "pathao", courierRequest(body))).toEqual({ result: "not_found" });
    delete process.env.INTEGRATIONS_ENABLED;
    expect(await receiveCourierWebhook(businessId, "steadfast", courierRequest(body))).toEqual({ result: "not_found" });
    connectSteadfast();
    delete process.env.STEADFAST_WEBHOOK_TOKEN;
    expect(await receiveCourierWebhook(businessId, "steadfast", courierRequest(body))).toEqual({ result: "not_found" });
    connectSteadfast();
    delete process.env.STEADFAST_SECRET_KEY;
    expect(await receiveCourierWebhook(businessId, "steadfast", courierRequest(body))).toEqual({ result: "not_found" });
    expect(await db.webhookEvent.count({ where: { businessId } })).toBe(0);
  });

  it("refuses a missing or wrong token and unreadable bodies, storing nothing", async () => {
    connectSteadfast();
    const body = statusBody(consignmentId, "delivered");
    expect(await receiveCourierWebhook(businessId, "steadfast", courierRequest(body, null))).toEqual({ result: "unauthorized" });
    expect(await receiveCourierWebhook(businessId, "steadfast", courierRequest(body, "wrong-token"))).toEqual({ result: "unauthorized" });
    expect(await receiveCourierWebhook(businessId, "steadfast", courierRequest("{not json"))).toEqual({ result: "invalid" });
    expect(await receiveCourierWebhook(businessId, "steadfast", courierRequest({ status: "delivered" }))).toEqual({ result: "invalid" });
    // A text-only notice is accepted and needs nothing stored.
    expect(await receiveCourierWebhook(businessId, "steadfast", courierRequest({ notification_type: "tracking_update", consignment_id: consignmentId, tracking_message: "Arrived at hub" }))).toEqual({ result: "accepted", eventId: null });
    expect(await db.webhookEvent.count({ where: { businessId } })).toBe(0);
  });

  it("stores a repeated event once and processes it once", async () => {
    connectSteadfast();
    const req = courierRequest(statusBody(consignmentId, "delivered"));
    const [a, b] = await Promise.all([receiveCourierWebhook(businessId, "steadfast", req), receiveCourierWebhook(businessId, "steadfast", req)]);
    expect(a).toMatchObject({ result: "accepted" });
    const eventId = (a as { eventId: string | null }).eventId!;
    expect(eventId).toBeTruthy();
    expect(b).toEqual({ result: "accepted", eventId });
    const stored = await db.webhookEvent.findMany({ where: { businessId, provider: "steadfast" } });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ kind: "COURIER_STATUS", status: "RECEIVED", attempts: 0 });
    // Only parcel references and the status are kept: no customer details, no amounts.
    expect(Object.keys(stored[0]!.payload as object).sort()).toEqual(["consignmentId", "exceptionKind", "mapped", "occurredAt", "status", "trackingCode", "updateId"]);

    expect(await processWebhookEvent(eventId)).toBe("PROCESSED");
    expect(await processWebhookEvent(eventId)).toBe("SKIPPED");
    expect((await db.shipment.findUniqueOrThrow({ where: { id: shipmentId } })).status).toBe("DELIVERED");
    expect(await db.shipmentEvent.count({ where: { shipmentId, source: "WEBHOOK" } })).toBe(1);
    expect(await db.webhookEvent.findUniqueOrThrow({ where: { id: eventId } })).toMatchObject({ status: "PROCESSED", attempts: 1, error: null });
    // The courier retries after we processed it: nothing new is stored or done.
    expect(await receiveCourierWebhook(businessId, "steadfast", req)).toEqual({ result: "accepted", eventId: null });
    expect(await db.webhookEvent.count({ where: { businessId, provider: "steadfast" } })).toBe(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("ignores an update that matches no parcel", async () => {
    connectSteadfast();
    const res = await receiveCourierWebhook(businessId, "steadfast", courierRequest(statusBody("SF-UNKNOWN-1", "delivered")));
    const eventId = (res as { eventId: string | null }).eventId!;
    expect(await processWebhookEvent(eventId)).toBe("IGNORED");
    expect(await db.webhookEvent.findUniqueOrThrow({ where: { id: eventId } })).toMatchObject({ status: "IGNORED", error: "No parcel matches" });
  });

  it("verifies payment callbacks with the gateway's signature and never trusts or fetches from them", async () => {
    process.env.INTEGRATIONS_ENABLED = "true";
    process.env.SSLCOMMERZ_STORE_ID = "teststore";
    process.env.SSLCOMMERZ_STORE_PASSWORD = PASSWORD;
    const tranId = `unknown-${key().slice(0, 12)}`;
    const body = signedSslBody(tranId);
    expect(await receivePaymentWebhook(businessId, "paypal", { headers: new Headers(), rawBody: body })).toEqual({ result: "not_found" });
    expect(await receivePaymentWebhook(businessId, "nagad", { headers: new Headers(), rawBody: body })).toEqual({ result: "not_found" });
    // Credentials alone are not a connection: no verified integration reference yet.
    expect(await receivePaymentWebhook(businessId, "sslcommerz", { headers: new Headers(), rawBody: body })).toEqual({ result: "not_found" });
    // bKash needs its SNS topic: without it nothing is fetched or stored.
    expect(await receivePaymentWebhook(businessId, "bkash", { headers: new Headers(), rawBody: "{}" })).toEqual({ result: "not_found" });

    await db.integrationCredentialReference.create({ data: { businessId, kind: "PAYMENT", adapter: "sslcommerz", status: "SANDBOX", credentialRef: "SSLCOMMERZ_STORE_ID", verifiedAt: new Date() } });
    expect(await receivePaymentWebhook(businessId, "sslcommerz", { headers: new Headers(), rawBody: signedSslBody(tranId, "another-password") })).toEqual({ result: "unauthorized" });
    expect(await receivePaymentWebhook(businessId, "sslcommerz", { headers: new Headers(), rawBody: body.replace(/status=VALID/, "status=FAILED") })).toEqual({ result: "unauthorized" });
    expect(await db.webhookEvent.count({ where: { businessId, provider: "sslcommerz" } })).toBe(0);

    const first = await receivePaymentWebhook(businessId, "sslcommerz", { headers: new Headers(), rawBody: body });
    const again = await receivePaymentWebhook(businessId, "sslcommerz", { headers: new Headers(), rawBody: body });
    expect(first).toMatchObject({ result: "accepted" });
    expect(again).toEqual(first);
    const stored = await db.webhookEvent.findMany({ where: { businessId, provider: "sslcommerz" } });
    expect(stored).toHaveLength(1);
    expect(stored[0]!.payload).toEqual({ merchantRef: tranId, status: "VALID" });

    // Unknown payment: ignored before any gateway call.
    expect(await processWebhookEvent(stored[0]!.id)).toBe("IGNORED");
    expect(await db.webhookEvent.findUniqueOrThrow({ where: { id: stored[0]!.id } })).toMatchObject({ status: "IGNORED", error: "Unknown payment" });
    expect(await db.paymentTransaction.count({ where: { businessId, kind: "CALLBACK" } })).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("leaves the retry job idle while integrations are off", async () => {
    // Old enough for the retry job (past the claim lease), so only the integrations switch can keep it idle.
    const waiting = await db.webhookEvent.create({ data: { businessId, provider: "steadfast", kind: "COURIER_STATUS", externalId: `retry-${key()}`, payload: { consignmentId: "SF-NONE" }, updatedAt: new Date(Date.now() - 10 * 60_000) } });
    delete process.env.INTEGRATIONS_ENABLED;
    expect(await processPendingWebhooks(businessId)).toEqual({ skipped: true, processed: 0, ignored: 0, failed: 0 });
    expect(await db.webhookEvent.findUniqueOrThrow({ where: { id: waiting.id } })).toMatchObject({ status: "RECEIVED", attempts: 0 });
    // With integrations on, the same job does pick it up (no parcel matches, so it is ignored; nothing is fetched).
    process.env.INTEGRATIONS_ENABLED = "true";
    expect(await processPendingWebhooks(businessId)).toMatchObject({ skipped: false });
    expect(await db.webhookEvent.findUniqueOrThrow({ where: { id: waiting.id } })).toMatchObject({ status: "IGNORED", attempts: 1 });
    delete process.env.INTEGRATIONS_ENABLED;
    // Events that are only kept for staff are never processed.
    const kept = await db.webhookEvent.create({ data: { businessId, provider: "bkash", kind: "SNS_SUBSCRIPTION", externalId: `sub-${key()}`, payload: {} } });
    expect(await processWebhookEvent(kept.id)).toBe("SKIPPED");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Integration settings (D-055)
// ---------------------------------------------------------------------------

describe("integration settings stay UNCONFIGURED without credentials (D-055)", () => {
  const rowsOf = async (actor: StaffActor) => (await listIntegrations(actor)).rows;

  it("shows every courier and gateway UNCONFIGURED, even with a stored ACTIVE or SANDBOX row", async () => {
    await db.courierProvider.updateMany({ where: { businessId, code: "steadfast" }, data: { apiStatus: "ACTIVE", credentialRef: "STEADFAST_API_KEY", verifiedAt: new Date() } });
    await db.integrationCredentialReference.upsert({
      where: { businessId_kind_adapter: { businessId, kind: "PAYMENT", adapter: "sslcommerz" } },
      create: { businessId, kind: "PAYMENT", adapter: "sslcommerz", status: "SANDBOX", credentialRef: "SSLCOMMERZ_STORE_ID", verifiedAt: new Date() },
      update: { status: "SANDBOX", credentialRef: "SSLCOMMERZ_STORE_ID", verifiedAt: new Date() },
    });
    const listed = await listIntegrations(owner);
    expect(listed.enabled).toBe(false);
    const providers = listed.rows.filter((r) => r.group === "Couriers" || r.group === "Online payment");
    expect(providers.length).toBe(Object.keys(COURIER_ADAPTERS).length + Object.keys(PAYMENT_GATEWAYS).length);
    for (const r of providers) {
      expect(r.status).toBe("UNCONFIGURED");
      expect(r.missingEnv).toEqual([...r.requiredEnv]);
    }
    expect(providers.find((r) => r.key === "payment-sslcommerz")!.reference).toMatchObject({ storedStatus: "SANDBOX", canCheck: false });
    for (const r of listed.rows.filter((x) => x.group === "Other")) expect(r.status).toBe("UNCONFIGURED");
    // The stored rows themselves are left alone.
    expect((await db.courierProvider.findUniqueOrThrow({ where: { businessId_code: { businessId, code: "steadfast" } } })).apiStatus).toBe("ACTIVE");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("stays UNCONFIGURED with credentials while INTEGRATIONS_ENABLED is off, and a check calls nothing", async () => {
    process.env.SSLCOMMERZ_STORE_ID = "teststore";
    process.env.SSLCOMMERZ_STORE_PASSWORD = "ssl-test-password";
    const ssl = (await rowsOf(owner)).find((r) => r.key === "payment-sslcommerz")!;
    expect(ssl).toMatchObject({ status: "UNCONFIGURED", missingEnv: [] });
    expect(ssl.reason).toMatch(/INTEGRATIONS_ENABLED/);
    const before = await db.integrationCredentialReference.findUniqueOrThrow({ where: { businessId_kind_adapter: { businessId, kind: "PAYMENT", adapter: "sslcommerz" } } });
    await expect(checkIntegration(owner, { kind: "PAYMENT", adapter: "sslcommerz", environment: "SANDBOX" })).rejects.toMatchObject({ code: "UNCONFIGURED" });
    await expect(setIntegrationStatus(owner, { kind: "PAYMENT", adapter: "sslcommerz", status: "ACTIVE" })).rejects.toMatchObject({ code: "UNCONFIGURED" });
    const after = await db.integrationCredentialReference.findUniqueOrThrow({ where: { id: before.id } });
    expect([after.status, after.lastCheckAt, after.updatedAt]).toEqual([before.status, before.lastCheckAt, before.updatedAt]);
    expect(await db.auditLog.count({ where: { action: "integration.checked" } })).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("can always disable, never switch on without a real check, and refuses what is not built", async () => {
    await expect(checkIntegration(owner, { kind: "PAYMENT", adapter: "bkash", environment: "SANDBOX" })).rejects.toMatchObject({ code: "UNCONFIGURED" });
    await expect(setIntegrationStatus(owner, { kind: "PAYMENT", adapter: "bkash", status: "SANDBOX" })).rejects.toMatchObject({ code: "UNCONFIGURED" });
    expect(await db.integrationCredentialReference.count({ where: { businessId, adapter: "bkash" } })).toBe(0);

    await setIntegrationStatus(owner, { kind: "PAYMENT", adapter: "bkash", status: "DISABLED" });
    await setIntegrationStatus(owner, { kind: "PAYMENT", adapter: "bkash", status: "DISABLED" });
    const row = await db.integrationCredentialReference.findUniqueOrThrow({ where: { businessId_kind_adapter: { businessId, kind: "PAYMENT", adapter: "bkash" } } });
    expect(row).toMatchObject({ status: "DISABLED", credentialRef: null, verifiedAt: null });
    expect(await db.auditLog.count({ where: { action: "integration.status_changed", entityId: row.id } })).toBe(1);
    expect((await rowsOf(owner)).find((r) => r.key === "payment-bkash")!.status).toBe("DISABLED");

    await expect(setIntegrationStatus(owner, { kind: "META", adapter: "meta", status: "ACTIVE" })).rejects.toMatchObject({ code: "NOT_BUILT" });
    await expect(checkIntegration(owner, { kind: "META", adapter: "meta", environment: "ACTIVE" })).rejects.toMatchObject({ code: "NOT_BUILT" });
    await expect(setIntegrationStatus(owner, { kind: "PAYMENT", adapter: "paypal", status: "DISABLED" })).rejects.toMatchObject({ code: "UNKNOWN_INTEGRATION" });
    await expect(setIntegrationStatus(owner, { kind: "PAYMENT", adapter: "Not Valid!", status: "DISABLED" })).rejects.toBeInstanceOf(ZodError);
    await expect(setIntegrationStatus(owner, { kind: "PAYMENT", adapter: "bkash", status: "UNCONFIGURED" })).rejects.toBeInstanceOf(ZodError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("needs settings permissions", async () => {
    await expect(listIntegrations(finance)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(checkIntegration(crm, { kind: "PAYMENT", adapter: "sslcommerz", environment: "SANDBOX" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setIntegrationStatus(agent, { kind: "PAYMENT", adapter: "sslcommerz", status: "DISABLED" })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await db.integrationCredentialReference.findUniqueOrThrow({ where: { businessId_kind_adapter: { businessId, kind: "PAYMENT", adapter: "sslcommerz" } } })).status).toBe("SANDBOX");
  });

  it("is guarded by the database: no SANDBOX or ACTIVE status without a verified credential name", async () => {
    await expect(db.integrationCredentialReference.create({ data: { businessId, kind: "PAYMENT", adapter: "nagad", status: "ACTIVE", credentialRef: "NAGAD_MERCHANT_ID" } })).rejects.toThrow();
    await expect(db.integrationCredentialReference.create({ data: { businessId, kind: "PAYMENT", adapter: "nagad", status: "SANDBOX", verifiedAt: new Date() } })).rejects.toThrow();
    // A credential reference is the NAME of an environment variable, never a secret value.
    await expect(db.integrationCredentialReference.create({ data: { businessId, kind: "PAYMENT", adapter: "nagad", credentialRef: "sk_live_abc123" } })).rejects.toThrow();
    await expect(db.courierProvider.updateMany({ where: { businessId, code: "redx" }, data: { apiStatus: "ACTIVE" } })).rejects.toThrow();
    expect(await db.integrationCredentialReference.count({ where: { businessId, adapter: "nagad" } })).toBe(0);
    expect((await db.courierProvider.findUniqueOrThrow({ where: { businessId_code: { businessId, code: "redx" } } })).apiStatus).toBe("UNCONFIGURED");
  });
});
