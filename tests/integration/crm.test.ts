/**
 * Gate 5 (CRM, tickets, call logs) against a real Postgres: MVP acceptance criterion 9 plus the
 * FR-CRM-01 dedup rules. Runs with `pnpm test:integration` against a disposable TEST_DATABASE_URL
 * (the suite resets it, so it must never point at the shared Supabase database).
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { ConflictError, DomainError, ForbiddenError, ValidationError } from "@/lib/errors";
import { getOrCreateCart, setCartQuantity } from "@/modules/cart/cart.service";
import { placeOrder } from "@/modules/checkout/checkout.service";
import { addCustomerIdentity, getCustomer360, listCustomers, recordConsentByStaff } from "@/modules/crm/customer-360";
import { createLead, createTask, moveLead, moveTask } from "@/modules/crm/work.service";
import type { StaffActor } from "@/modules/identity/actor";
import { adjustStock } from "@/modules/inventory/inventory.service";
import { createManualOrder } from "@/modules/orders/manual-order";
import { getConfirmationQueue, logCall } from "@/modules/support/call.service";
import { createTicketByCustomer, createTicketByStaff, getTicketForUser, replyAsCustomer, replyAsStaff } from "@/modules/support/ticket.service";
import { saveShippingZone } from "@/modules/settings/commerce.service";
import { seedCatalog } from "../../prisma/fixtures/catalog";
import { createBusiness, createStaffActor, db, resetDatabase } from "../support/db";

let owner: StaffActor;
let crm: StaffActor;
let businessId: string;
const address = { name: "Salma Akter", email: "", district: "dhaka", upazila: "Dhanmondi", area: "", addressLine: "Road 27, House 5", note: "" };
const key = () => randomUUID().replace(/-/g, "");

async function websiteOrder(phone: string) {
  const mug = await db.productVariant.findFirstOrThrow({ where: { businessId, sku: "HOM-MUG-4" } });
  const cart = await getOrCreateCart(businessId, null, null);
  await setCartQuantity(businessId, cart.id, mug.id, 1, "set");
  const placed = await placeOrder({ businessId, cartToken: cart.token, userId: null }, { ...address, phone, paymentMethod: "COD", idempotencyKey: key() });
  return db.order.findUniqueOrThrow({ where: { publicToken: placed.publicToken } });
}

beforeAll(async () => {
  await resetDatabase();
  businessId = (await createBusiness()).id;
  owner = await createStaffActor(businessId, "owner");
  crm = await createStaffActor(businessId, "crm_agent");
  await seedCatalog(owner);
  await saveShippingZone(owner, null, { name: "Inside Dhaka", districts: ["dhaka"], baseFee: "60", includedWeightGrams: 1000, extraPerKg: "20", estimate: "1–2 days" });
  await adjustStock(owner, { variantId: (await db.productVariant.findFirstOrThrow({ where: { businessId, sku: "HOM-MUG-4" } })).id, quantity: 50, reason: "OPENING_BALANCE" });
});

describe("one customer timeline (MVP 5, FR-CRM-01)", () => {
  it("puts a website order and a Facebook order for the same phone on one customer and one timeline", async () => {
    const web = await websiteOrder("01611000001");
    const mug = await db.productVariant.findFirstOrThrow({ where: { businessId, sku: "HOM-MUG-4" } });
    await createManualOrder(owner, { source: "FACEBOOK_MANUAL", ...address, phone: "01611000001", items: [{ variantId: mug.id, quantity: 1 }], confirmDuplicate: true, idempotencyKey: key() });
    expect(await db.customer.count({ where: { businessId, phoneE164: "+8801611000001" } })).toBe(1);
    const c = await getCustomer360(owner, web.customerId);
    expect(c.orders).toHaveLength(2);
    expect(c.timeline.filter((e) => e.kind === "order")).toHaveLength(2);
  });

  it("refuses an identity that already belongs to another customer", async () => {
    const a = await websiteOrder("01611000002");
    const b = await websiteOrder("01611000003");
    await addCustomerIdentity(owner, a.customerId, { type: "FACEBOOK", value: "https://facebook.com/salma.shop" });
    await expect(addCustomerIdentity(owner, b.customerId, { type: "FACEBOOK", value: "facebook.com/Salma.Shop/" })).rejects.toBeInstanceOf(ConflictError);
    await expect(addCustomerIdentity(owner, b.customerId, { type: "PHONE", value: "01611000002" })).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("MVP 9: a CRM agent assigns a follow-up, opens a ticket and logs a call", () => {
  it("does all three, and every action lands on the customer timeline", async () => {
    const o = await websiteOrder("01611000004");
    const task = await createTask(crm, { title: "Ask about delivery time", dueAt: "2030-01-01T10:00", assigneeId: crm.userId, customerId: o.customerId });
    const ticket = await createTicketByStaff(crm, { customerId: o.customerId, subject: "Wants express delivery", category: "DELIVERY", channel: "PHONE", body: "Called asking for faster delivery." });
    expect(ticket.number).toMatch(/^TKT-\d{6}$/);
    const call = await logCall(crm, { direction: "INBOUND", disposition: "INFO_GIVEN", customerId: o.customerId, ticketId: ticket.id, summary: "Explained delivery times" });
    expect(call.call.phoneE164).toBe("+8801611000004");
    const c = await getCustomer360(crm, o.customerId);
    expect(c.timeline.map((e) => e.kind)).toEqual(expect.arrayContaining(["task", "ticket", "call", "order"]));
    await moveTask(crm, task.id, { status: "COMPLETED" });
    await expect(moveTask(crm, task.id, { status: "OPEN" })).rejects.toBeInstanceOf(DomainError);
    await expect(db.callLog.delete({ where: { id: call.call.id } })).rejects.toThrow(/append-only/);
  });

  it("masks phone numbers for staff without customers.pii", async () => {
    const o = await websiteOrder("01611000005");
    const finance = await createStaffActor(businessId, "finance_officer"); // customers.view without pii
    const masked = await getCustomer360(finance, o.customerId);
    expect(masked.phoneDisplay).not.toContain("1611000005");
    const list = await listCustomers(finance, { q: "Salma" });
    expect(list.rows.every((r) => !r.phoneDisplay.includes("1611000005"))).toBe(true);
    expect((await getCustomer360(crm, o.customerId)).phoneDisplay).toBe("+8801611000005");
  });

  it("enforces permissions", async () => {
    const o = await websiteOrder("01611000006");
    const catalog = await createStaffActor(businessId, "catalog_manager");
    await expect(getCustomer360(catalog, o.customerId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(logCall(catalog, { direction: "OUTBOUND", disposition: "NO_ANSWER", orderId: o.id })).rejects.toBeInstanceOf(ForbiddenError);
    const courier = await createStaffActor(businessId, "courier_operator"); // support.view only
    await expect(createTicketByStaff(courier, { customerId: o.customerId, subject: "x y z", category: "OTHER", channel: "PHONE", body: "abc" })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("confirmation-call queue (Gate 4 integration)", () => {
  it("confirms a pending order from a CONFIRMED call and schedules callbacks", async () => {
    const o = await websiteOrder("01611000007");
    expect((await getConfirmationQueue(owner)).some((q) => q.id === o.id)).toBe(true);
    await logCall(owner, { direction: "OUTBOUND", disposition: "NO_ANSWER", orderId: o.id });
    const waiting = (await getConfirmationQueue(owner)).find((q) => q.id === o.id)!;
    expect(waiting).toMatchObject({ attempts: 1, state: "waiting" });
    await expect(logCall(owner, { direction: "OUTBOUND", disposition: "CALL_BACK", orderId: o.id })).rejects.toBeInstanceOf(ValidationError);
    await logCall(owner, { direction: "OUTBOUND", disposition: "CALL_BACK", orderId: o.id, callbackAt: "2030-01-01T15:00" });
    expect(await db.followUpTask.count({ where: { orderId: o.id, assigneeId: owner.userId } })).toBe(1);
    const r = await logCall(owner, { direction: "OUTBOUND", disposition: "CONFIRMED", orderId: o.id });
    expect(r.confirmedOrder).toBe(true);
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("CONFIRMED");
    expect((await getConfirmationQueue(owner)).some((q) => q.id === o.id)).toBe(false);
  });

  it("never cancels automatically and refuses confirming without orders.update", async () => {
    const o = await websiteOrder("01611000008");
    const r = await logCall(crm, { direction: "OUTBOUND", disposition: "CANCEL_REQUESTED", orderId: o.id });
    expect(r.suggestCancel).toBe(true);
    expect((await db.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PENDING_CONFIRMATION");
    await expect(logCall(crm, { direction: "OUTBOUND", disposition: "CONFIRMED", orderId: o.id })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("leads (SRS §9)", () => {
  it("links to an existing customer, refuses a duplicate open lead, and becomes one customer when won", async () => {
    const o = await websiteOrder("01611000009");
    const linked = await createLead(crm, { name: "Salma", phone: "01611000009", source: "FACEBOOK", interest: "Wholesale mugs" });
    expect(linked.customerId).toBe(o.customerId);
    await expect(createLead(crm, { name: "Salma", phone: "01611000009", source: "PHONE", interest: "Again" })).rejects.toBeInstanceOf(ConflictError);
    const fresh = await createLead(crm, { name: "New Person", phone: "01611000010", source: "PHONE", interest: "Gift set" });
    await expect(moveLead(crm, fresh.id, { stage: "WON" })).rejects.toBeInstanceOf(DomainError);
    await moveLead(crm, fresh.id, { stage: "CONTACTED" });
    await moveLead(crm, fresh.id, { stage: "WON" });
    const won = await db.lead.findUniqueOrThrow({ where: { id: fresh.id } });
    expect(won.customerId).not.toBeNull();
    expect(await db.customer.count({ where: { businessId, phoneE164: "+8801611000010" } })).toBe(1);
    await expect(moveLead(crm, linked.id, { stage: "LOST" })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("customer tickets (IDOR, internal notes)", () => {
  it("shows a customer only their own tickets and never internal notes", async () => {
    const u1 = await db.user.create({ data: { id: randomUUID(), email: `c1-${key()}@example.test`, name: "Customer One", kind: "CUSTOMER" } });
    const u2 = await db.user.create({ data: { id: randomUUID(), email: `c2-${key()}@example.test`, name: "Customer Two", kind: "CUSTOMER" } });
    const t = await createTicketByCustomer(businessId, u1, { subject: "Where is my parcel?", category: "DELIVERY", body: "It has been five days." });
    expect(await getTicketForUser(businessId, u2.id, t.number)).toBeNull();
    await expect(replyAsCustomer(businessId, u2, t.number, { body: "hi" })).rejects.toThrow();
    await replyAsStaff(owner, t.id, { body: "Courier says tomorrow", internal: true });
    await replyAsStaff(owner, t.id, { body: "It will arrive tomorrow.", waitForCustomer: true });
    const view = (await getTicketForUser(businessId, u1.id, t.number))!;
    expect(view.messages.map((m) => m.body)).toEqual(["It has been five days.", "It will arrive tomorrow."]);
    expect(view.status).toBe("PENDING_CUSTOMER");
    const stored = await db.supportTicket.findUniqueOrThrow({ where: { id: t.id } });
    expect(stored.firstResponseAt).not.toBeNull();
    await replyAsCustomer(businessId, u1, t.number, { body: "Thanks" });
    expect((await db.supportTicket.findUniqueOrThrow({ where: { id: t.id } })).status).toBe("OPEN");
  });
});

describe("consent", () => {
  it("records consent changes with an append-only log", async () => {
    const o = await websiteOrder("01611000011");
    await expect(recordConsentByStaff(crm, o.customerId, { channel: "SMS", purpose: "MARKETING", granted: true, source: "" })).rejects.toBeInstanceOf(Error);
    await recordConsentByStaff(crm, o.customerId, { channel: "SMS", purpose: "MARKETING", granted: true, source: "Phone call" });
    await recordConsentByStaff(crm, o.customerId, { channel: "SMS", purpose: "MARKETING", granted: true, source: "Phone call" });
    await recordConsentByStaff(crm, o.customerId, { channel: "SMS", purpose: "MARKETING", granted: false, source: "Asked to stop" });
    const logs = await db.consentLog.findMany({ where: { customerId: o.customerId }, orderBy: { createdAt: "asc" } });
    expect(logs.map((l) => l.granted)).toEqual([true, false]);
    await expect(db.consentLog.delete({ where: { id: logs[0]!.id } })).rejects.toThrow(/append-only/);
  });
});
