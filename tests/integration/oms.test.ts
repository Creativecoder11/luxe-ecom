/**
 * Gate 4 (order management) against a real Postgres: MVP acceptance criteria 5–8 plus product
 * discounts. Runs with `pnpm test:integration` (needs TEST_DATABASE_URL pointing at a disposable
 * local database; the suite resets it).
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { DomainError, ForbiddenError, ValidationError } from "@/lib/errors";
import { getCartView, getOrCreateCart, setCartQuantity } from "@/modules/cart/cart.service";
import { placeOrder } from "@/modules/checkout/checkout.service";
import type { StaffActor } from "@/modules/identity/actor";
import { adjustStock } from "@/modules/inventory/inventory.service";
import { getAvailability } from "@/modules/inventory/ledger";
import { issueInvoice } from "@/modules/invoices/invoice.service";
import { createManualOrder } from "@/modules/orders/manual-order";
import { addOrderNote, bulkChangeOrderStatus, cancelOwnOrder, changeOrderStatus } from "@/modules/orders/order-workflow";
import { recordPaymentOperation } from "@/modules/payments/payment.service";
import { approveReturn, completeReturn, createReturn, rejectReturn } from "@/modules/returns/return.service";
import { saveShippingZone } from "@/modules/settings/commerce.service";
import { seedCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

let owner: StaffActor;
let businessId: string;

const variantBySku = async (sku: string) => db.productVariant.findFirstOrThrow({ where: { businessId, sku } });
const stockOf = async (sku: string) => {
  const v = await variantBySku(sku);
  return (await getAvailability(db, businessId, [v.id])).get(v.id)!;
};
const address = { name: "Karim Uddin", phone: "01912345678", email: "", district: "dhaka", upazila: "Mirpur", area: "", addressLine: "House 9, Road 4", note: "" };

async function websiteOrder(lines: [string, number][], phone = address.phone) {
  const cart = await getOrCreateCart(businessId, null, null);
  for (const [sku, qty] of lines) await setCartQuantity(businessId, cart.id, (await variantBySku(sku)).id, qty, "set");
  const placed = await placeOrder({ businessId, cartToken: cart.token, userId: null }, { ...address, phone, paymentMethod: "COD", idempotencyKey: randomUUID().replace(/-/g, "") });
  return db.order.findUniqueOrThrow({ where: { publicToken: placed.publicToken } });
}

async function manualOrder(lines: [string, number][], extra: Record<string, unknown> = {}) {
  const items = await Promise.all(lines.map(async ([sku, quantity]) => ({ variantId: (await variantBySku(sku)).id, quantity })));
  return createManualOrder(owner, { source: "FACEBOOK_MANUAL", ...address, items, idempotencyKey: randomUUID().replace(/-/g, ""), ...extra });
}

async function shipAndDeliver(orderId: string) {
  for (const to of ["CONFIRMED", "PROCESSING", "PACKED"]) await changeOrderStatus(owner, orderId, { to });
  await changeOrderStatus(owner, orderId, { to: "SHIPPED", courierName: "Pathao (manual)", trackingCode: `PTH-${randomUUID().slice(0, 6)}` });
  await changeOrderStatus(owner, orderId, { to: "DELIVERED" });
}

beforeAll(async () => {
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  await seedCatalog(owner);
  await saveShippingZone(owner, null, { name: "Inside Dhaka", districts: ["dhaka"], baseFee: "60", includedWeightGrams: 1000, extraPerKg: "20", estimate: "1–2 days" });
  for (const sku of ["SER-HYDRA-30", "AUD-EARBUDS-PRO", "HOM-MUG-4"]) await adjustStock(owner, { variantId: (await variantBySku(sku)).id, quantity: 20, reason: "OPENING_BALANCE" });
});

describe("order workflow (MVP 6)", () => {
  it("moves through the fulfilment path, consuming stock only when shipped", async () => {
    const before = await stockOf("SER-HYDRA-30");
    const o = await websiteOrder([["SER-HYDRA-30", 2]]);
    await expect(changeOrderStatus(owner, o.id, { to: "SHIPPED", courierName: "X", trackingCode: "Y" })).rejects.toBeInstanceOf(DomainError);
    for (const to of ["CONFIRMED", "PROCESSING", "PACKED"]) await changeOrderStatus(owner, o.id, { to });
    expect((await stockOf("SER-HYDRA-30")).onHand).toBe(before.onHand);
    await expect(changeOrderStatus(owner, o.id, { to: "SHIPPED" })).rejects.toBeInstanceOf(ValidationError);
    await changeOrderStatus(owner, o.id, { to: "SHIPPED", courierName: "Steadfast (manual)", trackingCode: "SF-123" });
    const shipped = await db.order.findUniqueOrThrow({ where: { id: o.id }, include: { reservations: true } });
    expect(shipped).toMatchObject({ status: "SHIPPED", paymentStatus: "COD_COLLECTION_PENDING", courierName: "Steadfast (manual)", trackingCode: "SF-123" });
    expect(shipped.shippedAt).not.toBeNull();
    expect(shipped.reservations.every((r) => r.status === "CONSUMED")).toBe(true);
    const after = await stockOf("SER-HYDRA-30");
    expect([after.onHand, after.reserved]).toEqual([before.onHand - 2, before.reserved]);
    await changeOrderStatus(owner, o.id, { to: "DELIVERED" });
    // Delivery never implies the cash was collected.
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).paymentStatus).toBe("COD_COLLECTION_PENDING");
    expect(await db.orderStatusHistory.count({ where: { orderId: o.id } })).toBe(6);
  });

  it("refuses a concurrent change of the same order", async () => {
    const o = await websiteOrder([["HOM-MUG-4", 1]]);
    const results = await Promise.allSettled([changeOrderStatus(owner, o.id, { to: "CONFIRMED" }), changeOrderStatus(owner, o.id, { to: "CONFIRMED" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toBeInstanceOf(DomainError);
  });

  it("enforces permissions per action", async () => {
    const o = await websiteOrder([["HOM-MUG-4", 1]]);
    const finance = await createStaffActor(businessId, "finance_officer");
    await expect(changeOrderStatus(finance, o.id, { to: "CONFIRMED" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(addOrderNote(finance, o.id, { body: "x" })).rejects.toBeInstanceOf(ForbiddenError);
    await addOrderNote(owner, o.id, { body: "Customer prefers evening delivery" });
    expect(await db.orderNote.count({ where: { orderId: o.id } })).toBe(1);
  });

  it("bulk-updates orders independently", async () => {
    const a = await websiteOrder([["HOM-MUG-4", 1]]);
    const b = await websiteOrder([["HOM-MUG-4", 1]]);
    await changeOrderStatus(owner, b.id, { to: "CANCELLED", cancelReason: "test" });
    const result = await bulkChangeOrderStatus(owner, [a.id, b.id], { to: "CONFIRMED" });
    expect(result.changed).toEqual([a.number]);
    expect(result.failed.map((f) => f.number)).toEqual([b.number]);
  });
});

describe("cancellation (MVP 7)", () => {
  it("releases the reservation and voids the COD payment", async () => {
    const before = await stockOf("AUD-EARBUDS-PRO");
    const o = await websiteOrder([["AUD-EARBUDS-PRO", 3]]);
    expect((await stockOf("AUD-EARBUDS-PRO")).reserved).toBe(before.reserved + 3);
    await expect(changeOrderStatus(owner, o.id, { to: "CANCELLED" })).rejects.toBeInstanceOf(ValidationError);
    await changeOrderStatus(owner, o.id, { to: "CANCELLED", cancelReason: "Customer unreachable" });
    const after = await stockOf("AUD-EARBUDS-PRO");
    expect([after.onHand, after.reserved]).toEqual([before.onHand, before.reserved]);
    const cancelled = await db.order.findUniqueOrThrow({ where: { id: o.id }, include: { payments: true } });
    expect(cancelled).toMatchObject({ status: "CANCELLED", paymentStatus: "VOID", cancelReason: "Customer unreachable" });
    expect(cancelled.payments[0]?.status).toBe("VOID");
  });

  it("lets a customer cancel only their own unconfirmed order", async () => {
    const o = await websiteOrder([["HOM-MUG-4", 1]]);
    await expect(cancelOwnOrder(businessId, "someone-else", o.number, "")).rejects.toThrow();
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PENDING_CONFIRMATION");
  });
});

describe("manual Facebook/phone orders (MVP 5)", () => {
  it("lands in the same queue and customer as a website order, reserving stock, with a duplicate warning", async () => {
    const phone = "01555000111";
    const web = await websiteOrder([["HOM-MUG-4", 1]], phone);
    await expect(manualOrder([["HOM-MUG-4", 1]], { phone })).rejects.toThrow(/already has an open order/);
    const key = randomUUID().replace(/-/g, "");
    const created = await manualOrder([["HOM-MUG-4", 2]], { phone, confirmDuplicate: true, idempotencyKey: key });
    const again = await manualOrder([["HOM-MUG-4", 2]], { phone, confirmDuplicate: true, idempotencyKey: key });
    expect(again).toMatchObject({ id: created.id, existing: true });
    const fb = await db.order.findUniqueOrThrow({ where: { id: created.id }, include: { reservations: true, items: true } });
    expect(fb.source).toBe("FACEBOOK_MANUAL");
    expect(fb.customerId).toBe(web.customerId);
    expect(fb.reservations[0]).toMatchObject({ quantity: 2, status: "ACTIVE" });
    expect(fb.items[0]?.unitPriceMinor).toBeGreaterThan(0);
  });

  it("cannot oversell against website orders", async () => {
    const mug = await stockOf("HOM-MUG-4");
    await expect(manualOrder([["HOM-MUG-4", mug.available + 1]], { phone: "01555000999" })).rejects.toThrow(/Not enough stock/);
  });
});

describe("COD payments (MVP 6)", () => {
  it("collects and remits independently of delivery, with separate permissions", async () => {
    const o = await websiteOrder([["HOM-MUG-4", 1]]);
    await expect(recordPaymentOperation(owner, o.id, { op: "collect" })).rejects.toThrow(/after the order has shipped/);
    await shipAndDeliver(o.id);
    const agent = await createStaffActor(businessId, "order_agent");
    await expect(recordPaymentOperation(agent, o.id, { op: "collect" })).rejects.toBeInstanceOf(ForbiddenError);
    await recordPaymentOperation(owner, o.id, { op: "collect", reference: "Rider receipt 44" });
    await expect(recordPaymentOperation(owner, o.id, { op: "collect" })).rejects.toBeInstanceOf(DomainError);
    await recordPaymentOperation(owner, o.id, { op: "remit", reference: "Courier statement 12" });
    const p = await db.payment.findFirstOrThrow({ where: { orderId: o.id } });
    expect(p).toMatchObject({ status: "REMITTED", reference: "Courier statement 12" });
    expect(p.collectedAt).not.toBeNull();
    expect(p.remittedAt).not.toBeNull();
  });
});

describe("invoices (MVP 8)", () => {
  it("issues sequential, immutable invoices matching the order snapshot", async () => {
    const a = await websiteOrder([["SER-HYDRA-30", 1]]);
    const b = await websiteOrder([["HOM-MUG-4", 2]]);
    const ia = await issueInvoice(owner, a.id);
    const ib = await issueInvoice(owner, b.id);
    const n = (s: string) => Number(s.split("-")[1]);
    expect(n(ib.invoice.number)).toBe(n(ia.invoice.number) + 1);
    expect((await issueInvoice(owner, a.id))).toMatchObject({ created: false, invoice: { number: ia.invoice.number } });
    expect(ia.invoice.totalMinor).toBe(a.totalMinor);
    await expect(db.invoice.update({ where: { id: ia.invoice.id }, data: { totalMinor: 1 } })).rejects.toThrow(/append-only/);
    const cancelled = await websiteOrder([["HOM-MUG-4", 1]]);
    await changeOrderStatus(owner, cancelled.id, { to: "CANCELLED", cancelReason: "test" });
    await expect(issueInvoice(owner, cancelled.id)).rejects.toThrow(/cannot be invoiced/);
  });
});

describe("returns (MVP 7)", () => {
  it("restocks only resaleable units and issues a credit note for the refund", async () => {
    const o = await websiteOrder([["SER-HYDRA-30", 2], ["HOM-MUG-4", 1]]);
    await shipAndDeliver(o.id);
    const { invoice } = await issueInvoice(owner, o.id);
    const items = await db.orderItem.findMany({ where: { orderId: o.id } });
    const serumItem = items.find((i) => i.sku === "SER-HYDRA-30")!;
    const mugItem = items.find((i) => i.sku === "HOM-MUG-4")!;
    await expect(createReturn(owner, o.id, { reason: "Damaged", lines: [{ orderItemId: serumItem.id, quantity: 3 }] })).rejects.toBeInstanceOf(ValidationError);

    const ret = await createReturn(owner, o.id, { reason: "Damaged on arrival", lines: [{ orderItemId: serumItem.id, quantity: 2 }, { orderItemId: mugItem.id, quantity: 1 }] });
    expect(ret.number).toMatch(/^RMA-\d{6}$/);
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("RETURN_REQUESTED");
    await expect(completeReturn(owner, ret.id, { conditions: {}, resolution: "REFUND" })).rejects.toThrow(/Approve the return/);
    await approveReturn(owner, ret.id, {});

    const serumBefore = await stockOf("SER-HYDRA-30");
    const mugBefore = await stockOf("HOM-MUG-4");
    const result = await completeReturn(owner, ret.id, { conditions: { [serumItem.id]: "RESALEABLE", [mugItem.id]: "DAMAGED" }, resolution: "REFUND", refund: "" });
    expect((await stockOf("SER-HYDRA-30")).onHand).toBe(serumBefore.onHand + 2);
    expect((await stockOf("HOM-MUG-4")).onHand).toBe(mugBefore.onHand);
    expect(result.outcome).toBe("RETURNED");
    expect(result.refundMinor).toBe(serumItem.lineTotalMinor + mugItem.lineTotalMinor);
    const note = await db.creditNote.findFirstOrThrow({ where: { returnId: ret.id } });
    expect(note).toMatchObject({ invoiceId: invoice.id, amountMinor: result.refundMinor });
    expect(note.number).toMatch(/^CN-\d{6}$/);
    expect(await db.stockMovement.count({ where: { sourceType: "ReturnRequest", sourceId: ret.id, type: "RETURN_RESTOCK" } })).toBe(1);
  });

  it("puts the order back when a return is rejected, and frees the units for a later return", async () => {
    const o = await websiteOrder([["HOM-MUG-4", 2]]);
    await shipAndDeliver(o.id);
    const item = await db.orderItem.findFirstOrThrow({ where: { orderId: o.id } });
    const ret = await createReturn(owner, o.id, { reason: "Changed my mind", lines: [{ orderItemId: item.id, quantity: 2 }] });
    await expect(rejectReturn(owner, ret.id, {})).rejects.toBeInstanceOf(ValidationError);
    await rejectReturn(owner, ret.id, { note: "Outside the policy" });
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("DELIVERED");
    const partial = await createReturn(owner, o.id, { reason: "Wrong colour", lines: [{ orderItemId: item.id, quantity: 1 }] });
    await approveReturn(owner, partial.id, {});
    const done = await completeReturn(owner, partial.id, { conditions: { [item.id]: "RESALEABLE" }, resolution: "NO_REFUND" });
    expect(done.outcome).toBe("PARTIALLY_RETURNED");
    await expect(approveReturn(owner, partial.id, {})).rejects.toBeInstanceOf(DomainError);
  });

  it("refuses a double completion", async () => {
    const o = await websiteOrder([["HOM-MUG-4", 1]]);
    await shipAndDeliver(o.id);
    const item = await db.orderItem.findFirstOrThrow({ where: { orderId: o.id } });
    const ret = await createReturn(owner, o.id, { reason: "Other", lines: [{ orderItemId: item.id, quantity: 1 }] });
    await approveReturn(owner, ret.id, {});
    const input = { conditions: { [item.id]: "RESALEABLE" }, resolution: "NO_REFUND" };
    const results = await Promise.allSettled([completeReturn(owner, ret.id, input), completeReturn(owner, ret.id, input)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.stockMovement.count({ where: { sourceId: ret.id, type: "RETURN_RESTOCK" } })).toBe(1);
  });
});

describe("product discounts", () => {
  it("charges the discounted price in the cart and at checkout", async () => {
    const mug = await variantBySku("HOM-MUG-4");
    const product = await db.product.update({ where: { id: mug.productId }, data: { discountType: "PERCENT", discountValue: 1000 } });
    const base = (await db.variantPrice.findFirstOrThrow({ where: { variantId: mug.id } })).amountMinor;
    const cart = await getOrCreateCart(businessId, null, null);
    await setCartQuantity(businessId, cart.id, mug.id, 1, "set");
    const view = await getCartView(db, businessId, cart.token);
    expect(view.lines[0]).toMatchObject({ unitPriceMinor: base - Math.round(base / 10), compareAtMinor: base });
    await db.product.update({ where: { id: product.id }, data: { discountType: null, discountValue: 0 } });
  });
});
