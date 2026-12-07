/**
 * Gate 6 against a real Postgres (TEST_DATABASE_URL only; the suite resets it): couriers and
 * shipments, COD remittance and charges, the outbox worker, messaging and consent, reservation
 * expiry, permissions and audit. MVP 6 (manual courier, COD independent of delivery) and MVP 11
 * (unconfigured integrations never claim sent or delivered).
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { DomainError, ForbiddenError, ValidationError } from "@/lib/errors";
import { claimOutboxBatch, OUTBOX_HANDLERS, processOutboxBatch, recoverStaleOutboxEvents } from "@/jobs/outbox";
import { runDueJobs, SCHEDULED_JOBS } from "@/jobs/scheduler";
import { getOrCreateCart, setCartQuantity } from "@/modules/cart/cart.service";
import { placeOrder } from "@/modules/checkout/checkout.service";
import type { StaffActor } from "@/modules/identity/actor";
import { adjustStock } from "@/modules/inventory/inventory.service";
import { getAvailability } from "@/modules/inventory/ledger";
import { retryOutboxEvent, saveTemplate } from "@/modules/messaging/admin.service";
import { dispatchForOutboxEvent } from "@/modules/messaging/dispatch.service";
import { changeOrderStatus, updateTracking } from "@/modules/orders/order-workflow";
import { expireReservations, reReserveOrderStock } from "@/modules/orders/reservation-expiry";
import { saveShippingZone, updateOperationsSettings } from "@/modules/settings/commerce.service";
import { ensureDefaultCourierProviders } from "@/modules/shipments/providers";
import { addRemittanceLine, createRemittance, reconcileRemittance, recordCourierCharge, updateRemittanceReceived, voidCourierCharge } from "@/modules/shipments/remittance.service";
import { bookShipment, correctShipmentTracking, recordShipmentEvent, resolveShipmentException, runStuckCheck } from "@/modules/shipments/shipment.service";
import { seedCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

let owner: StaffActor;
let agent: StaffActor; // order_agent: books shipments (D-051)
let finance: StaffActor; // finance_officer: reconciles, cannot book or record events
let crm: StaffActor; // crm_agent: no courier permissions
let operator: StaffActor; // courier_operator: books and tracks, cannot reconcile
let businessId: string;
let pathaoId: string;

const address = { name: "Karim Uddin", phone: "01912345678", email: "", district: "dhaka", upazila: "Mirpur", area: "", addressLine: "House 9, Road 4", note: "" };
const variantBySku = (sku: string) => db.productVariant.findFirstOrThrow({ where: { businessId, sku } });
const key = () => randomUUID().replace(/-/g, "");
const major = (minor: number) => (minor / 100).toFixed(2);
const today = () => new Date().toISOString().slice(0, 10);

async function placedOrder(sku = "SER-HYDRA-30", qty = 1) {
  const cart = await getOrCreateCart(businessId, null, null);
  await setCartQuantity(businessId, cart.id, (await variantBySku(sku)).id, qty, "set");
  const placed = await placeOrder({ businessId, cartToken: cart.token, userId: null }, { ...address, paymentMethod: "COD", idempotencyKey: key() });
  return db.order.findUniqueOrThrow({ where: { publicToken: placed.publicToken } });
}

async function packedOrder(sku?: string) {
  const o = await placedOrder(sku);
  for (const to of ["CONFIRMED", "PROCESSING", "PACKED"]) await changeOrderStatus(owner, o.id, { to });
  return o;
}

async function bookedOrder(tracking = `PTH-${key().slice(0, 8)}`) {
  const o = await packedOrder();
  await bookShipment(agent, o.id, { providerId: pathaoId, trackingCode: tracking, codAmount: "", charge: "" });
  const shipment = await db.shipment.findFirstOrThrow({ where: { orderId: o.id } });
  return { order: o, shipment };
}

/** Processes batches until nothing is due (oldest first, so a single batch may not reach new events). */
async function drain(workerId = "worker-a") {
  for (let round = 0; round < 50; round++) if ((await processOutboxBatch(workerId, 50)).claimed === 0) return;
  throw new Error("outbox did not drain");
}

const event = (shipmentId: string, to: string, extra: Record<string, unknown> = {}) => recordShipmentEvent(owner, shipmentId, { to, idempotencyKey: key(), ...extra });

async function deliveredOrder() {
  const b = await bookedOrder();
  await event(b.shipment.id, "DELIVERED");
  return { ...b, shipment: await db.shipment.findUniqueOrThrow({ where: { id: b.shipment.id } }) };
}

beforeAll(async () => {
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  agent = await createStaffActor(businessId, "order_agent");
  finance = await createStaffActor(businessId, "finance_officer");
  crm = await createStaffActor(businessId, "crm_agent");
  operator = await createStaffActor(businessId, "courier_operator");
  await seedCatalog(owner);
  await saveShippingZone(owner, null, { name: "Inside Dhaka", districts: ["dhaka"], baseFee: "60", includedWeightGrams: 1000, extraPerKg: "20", estimate: "1–2 days" });
  for (const sku of ["SER-HYDRA-30", "AUD-EARBUDS-PRO", "HOM-MUG-4"]) await adjustStock(owner, { variantId: (await variantBySku(sku)).id, quantity: 60, reason: "OPENING_BALANCE" });
  await ensureDefaultCourierProviders(db, businessId);
  pathaoId = (await db.courierProvider.findUniqueOrThrow({ where: { businessId_code: { businessId, code: "pathao" } } })).id;
  // Earlier events (seed, orders) are processed by the worker tests below; start from a clean queue.
  await db.outboxEvent.updateMany({ where: { businessId }, data: { status: "SUCCEEDED", note: "test setup" } });
});

describe("manual courier booking (WP6.1, MVP 6)", () => {
  it("books a packed order: shipment BOOKED, order SHIPPED, stock sold once, COD with the courier, audited", async () => {
    const o = await packedOrder();
    const sku = await variantBySku("SER-HYDRA-30");
    const before = (await getAvailability(db, businessId, [sku.id])).get(sku.id)!;
    await bookShipment(agent, o.id, { providerId: pathaoId, trackingCode: "PTH-BOOK-1", consignmentId: "C-77", codAmount: "", charge: "60" });
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: o.id }, include: { events: true } });
    expect(s).toMatchObject({ status: "BOOKED", trackingCode: "PTH-BOOK-1", consignmentId: "C-77", chargeMinor: 6000, backfilled: false });
    expect(s.events.map((e) => e.status)).toEqual(["BOOKED"]);
    expect(s.codAmountMinor).toBe(o.totalMinor);
    const order = await db.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(order).toMatchObject({ status: "SHIPPED", paymentStatus: "COD_COLLECTION_PENDING", trackingCode: "PTH-BOOK-1", courierName: "Pathao Courier" });
    expect(await db.stockMovement.count({ where: { sourceId: o.id, type: "SALE" } })).toBe(1);
    const after = (await getAvailability(db, businessId, [sku.id])).get(sku.id)!;
    expect(after.onHand).toBe(before.onHand - 1);
    expect(await db.auditLog.count({ where: { action: "shipment.booked", entityId: s.id } })).toBe(1);
    expect(await db.outboxEvent.count({ where: { type: "shipment.status_changed", payload: { path: ["shipmentId"], equals: s.id } } })).toBe(1);
  });

  it("refuses a second booking, a reused tracking code and an unpacked order", async () => {
    // Its own booked order, so this test does not depend on the one above.
    const first = await packedOrder();
    await bookShipment(agent, first.id, { providerId: pathaoId, trackingCode: "PTH-TWICE-1" });
    // Booking moved the order to SHIPPED, so the status check refuses first.
    await expect(bookShipment(agent, first.id, { providerId: pathaoId, trackingCode: "PTH-OTHER" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    // Even back at PACKED (e.g. a status corrected by hand), a live shipment blocks a second one.
    await db.order.update({ where: { id: first.id }, data: { status: "PACKED" } });
    await expect(bookShipment(agent, first.id, { providerId: pathaoId, trackingCode: "PTH-OTHER" })).rejects.toMatchObject({ code: "ALREADY_BOOKED" });
    expect(await db.shipment.count({ where: { orderId: first.id } })).toBe(1);
    await db.order.update({ where: { id: first.id }, data: { status: "SHIPPED" } });
    const o = await packedOrder();
    await expect(bookShipment(agent, o.id, { providerId: pathaoId, trackingCode: "PTH-TWICE-1" })).rejects.toBeInstanceOf(ValidationError);
    const pending = await placedOrder();
    await expect(bookShipment(agent, pending.id, { providerId: pathaoId, trackingCode: "PTH-NEW" })).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    expect(await db.shipment.count({ where: { orderId: { in: [o.id, pending.id] } } })).toBe(0);
  });

  it("keeps the Gate 4 order-page shipping API: a typed courier becomes a shipment", async () => {
    const o = await packedOrder();
    await expect(changeOrderStatus(owner, o.id, { to: "SHIPPED" })).rejects.toBeInstanceOf(ValidationError);
    await changeOrderStatus(owner, o.id, { to: "SHIPPED", courierName: "Steadfast (manual)", trackingCode: "SF-123" });
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: o.id }, include: { provider: true } });
    expect(s.provider.code).toBe("steadfast");
    expect(await db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ status: "SHIPPED", courierName: "Steadfast (manual)", trackingCode: "SF-123" });
  });
});

describe("tracking events and the order (D-052)", () => {
  it("records validated events, ignores duplicates and moves the order through the workflow", async () => {
    const { order, shipment } = await bookedOrder();
    const k = key();
    await recordShipmentEvent(owner, shipment.id, { to: "IN_TRANSIT", idempotencyKey: k, location: "Mirpur hub" });
    await expect(recordShipmentEvent(owner, shipment.id, { to: "IN_TRANSIT", idempotencyKey: k })).resolves.toEqual({ duplicate: true });
    expect(await db.shipmentEvent.count({ where: { shipmentId: shipment.id } })).toBe(2);
    await expect(event(shipment.id, "BOOKED")).rejects.toBeInstanceOf(DomainError);
    await event(shipment.id, "OUT_FOR_DELIVERY");
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe("OUT_FOR_DELIVERY");
    await event(shipment.id, "DELIVERED");
    const after = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after.status).toBe("DELIVERED");
    // Delivery never implies the cash was collected (MVP 6).
    expect(after.paymentStatus).toBe("COD_COLLECTION_PENDING");
    expect((await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } })).deliveredAt).not.toBeNull();
    await expect(event(shipment.id, "IN_TRANSIT")).rejects.toBeInstanceOf(DomainError);
    expect(await db.orderStatusHistory.count({ where: { orderId: order.id, toStatus: "DELIVERED" } })).toBe(1);
  });

  it("turns order-page delivery statuses into shipment events; failure → return to origin restocks once", async () => {
    const { order, shipment } = await bookedOrder();
    await changeOrderStatus(owner, order.id, { to: "DELIVERY_FAILED", note: "Customer not home" });
    expect((await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } })).status).toBe("FAILED");
    expect(await db.trackingException.count({ where: { shipmentId: shipment.id, kind: "DELIVERY_FAILED", status: "OPEN" } })).toBe(1);
    await changeOrderStatus(owner, order.id, { to: "RETURNED" });
    expect((await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } })).status).toBe("RETURNED_TO_ORIGIN");
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ status: "RETURNED", paymentStatus: "FAILED_COLLECTION" });
    expect(await db.stockMovement.count({ where: { sourceId: order.id, type: "RETURN_RESTOCK" } })).toBe(1);
    // Nothing was cancelled or refunded automatically; the exceptions wait for staff.
    expect(await db.trackingException.count({ where: { shipmentId: shipment.id, status: "OPEN" } })).toBe(2);
    expect(await db.returnRequest.count({ where: { orderId: order.id } })).toBe(0);
  });

  it("corrects tracking on the shipment, keeping the order in sync and the history", async () => {
    const { order, shipment } = await bookedOrder();
    await expect(updateTracking(owner, order.id, { courierName: "Pathao Courier", trackingCode: "X-1" })).rejects.toBeInstanceOf(DomainError);
    await correctShipmentTracking(owner, shipment.id, { trackingCode: "PTH-FIXED-1", consignmentId: "", reason: "Typo in the code" });
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).trackingCode).toBe("PTH-FIXED-1");
    expect(await db.shipmentEvent.count({ where: { shipmentId: shipment.id, note: { contains: "Corrected" } } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "shipment.tracking_corrected", entityId: shipment.id } })).toBe(1);
  });

  it("exceptions: requires a problem, resumes afterwards, and is resolved by staff", async () => {
    const { shipment } = await bookedOrder();
    await event(shipment.id, "IN_TRANSIT");
    await expect(event(shipment.id, "EXCEPTION")).rejects.toBeInstanceOf(ValidationError);
    await event(shipment.id, "EXCEPTION", { exceptionKind: "DAMAGED", note: "Box crushed" });
    const s = await db.shipment.findUniqueOrThrow({ where: { id: shipment.id } });
    expect(s).toMatchObject({ status: "EXCEPTION", statusBeforeException: "IN_TRANSIT" });
    await expect(event(shipment.id, "PICKED_UP")).rejects.toBeInstanceOf(DomainError);
    await event(shipment.id, "OUT_FOR_DELIVERY");
    const exc = await db.trackingException.findFirstOrThrow({ where: { shipmentId: shipment.id, kind: "DAMAGED" } });
    expect(exc.status).toBe("OPEN");
    await resolveShipmentException(owner, exc.id, { resolution: "Customer accepted the parcel" });
    await expect(resolveShipmentException(owner, exc.id, { resolution: "again" })).rejects.toBeInstanceOf(DomainError);
  });

  it("flags stuck shipments once, and the next update settles it", async () => {
    const { shipment } = await bookedOrder();
    await db.shipment.update({ where: { id: shipment.id }, data: { lastEventAt: new Date(Date.now() - 4 * 86_400_000), bookedAt: new Date(Date.now() - 4 * 86_400_000) } });
    const first = await runStuckCheck(owner);
    expect(first.opened).toBeGreaterThanOrEqual(1);
    expect(await db.trackingException.count({ where: { shipmentId: shipment.id, kind: "MISSING_UPDATE", status: "OPEN" } })).toBe(1);
    await runStuckCheck(owner);
    expect(await db.trackingException.count({ where: { shipmentId: shipment.id, kind: "MISSING_UPDATE" } })).toBe(1);
    await event(shipment.id, "IN_TRANSIT");
    expect(await db.trackingException.count({ where: { shipmentId: shipment.id, status: "OPEN" } })).toBe(0);
  });
});

describe("COD remittance and courier charges (WP6.2, D-053)", () => {
  it("settles matched parcels through the payment ledger, keeps discrepancies, and is final", async () => {
    const a = await deliveredOrder();
    const b = await deliveredOrder();
    const rem = await createRemittance(finance, { providerId: pathaoId, statementRef: "STMT-1", statementDate: today(), received: "" });
    await addRemittanceLine(finance, rem.id, { trackingCode: a.shipment.trackingCode, collected: major(a.shipment.codAmountMinor), charge: "60" });
    await addRemittanceLine(finance, rem.id, { trackingCode: b.shipment.trackingCode, collected: major(b.shipment.codAmountMinor - 10000), charge: "60" });
    await addRemittanceLine(finance, rem.id, { trackingCode: "NOT-OURS-1", collected: "500" });
    await expect(addRemittanceLine(finance, rem.id, { trackingCode: a.shipment.trackingCode, collected: "1" })).rejects.toBeInstanceOf(ValidationError);
    const lines = await db.codRemittanceItem.findMany({ where: { remittanceId: rem.id }, orderBy: { createdAt: "asc" } });
    expect(lines.map((l) => l.result)).toEqual(["MATCHED", "SHORT", "UNKNOWN_PARCEL"]);
    await updateRemittanceReceived(finance, rem.id, { received: major(a.shipment.codAmountMinor + b.shipment.codAmountMinor - 10000 + 50000 - 12000) });
    const draft = await db.codRemittance.findUniqueOrThrow({ where: { id: rem.id } });
    // Expected a + b (the unknown parcel expects nothing), received a + b + 280.00, charges 120.00: difference 400.00.
    // (The CHECK constraint already guarantees the formula, so the exact figure is what this test can prove.)
    expect(draft).toMatchObject({ expectedMinor: a.shipment.codAmountMinor + b.shipment.codAmountMinor, chargesMinor: 12000, differenceMinor: 40000 });

    const r = await reconcileRemittance(finance, rem.id);
    expect(r).toMatchObject({ status: "DISPUTED", settled: 1, lines: 3 });
    const payA = await db.payment.findFirstOrThrow({ where: { orderId: a.order.id } });
    expect(payA.status).toBe("REMITTED");
    expect(payA.collectedAt).not.toBeNull();
    expect(payA.reference).toContain("STMT-1");
    expect((await db.payment.findFirstOrThrow({ where: { orderId: b.order.id } })).status).toBe("COD_COLLECTION_PENDING");
    // Both steps audited (collect, then remit).
    expect(await db.auditLog.count({ where: { entityId: payA.id, action: { in: ["payment.collect", "payment.remit"] } } })).toBe(2);
    expect(await db.courierCharge.count({ where: { remittanceId: rem.id } })).toBe(2);

    await expect(reconcileRemittance(finance, rem.id)).rejects.toBeInstanceOf(DomainError);
    await expect(addRemittanceLine(finance, rem.id, { trackingCode: b.shipment.trackingCode, collected: "1" })).rejects.toBeInstanceOf(DomainError);
    await expect(db.codRemittance.update({ where: { id: rem.id }, data: { note: "edit" } })).rejects.toThrow(/can no longer change/);

    await expect(createRemittance(finance, { providerId: pathaoId, statementRef: " stmt-1 ", statementDate: today() })).rejects.toBeInstanceOf(ValidationError);
    const rem2 = await createRemittance(finance, { providerId: pathaoId, statementRef: "STMT-2", statementDate: today() });
    await expect(addRemittanceLine(finance, rem2.id, { trackingCode: a.shipment.trackingCode, collected: major(a.shipment.codAmountMinor) })).rejects.toBeInstanceOf(ValidationError);
    await addRemittanceLine(finance, rem2.id, { trackingCode: b.shipment.trackingCode, collected: major(b.shipment.codAmountMinor), charge: "60" });
    await updateRemittanceReceived(finance, rem2.id, { received: major(b.shipment.codAmountMinor - 6000) });
    await expect(reconcileRemittance(finance, rem2.id)).resolves.toMatchObject({ status: "RECONCILED", settled: 1 });
    expect((await db.payment.findFirstOrThrow({ where: { orderId: b.order.id } })).status).toBe("REMITTED");
  });

  it("refuses parcels that cannot be remitted and records charges idempotently", async () => {
    const { shipment } = await bookedOrder();
    const rem = await createRemittance(finance, { providerId: pathaoId, statementRef: `STMT-${key().slice(0, 6)}`, statementDate: today() });
    await addRemittanceLine(finance, rem.id, { trackingCode: shipment.trackingCode, collected: major(shipment.codAmountMinor) });
    expect((await db.codRemittanceItem.findFirstOrThrow({ where: { remittanceId: rem.id } })).result).toBe("NOT_DELIVERED");

    const k = key();
    await recordCourierCharge(finance, shipment.id, { kind: "RETURN", amount: "40", idempotencyKey: k });
    await expect(recordCourierCharge(finance, shipment.id, { kind: "RETURN", amount: "40", idempotencyKey: k })).resolves.toEqual({ duplicate: true });
    const charges = await db.courierCharge.findMany({ where: { shipmentId: shipment.id } });
    expect(charges).toHaveLength(1);
    await voidCourierCharge(finance, charges[0]!.id, { reason: "Billed twice by courier" });
    await expect(voidCourierCharge(finance, charges[0]!.id, { reason: "again" })).rejects.toBeInstanceOf(DomainError);
    await expect(db.courierCharge.delete({ where: { id: charges[0]!.id } })).rejects.toThrow(/never deleted/);
  });
});

describe("permissions (RBAC)", () => {
  it("enforces couriers.view / manage / reconcile on every service call", async () => {
    const o = await packedOrder();
    await expect(bookShipment(crm, o.id, { providerId: pathaoId, trackingCode: "PTH-CRM" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(bookShipment(finance, o.id, { providerId: pathaoId, trackingCode: "PTH-FIN" })).rejects.toBeInstanceOf(ForbiddenError);
    await bookShipment(operator, o.id, { providerId: pathaoId, trackingCode: `PTH-OP-${key().slice(0, 4)}` });
    const s = await db.shipment.findFirstOrThrow({ where: { orderId: o.id } });
    await expect(recordShipmentEvent(finance, s.id, { to: "IN_TRANSIT", idempotencyKey: key() })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createRemittance(operator, { providerId: pathaoId, statementRef: "X", statementDate: today() })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(recordCourierCharge(operator, s.id, { kind: "OTHER", amount: "1", idempotencyKey: key() })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveTemplate(crm, { event: "order.placed", channel: "SMS", body: "Hello {{customerName}}" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(changeOrderStatus(crm, o.id, { to: "DELIVERED" })).rejects.toMatchObject({ code: "FORBIDDEN", permission: "orders.update" });
    // May update orders but not couriers: a delivery on an order with a live shipment is a shipment event, so it is refused.
    const updater = { ...crm, permissions: new Set([...crm.permissions, "orders.update"]) } as StaffActor;
    await expect(changeOrderStatus(updater, o.id, { to: "DELIVERED" })).rejects.toMatchObject({ code: "FORBIDDEN", permission: "couriers.manage" });
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("SHIPPED");
  });
});

describe("outbox worker (WP6.3, D-049)", () => {
  it("two concurrent workers never claim the same event", async () => {
    const order = await placedOrder();
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push((await db.outboxEvent.create({ data: { businessId, type: "test.noop", payload: { orderId: order.id, i }, idempotencyKey: `noop:${key()}` } })).id);
    // Both workers claim concurrently, batch after batch, until the queue is drained (earlier tests
    // left other events queued, oldest first, so one round of LIMIT 50 may not reach ours).
    const all: string[] = [];
    for (let round = 0; round < 20; round++) {
      const [a, b] = await Promise.all([claimOutboxBatch("worker-a", 50), claimOutboxBatch("worker-b", 50)]);
      if (a.length + b.length === 0) break;
      all.push(...a.map((e) => e.id), ...b.map((e) => e.id));
    }
    expect(new Set(all).size).toBe(all.length); // no event claimed twice, ours or anyone's
    const claimed = all.filter((id) => ids.includes(id));
    expect(new Set(claimed).size).toBe(claimed.length);
    expect(claimed.sort()).toEqual([...ids].sort());
    await db.outboxEvent.updateMany({ where: { id: { in: ids } }, data: { status: "SUCCEEDED", lockedAt: null, lockedBy: null } });
    // Other due events claimed by the two test claims go back to the queue for the tests below.
    await db.outboxEvent.updateMany({ where: { status: "PROCESSING", lockedBy: { in: ["worker-a", "worker-b"] } }, data: { status: "PENDING", attempts: 0, lockedAt: null, lockedBy: null } });
  });

  it("retries with backoff, dead-letters after max attempts, and can be retried by staff", async () => {
    (OUTBOX_HANDLERS as Record<string, (e: unknown) => Promise<{ note: string }>>)["test.always_fails"] = async () => { throw new Error("simulated provider outage"); };
    try {
      const e = await db.outboxEvent.create({ data: { businessId, type: "test.always_fails", payload: {}, idempotencyKey: `fail:${key()}`, maxAttempts: 3 } });
      await drain();
      const failed = await db.outboxEvent.findUniqueOrThrow({ where: { id: e.id } });
      expect(failed).toMatchObject({ status: "FAILED", attempts: 1, lockedBy: null });
      expect(failed.availableAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
      expect(failed.lastError).toContain("simulated provider outage");
      await db.outboxEvent.update({ where: { id: e.id }, data: { availableAt: new Date(), attempts: 2 } });
      await drain();
      expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: e.id } })).status).toBe("DEAD");
      await drain();
      expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: e.id } })).attempts).toBe(3); // dead rows are never claimed
      await retryOutboxEvent(owner, e.id);
      expect(await db.outboxEvent.findUniqueOrThrow({ where: { id: e.id } })).toMatchObject({ status: "PENDING", attempts: 0 });
      expect(await db.auditLog.count({ where: { action: "outbox.retried", entityId: e.id } })).toBe(1);
    } finally {
      delete (OUTBOX_HANDLERS as Record<string, unknown>)["test.always_fails"];
    }
    await drain(); // no handler now: succeeds with a note
  });

  it("recovers events left PROCESSING by a dead worker", async () => {
    const stale = await db.outboxEvent.create({ data: { businessId, type: "test.noop", payload: {}, idempotencyKey: `stale:${key()}`, status: "PROCESSING", attempts: 1, lockedBy: "dead-worker", lockedAt: new Date(Date.now() - 20 * 60_000) } });
    const fresh = await db.outboxEvent.create({ data: { businessId, type: "test.noop", payload: {}, idempotencyKey: `fresh:${key()}`, status: "PROCESSING", attempts: 1, lockedBy: "live-worker", lockedAt: new Date() } });
    expect(await recoverStaleOutboxEvents()).toBeGreaterThanOrEqual(1);
    expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe("FAILED");
    expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: fresh.id } })).status).toBe("PROCESSING");
    await db.outboxEvent.updateMany({ where: { id: { in: [stale.id, fresh.id] } }, data: { status: "SUCCEEDED", lockedAt: null, lockedBy: null } });
  });

  it("runs each scheduled job once per interval", async () => {
    await db.jobRun.deleteMany({});
    // The two Gate 6 jobs that always run. The others depend on .env (INTEGRATIONS_ENABLED, RETENTION_*) or on flags,
    // which this file does not control, so they are left out to keep the count exact.
    const gate6Jobs = SCHEDULED_JOBS.filter((j) => j.name === "shipments.detectStuck" || j.name === "reservations.expire");
    expect(gate6Jobs).toHaveLength(2);
    expect(await runDueJobs("worker-a", gate6Jobs)).toBe(2);
    expect(await runDueJobs("worker-b", gate6Jobs)).toBe(0);
    expect(await db.jobRun.count({ where: { job: "reservations.expire", status: "SKIPPED" } })).toBe(1); // expiry is off by default
  });
});

describe("messaging (WP6.3, MVP 11)", () => {
  it("records UNCONFIGURED and SKIPPED_NO_RECIPIENT, never SENT, and never duplicates", async () => {
    const order = await placedOrder();
    const placedEvent = await db.outboxEvent.findFirstOrThrow({ where: { type: "order.placed", payload: { path: ["orderId"], equals: order.id } } });
    await drain();
    expect((await db.outboxEvent.findUniqueOrThrow({ where: { id: placedEvent.id } })).status).toBe("SUCCEEDED");
    const dispatches = await db.messageDispatch.findMany({ where: { outboxEventId: placedEvent.id }, include: { events: { orderBy: { createdAt: "asc" } } } });
    expect(dispatches.map((d) => [d.channel, d.status]).sort()).toEqual([["EMAIL", "SKIPPED_NO_RECIPIENT"], ["SMS", "UNCONFIGURED"]]);
    const sms = dispatches.find((d) => d.channel === "SMS")!;
    expect(sms.recipientMasked).toBe("+88019•••••678");
    expect(sms.renderedBody).toContain(order.number);
    expect(sms.providerMessageId).toBeNull();
    expect(sms.events.map((e) => e.status)).toEqual(["QUEUED", "UNCONFIGURED"]);
    // Re-processing the same event (e.g. after a crash) creates nothing new.
    await dispatchForOutboxEvent(placedEvent);
    expect(await db.messageDispatch.count({ where: { outboxEventId: placedEvent.id } })).toBe(2);
    expect(await db.messageDispatch.count({ where: { status: { in: ["SENT", "DELIVERED"] } } })).toBe(0);
    await expect(db.messageDispatch.update({ where: { id: sms.id }, data: { status: "SENT", sentAt: new Date() } })).rejects.toThrow(/message_dispatches_sent_requires_provider/);
  });

  it("respects a transactional SMS opt-out and keeps marketing separate", async () => {
    const order = await placedOrder();
    const consentKey = { customerId_channel_purpose: { customerId: order.customerId, channel: "SMS" as const, purpose: "TRANSACTIONAL" as const } };
    await db.customerConsent.upsert({ where: consentKey, create: { customerId: order.customerId, channel: "SMS", purpose: "TRANSACTIONAL", granted: false, source: "test" }, update: { granted: false } });
    try {
      await changeOrderStatus(owner, order.id, { to: "CONFIRMED" });
      await drain();
      const confirmed = await db.messageDispatch.findFirstOrThrow({ where: { orderId: order.id, event: "order.confirmed", channel: "SMS" } });
      expect(confirmed.status).toBe("SKIPPED_NO_CONSENT");
    } finally {
      // Every test order shares one customer (same phone), so a left-over opt-out would break the later messaging tests.
      await db.customerConsent.deleteMany({ where: { customerId: order.customerId, channel: "SMS", purpose: "TRANSACTIONAL" } });
    }
  });

  it("uses edited templates (versioned, audited) and rejects unknown placeholders", async () => {
    await expect(saveTemplate(owner, { event: "order.delivered", channel: "SMS", body: "Delivered {{orderNumber}} {{bogus}}" })).rejects.toBeInstanceOf(ValidationError);
    await saveTemplate(owner, { event: "order.delivered", channel: "SMS", body: "Your order {{orderNumber}} arrived." });
    const t = await saveTemplate(owner, { event: "order.delivered", channel: "SMS", body: "Order {{orderNumber}} has arrived, {{customerName}}." });
    expect(t.version).toBe(2);
    const d = await deliveredOrder();
    await drain();
    const msg = await db.messageDispatch.findFirstOrThrow({ where: { orderId: d.order.id, event: "order.delivered", channel: "SMS" } });
    expect(msg).toMatchObject({ templateVersion: 2, status: "UNCONFIGURED" });
    expect(msg.renderedBody).toBe(`Order ${d.order.number} has arrived, Karim Uddin.`);
    expect(await db.auditLog.count({ where: { action: "template.updated" } })).toBe(2);
  });
});

describe("reservation expiry (D-050)", () => {
  const backdate = (orderId: string, hours: number) => db.stockReservation.updateMany({ where: { orderId, status: "ACTIVE" }, data: { createdAt: new Date(Date.now() - hours * 3_600_000) } });

  it("does nothing while switched off", async () => {
    const o = await placedOrder();
    await backdate(o.id, 100);
    await expect(expireReservations(businessId)).resolves.toMatchObject({ skipped: "disabled", expiredOrders: 0 });
    expect(await db.stockReservation.count({ where: { orderId: o.id, status: "ACTIVE" } })).toBe(1);
    await changeOrderStatus(owner, o.id, { to: "CANCELLED", cancelReason: "test cleanup" });
  });

  it("releases an unconfirmed order's stock exactly once, keeps the order, and blocks confirmation until re-reserved", async () => {
    await updateOperationsSettings(owner, { stuckShipmentDays: 3, reservationExpiryEnabled: true, reservationExpiryHours: 72 });
    try {
      const sku = await variantBySku("HOM-MUG-4");
      const o = await placedOrder("HOM-MUG-4", 2);
      const reserved = (await getAvailability(db, businessId, [sku.id])).get(sku.id)!;
      const young = await placedOrder("HOM-MUG-4", 1); // only 10 h old: untouched
      await backdate(o.id, 73);
      await backdate(young.id, 10);
      const confirmedOld = await placedOrder("HOM-MUG-4", 1);
      await changeOrderStatus(owner, confirmedOld.id, { to: "CONFIRMED" });
      await backdate(confirmedOld.id, 200);

      const run = await expireReservations(businessId);
      expect(run.expiredOrders).toBe(1);
      expect(run.releasedUnits).toBe(2);
      const order = await db.order.findUniqueOrThrow({ where: { id: o.id } });
      expect(order.status).toBe("PENDING_CONFIRMATION");
      expect(order.reservationExpiredAt).not.toBeNull();
      expect(await db.stockReservation.count({ where: { orderId: o.id, status: "EXPIRED" } })).toBe(1);
      // +2 released by expiry, −1 and −1 reserved by the two later orders.
      expect((await getAvailability(db, businessId, [sku.id])).get(sku.id)!.available).toBe(reserved.available);
      expect(await db.auditLog.count({ where: { action: "order.reservation_expired", entityId: o.id } })).toBe(1);

      await expect(expireReservations(businessId)).resolves.toMatchObject({ expiredOrders: 0 });
      expect(await db.stockMovement.count({ where: { sourceId: o.id, type: "RELEASE" } })).toBe(1);
      expect(await db.stockReservation.count({ where: { orderId: young.id, status: "ACTIVE" } })).toBe(1);
      expect(await db.stockReservation.count({ where: { orderId: confirmedOld.id, status: "ACTIVE" } })).toBe(1);

      await expect(changeOrderStatus(owner, o.id, { to: "CONFIRMED" })).rejects.toBeInstanceOf(DomainError);
      await reReserveOrderStock(owner, o.id);
      expect(await db.stockReservation.count({ where: { orderId: o.id, status: "ACTIVE" } })).toBe(1);
      await expect(expireReservations(businessId)).resolves.toMatchObject({ expiredOrders: 0 }); // fresh reservation: a new 72 h
      await changeOrderStatus(owner, o.id, { to: "CONFIRMED" });
      expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("CONFIRMED");
    } finally {
      // Expiry is off by default; switched back even when an assertion fails, so later files see the default.
      await updateOperationsSettings(owner, { stuckShipmentDays: 3, reservationExpiryEnabled: false, reservationExpiryHours: 72 });
    }
  });
});
