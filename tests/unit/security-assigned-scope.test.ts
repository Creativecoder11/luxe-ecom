import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * High finding 2: staff limited to assigned records could link any customer, order, lead or ticket (or a phone
 * number) to a record assigned to themselves, which put that customer in their scope. Also: matching a customer by
 * phone must never leave the business. The real services and scope rules run on an in-memory client.
 */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/modules/audit/service", () => ({ recordAudit: async () => undefined }));

import { findCustomerByPhone } from "@/modules/crm/customer-360";
import { createLead, createTask, moveLead } from "@/modules/crm/work.service";
import { resolveOrderCustomer } from "@/modules/customers/customer.service";
import type { StaffActor } from "@/modules/identity/actor";
import { assertCustomerInScope } from "@/modules/identity/scope";
import { logCall } from "@/modules/support/call.service";
import { createTicketByStaff } from "@/modules/support/ticket.service";

const B = "b1";
const OTHER_PHONE = "+8801711000002";
const permissions = ["customers.view", "customers.manage", "support.view", "support.manage", "orders.view"];
const actor = (userId: string, staffId: string, granted = permissions) => ({ kind: "staff", businessId: B, userId, staffId, name: userId, roleKey: "crm_agent", permissions: new Set(granted) }) as unknown as StaffActor;
const limited = actor("agent", "s-agent");
const full = actor("lead-agent", "s-full");

const customer = (id: string, phoneE164: string, more: object = {}) => ({ id, businessId: B, phoneE164, name: id, userId: null, orders: [], leads: [], tasks: [], tickets: [], ...more });
const lead = (id: string, assigneeId: string, more: object = {}) => ({ id, businessId: B, number: id, assigneeId, customerId: null, phoneE164: null, email: null, name: "Person", stage: "NEW", ...more });
const order = (id: string, assigneeId: string, customerId: string, more: object = {}) => ({ id, businessId: B, number: id, status: "DELIVERED", customerId, contactPhoneE164: "+8801711000009", placedByUserId: null, orderAssignment: { assigneeId }, ...more });

beforeEach(() => {
  fake.reset({
    staffScope: [{ staffId: "s-agent", assignedOnly: true, warehouseIds: [], locationIds: [] }],
    staffMember: [
      { id: "s-agent", userId: "agent", businessId: B, status: "ACTIVE", user: { status: "ACTIVE" } },
      { id: "s-full", userId: "lead-agent", businessId: B, status: "ACTIVE", user: { status: "ACTIVE" } },
    ],
    customer: [
      customer("c-mine", "+8801711000001", { tickets: [{ assigneeId: "agent" }], orders: [{ orderAssignment: { assigneeId: "agent" } }] }),
      customer("c-other", OTHER_PHONE, { tickets: [{ assigneeId: "lead-agent" }] }),
      customer("c-foreign", "+8801711000003", { businessId: "b2", tickets: [{ assigneeId: "agent" }] }),
    ],
    order: [order("o-mine", "agent", "c-mine"), order("o-mine-unassigned", "lead-agent", "c-mine"), order("o-other", "lead-agent", "c-other"), order("o-foreign", "agent", "c-foreign", { businessId: "b2" })],
    orderAssignment: [{ orderId: "o-mine", assigneeId: "agent" }],
    lead: [lead("l-mine", "agent", { customerId: "c-mine" }), lead("l-other", "lead-agent", { customerId: "c-other", phoneE164: OTHER_PHONE }), lead("l-foreign", "agent", { businessId: "b2", customerId: "c-foreign" })],
    supportTicket: [
      { id: "t-mine", businessId: B, number: "t-mine", assigneeId: "agent", customerId: "c-mine", firstResponseAt: null },
      { id: "t-other", businessId: B, number: "t-other", assigneeId: "lead-agent", customerId: "c-other", firstResponseAt: null },
      { id: "t-foreign", businessId: "b2", number: "t-foreign", assigneeId: "agent", customerId: "c-foreign", firstResponseAt: null },
    ],
    followUpTask: [],
    callLog: [],
  });
});

const task = { title: "Follow up", dueAt: "2030-01-01T10:00", assigneeId: "agent" };
const call = { direction: "OUTBOUND", disposition: "INFO_GIVEN", phone: "01711000008" };
const callBack = { direction: "OUTBOUND", disposition: "CALL_BACK", callbackAt: "2030-01-01T10:00" };
const ticket = { subject: "Late parcel", category: "DELIVERY", channel: "PHONE", body: "Called about it" };
const newLead = { name: "Someone", source: "PHONE", interest: "Mugs" };
const NOT_FOUND = { code: "NOT_FOUND" };
const links = [["customerId", "c"], ["orderId", "o"], ["leadId", "l"], ["ticketId", "t"]] as const;

describe("follow-up tasks", () => {
  it.each(links)("refuses someone else's record as %s", async (key, p) => {
    await expect(createTask(limited, { ...task, [key]: `${p}-other` })).rejects.toMatchObject(NOT_FOUND);
    expect(fake.table("followUpTask")).toEqual([]);
  });
  it.each(links)("accepts an own record as %s", async (key, p) => {
    expect(await createTask(limited, { ...task, [key]: `${p}-mine` })).toMatchObject({ [key]: `${p}-mine`, customerId: "c-mine" });
  });
  it.each(links)("accepts any record of the business as %s for staff who are not limited", async (key, p) => {
    expect(await createTask(full, { ...task, [key]: `${p}-other` })).toMatchObject({ [key]: `${p}-other`, customerId: "c-other" });
  });
  it.each(links)("refuses another business's record as %s for everyone", async (key, p) => {
    for (const who of [limited, full]) await expect(createTask(who, { ...task, [key]: `${p}-foreign` })).rejects.toMatchObject(NOT_FOUND);
    expect(fake.table("followUpTask")).toEqual([]);
  });
});

describe("leads", () => {
  it("is not linked to a customer outside the scope by phone", async () => {
    fake.table("lead").find((l) => l.id === "l-other")!.stage = "LOST";
    expect((await createLead(limited, { ...newLead, phone: "01711000002" })).customerId).toBeNull();
  });
  it("is linked by phone to an own customer, and to any customer by staff who are not limited", async () => {
    expect((await createLead(limited, { ...newLead, phone: "01711000001" })).customerId).toBe("c-mine");
    fake.table("lead").find((l) => l.id === "l-other")!.stage = "LOST";
    expect((await createLead(full, { ...newLead, phone: "01711000002" })).customerId).toBe("c-other");
  });
  it("winning a lead does not attach an existing customer outside the scope, and changes nothing", async () => {
    Object.assign(fake.table("lead")[0]!, { customerId: null, phoneE164: OTHER_PHONE, stage: "QUALIFIED" });
    await expect(moveLead(limited, "l-mine", { stage: "WON" })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    expect(fake.table("lead")[0]).toMatchObject({ customerId: null, stage: "QUALIFIED" });
    await moveLead(full, "l-mine", { stage: "WON" });
    expect(fake.table("lead")[0]).toMatchObject({ customerId: "c-other", stage: "WON" });
  });
  it("winning a lead still creates a new customer, or uses an own one", async () => {
    Object.assign(fake.table("lead")[0]!, { customerId: null, phoneE164: "+8801711000077", stage: "QUALIFIED" });
    await moveLead(limited, "l-mine", { stage: "WON" });
    expect(fake.table("customer").find((c) => c.phoneE164 === "+8801711000077")?.id).toBe(fake.table("lead")[0]!.customerId);
    Object.assign(fake.table("lead")[0]!, { customerId: null, phoneE164: "+8801711000001", stage: "QUALIFIED" });
    await moveLead(limited, "l-mine", { stage: "WON" });
    expect(fake.table("lead")[0]!.customerId).toBe("c-mine");
  });
});

describe("tickets opened by staff", () => {
  it("refuses a customer outside the scope or of another business", async () => {
    for (const id of ["c-other", "c-foreign"]) await expect(createTicketByStaff(limited, { ...ticket, customerId: id })).rejects.toMatchObject(NOT_FOUND);
    await expect(createTicketByStaff(full, { ...ticket, customerId: "c-foreign" })).rejects.toMatchObject(NOT_FOUND);
    expect(fake.writes()).toEqual([]);
  });
  it("refuses an order that is not assigned to the actor, even of an own customer", async () => {
    await expect(createTicketByStaff(limited, { ...ticket, customerId: "c-mine", orderId: "o-mine-unassigned" })).rejects.toMatchObject({ code: "VALIDATION" });
    expect((await createTicketByStaff(limited, { ...ticket, customerId: "c-mine", orderId: "o-mine" })).orderId).toBe("o-mine");
    expect((await createTicketByStaff(full, { ...ticket, customerId: "c-mine", orderId: "o-mine-unassigned" })).orderId).toBe("o-mine-unassigned");
  });
});

describe("calls", () => {
  it.each(links)("refuses someone else's record as %s, and changes nothing", async (key, p) => {
    await expect(logCall(limited, { ...call, [key]: `${p}-other` })).rejects.toMatchObject(NOT_FOUND);
    expect(fake.table("callLog")).toEqual([]);
    expect(fake.table("lead").find((l) => l.id === "l-other")!.stage).toBe("NEW");
    expect(fake.table("supportTicket").find((t) => t.id === "t-other")!.firstResponseAt).toBeNull();
  });
  it.each(links)("accepts an own record as %s", async (key, p) => {
    expect((await logCall(limited, { ...call, [key]: `${p}-mine` })).call).toMatchObject({ [key]: `${p}-mine`, customerId: "c-mine" });
  });
  it.each(links)("refuses another business's record as %s for everyone", async (key, p) => {
    for (const who of [limited, full]) await expect(logCall(who, { ...call, [key]: `${p}-foreign` })).rejects.toMatchObject(NOT_FOUND);
    expect(fake.table("callLog")).toEqual([]);
  });
  it("by phone, links neither the call nor its call-back task to a customer outside the scope", async () => {
    await logCall(limited, { ...callBack, phone: "01711000002" });
    expect(fake.table("callLog")[0]!.customerId).toBeNull();
    expect(fake.table("followUpTask")[0]!.customerId).toBeNull();
    await expect(assertCustomerInScope(limited, "c-other")).rejects.toMatchObject(NOT_FOUND);
  });
  it("by phone, still links own customers, and any customer for staff who are not limited", async () => {
    await logCall(limited, { ...callBack, phone: "01711000001" });
    await logCall(full, { ...callBack, phone: "01711000002" });
    expect(fake.table("followUpTask").map((t) => t.customerId)).toEqual(["c-mine", "c-other"]);
  });
  it("rolls the call back when its call-back task cannot be created", async () => {
    fake.table("staffMember")[0]!.status = "SUSPENDED";
    await expect(logCall(limited, { ...callBack, leadId: "l-mine", phone: "01711000001" })).rejects.toMatchObject({ code: "VALIDATION" });
    expect(fake.writes()).toContain("callLog.create");
    expect(fake.table("callLog")).toEqual([]);
    expect(fake.table("lead")[0]!.stage).toBe("NEW");
  });
});

describe("permissions come before anything else", () => {
  it("refuses without reading or writing a record", async () => {
    const none = actor("agent", "s-agent", ["customers.view", "support.view"]);
    for (const attempt of [() => createTask(none, task), () => createLead(none, newLead), () => moveLead(none, "l-mine", { stage: "WON" }), () => createTicketByStaff(none, { ...ticket, customerId: "c-mine" }), () => logCall(none, call)])
      await expect(attempt()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fake.calls).toEqual([]);
  });
});

describe("matching a customer by phone or login stays in the business", () => {
  const tx = fake.db as Parameters<typeof resolveOrderCustomer>[0];
  const person = { name: "Buyer", email: null };
  it("does not use a login's customer record of another business", async () => {
    Object.assign(fake.table("customer").find((c) => c.id === "c-foreign")!, { userId: "u1" });
    expect((await resolveOrderCustomer(tx, B, { ...person, phoneE164: "+8801711000001", userId: "u1" })).id).toBe("c-mine");
    const created = await resolveOrderCustomer(tx, B, { ...person, phoneE164: "+8801711000088", userId: "u1" });
    expect(fake.table("customer").find((c) => c.id === created.id)).toMatchObject({ businessId: B, userId: null });
    expect(fake.table("customer").find((c) => c.id === "c-foreign")).toMatchObject({ businessId: "b2", userId: "u1" });
  });
  it("keeps using the login's own record of this business", async () => {
    fake.table("customer")[0]!.userId = "u1";
    expect((await resolveOrderCustomer(tx, B, { ...person, phoneE164: OTHER_PHONE, userId: "u1" })).id).toBe("c-mine");
  });
  it("never links a login to an existing customer because the phone matches", async () => {
    expect((await resolveOrderCustomer(tx, B, { ...person, phoneE164: OTHER_PHONE, userId: "u2" })).id).toBe("c-other");
    expect(fake.table("customer").find((c) => c.id === "c-other")!.userId).toBeNull();
  });
  it("does not match another business's customer by primary or extra phone", async () => {
    fake.table("customerIdentity").push(
      { id: "i1", businessId: B, type: "PHONE", value: "+8801711000066", customer: { id: "c-foreign", name: "c-foreign", businessId: "b2" } },
      { id: "i2", businessId: B, type: "PHONE", value: "+8801711000067", customer: { id: "c-mine", name: "c-mine", businessId: B } },
    );
    expect(await findCustomerByPhone(tx, B, "+8801711000003")).toBeNull();
    expect(await findCustomerByPhone(tx, B, "+8801711000066")).toBeNull();
    expect(await findCustomerByPhone(tx, B, "+8801711000067")).toMatchObject({ id: "c-mine" });
  });
});
