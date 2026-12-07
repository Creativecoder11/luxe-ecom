import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * High finding 1: a customer record is found by an unverified phone number, so an account linked to it must not
 * see other people's orders, returns or tickets on that record. The real services run on an in-memory client.
 */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/modules/audit/service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/modules/features/flags", () => ({ isModuleEnabled: async () => true, assertModuleEnabled: async () => undefined, enabledModuleKeys: async () => new Set<string>() }));
vi.mock("@/lib/security/rate-limit", async (original) => ({ ...(await original<object>()), consumeRateLimit: async () => undefined }));

import { getOrderForUser, listOrdersForUser } from "@/modules/checkout/checkout.service";
import type { StaffActor } from "@/modules/identity/actor";
import { listReturnsForUser, requestReturnAsCustomer } from "@/modules/returns/return.service";
import { createTicketByCustomer, createTicketByStaff, createTicketFromContactForm, getTicketForUser, listTicketsForUser, replyAsCustomer } from "@/modules/support/ticket.service";
import { createAccount } from "@/modules/wholesale/account.service";

const B = "b1";
/** Registered with the victim's phone number, so the customer record of that number is linked to this login. */
const intruder = { id: "intruder", name: "Intruder" };
const customer = { id: "c1", businessId: B, userId: intruder.id, phoneE164: "+8801711000001", name: "Victim", type: "RETAIL", wholesaleAccount: null };
const guestOrder = { id: "o-guest", businessId: B, number: "ORD-1", placedByUserId: null, customerId: "c1", customer, items: [], status: "DELIVERED", deliveredAt: new Date() };
const ownOrder = { id: "o-own", businessId: B, number: "ORD-2", placedByUserId: intruder.id, customerId: "c1", customer, items: [], status: "DELIVERED", deliveredAt: new Date() };
const staff = { kind: "staff", businessId: B, userId: "agent", staffId: "s1", name: "Agent", roleKey: "owner", permissions: new Set(["support.manage", "wholesale.manage"]) } as unknown as StaffActor;
const ticketInput = { customerId: "c1", subject: "Late parcel", category: "DELIVERY", channel: "PHONE", body: "Called about it" };

beforeEach(() => {
  fake.reset({
    user: [intruder],
    customer: [customer],
    order: [guestOrder, ownOrder],
    orderItem: [{ id: "i1", productId: "p1", order: guestOrder }],
    returnRequest: [
      { id: "r1", businessId: B, number: "RET-1", order: guestOrder },
      { id: "r2", businessId: B, number: "RET-2", order: ownOrder },
    ],
    supportTicket: [
      { id: "t1", businessId: B, number: "TKT-1", customer, customerId: "c1", requesterUserId: null, status: "OPEN" },
      { id: "t2", businessId: B, number: "TKT-2", customer, customerId: "c1", requesterUserId: intruder.id, status: "OPEN" },
    ],
    business: [{ id: B, currency: "BDT" }],
    businessSettings: [{ businessId: B, returnWindowDays: 7 }],
  });
});

const numbers = (rows: unknown) => (rows as { number: string }[]).map((r) => r.number);

describe("orders of a linked customer record", () => {
  it("lists and opens only orders the account placed", async () => {
    expect(numbers(await listOrdersForUser(B, intruder.id))).toEqual(["ORD-2"]);
    expect(await getOrderForUser(B, intruder.id, "ORD-1")).toBeNull();
    expect(await getOrderForUser(B, intruder.id, "ORD-2")).not.toBeNull();
  });
});

describe("returns of a linked customer record", () => {
  it("lists only returns of orders the account placed", async () => {
    expect(numbers(await listReturnsForUser(B, intruder.id))).toEqual(["RET-2"]);
  });
  it("refuses to request a return of someone else's order, without writing", async () => {
    await expect(requestReturnAsCustomer(B, intruder.id, "ORD-1", { reason: "Changed my mind", lines: [{ orderItemId: "i1", quantity: 1 }] })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fake.writes()).toEqual([]);
  });
});

describe("tickets of a linked customer record", () => {
  it("lists, opens and answers only tickets the account raised", async () => {
    expect(numbers(await listTicketsForUser(B, intruder.id))).toEqual(["TKT-2"]);
    expect(await getTicketForUser(B, intruder.id, "TKT-1")).toBeNull();
    await expect(replyAsCustomer(B, intruder, "TKT-1", { body: "hello" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fake.writes()).toEqual([]);
    expect(await getTicketForUser(B, intruder.id, "TKT-2")).not.toBeNull();
    await replyAsCustomer(B, intruder, "TKT-2", { body: "hello" });
    expect(fake.writes()).toContain("supportMessage.create");
  });
  it("hides tickets staff opened earlier in the name of the linked login, except about an order it placed", async () => {
    fake.table("supportTicket").push(
      { id: "t3", businessId: B, number: "TKT-3", customer, requesterUserId: intruder.id, createdById: "agent", order: guestOrder, status: "OPEN" },
      { id: "t4", businessId: B, number: "TKT-4", customer, requesterUserId: intruder.id, createdById: "agent", order: ownOrder, status: "OPEN" },
    );
    expect(numbers(await listTicketsForUser(B, intruder.id))).toEqual(["TKT-2", "TKT-4"]);
  });
  it("shows nothing of another business", async () => {
    expect(await listOrdersForUser("b2", intruder.id)).toEqual([]);
    expect(await listReturnsForUser("b2", intruder.id)).toEqual([]);
    expect(await listTicketsForUser("b2", intruder.id)).toEqual([]);
    expect(await getTicketForUser("b2", intruder.id, "TKT-2")).toBeNull();
  });
  it("links an order to a new ticket only when the account placed it", async () => {
    const input = { subject: "My order", category: "ORDER", body: "Where is my order please?" };
    await expect(createTicketByCustomer(B, intruder, { ...input, orderNumber: "ORD-1" })).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await createTicketByCustomer(B, intruder, { ...input, orderNumber: "ORD-2" })).orderId).toBe("o-own");
    const contact = { ...input, name: "Someone", phone: "01711000001" };
    expect((await createTicketFromContactForm(B, intruder, { ...contact, orderNumber: "ORD-1" }, "ip")).orderId).toBeNull();
    expect((await createTicketFromContactForm(B, intruder, { ...contact, orderNumber: "ORD-2" }, "ip")).orderId).toBe("o-own");
  });
  it("does not show a ticket opened by staff to the login on the record, unless that login placed the order", async () => {
    const plain = await createTicketByStaff(staff, ticketInput);
    expect(plain.requesterUserId).toBeNull();
    expect((await createTicketByStaff(staff, { ...ticketInput, orderId: "o-guest" })).requesterUserId).toBeNull();
    expect((await createTicketByStaff(staff, { ...ticketInput, orderId: "o-own" })).requesterUserId).toBe(intruder.id);
    expect(await getTicketForUser(B, intruder.id, plain.number)).toBeNull();
  });
});

describe("wholesale account of a linked customer record", () => {
  const input = { customerId: "c1", companyName: "Victim Traders", paymentTermsDays: "0", minOrder: "", creditLimit: "" };
  it("is opened only after staff confirmed that the login belongs to the business", async () => {
    await expect(createAccount(staff, input)).rejects.toMatchObject({ code: "VALIDATION", fieldErrors: { confirmLogin: expect.any(String) } });
    expect(fake.writes()).toEqual([]);
    await createAccount(staff, { ...input, confirmLogin: "on" });
    expect(fake.writes()).toContain("wholesaleAccount.create");
  });
  it("leaves nothing behind when opening it fails, and refuses another business's customer or a missing permission", async () => {
    await expect(createAccount({ ...staff, businessId: "b2" }, { ...input, confirmLogin: "on" })).rejects.toBeInstanceOf(Error);
    await expect(createAccount({ ...staff, permissions: new Set() }, { ...input, confirmLogin: "on" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    fake.table("customer").length = 0;
    await expect(createAccount(staff, { ...input, confirmLogin: "on" })).rejects.toMatchObject({ code: "VALIDATION" });
    expect(fake.table("wholesaleAccount")).toEqual([]);
  });
  it("needs no confirmation when the customer has no login", async () => {
    fake.table("customer")[0]!.userId = null;
    await createAccount(staff, input);
    expect(fake.writes()).toContain("wholesaleAccount.create");
  });
});
