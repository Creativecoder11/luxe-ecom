import { beforeEach, describe, expect, it, vi } from "vitest";

/** Team scope is enforced, not just stored: the real services and scope rules run on an in-memory client. */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/modules/audit/service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/auth/password", () => ({ hashPassword: async () => "hash" }));

import { getCustomer360, listCustomers } from "@/modules/crm/customer-360";
import { exportCustomersCsv } from "@/modules/crm/customer-export";
import { createTask, listLeads, listTasks } from "@/modules/crm/work.service";
import type { StaffActor } from "@/modules/identity/actor";
import { assertCustomerInScope, assertOrderInScope, isAssignedOnly, saveStaffScope, scopedAssignees } from "@/modules/identity/scope";
import { createStaff } from "@/modules/identity/staff.service";
import { addTeamMember, removeTeamMember, saveTeam } from "@/modules/identity/team.service";
import { assigneeScopeSql, orderScopeSql } from "@/modules/reports/sql";
import { listCalls } from "@/modules/support/call.service";
import { getTicket, listTickets } from "@/modules/support/ticket.service";

const B = "b1";
const P = ["staff.manage", "customers.view", "customers.manage", "customers.export", "support.view", "support.manage", "orders.view"];
const actor = (id: string, over: object = {}) => ({ kind: "staff", businessId: B, userId: `u-${id}`, staffId: id, name: id, roleKey: "agent", permissions: new Set(P), ...over }) as unknown as StaffActor;
const member = actor("member");
const full = actor("full");
const owner = actor("member", { roleKey: "owner" });
const role = { id: "r", key: "agent", businessId: B, permissions: P };
const staff = (id: string, businessId = B) => ({ id, businessId, userId: `u-${id}`, status: "ACTIVE", role, roleId: "r", user: { status: "ACTIVE" } });

beforeEach(() => {
  const north = { id: "north", businessId: B, isActive: true, name: "North" };
  const old = { id: "old", businessId: B, isActive: false, name: "Old" };
  const inTeam = (team: object & { id: string }, id: string) => ({ teamId: team.id, staffId: id, team, staff: { userId: `u-${id}` } });
  fake.reset({
    staffMember: ["member", "mate", "other", "oldmate", "full"].map((id) => staff(id)),
    role: [role],
    staffTeam: [north, old, { id: "south", businessId: B, isActive: true, name: "South" }, { id: "foreign", businessId: "b2", isActive: true, name: "Foreign" }],
    staffTeamMember: [inTeam(north, "member"), inTeam(north, "mate"), inTeam(old, "member"), inTeam(old, "oldmate"), inTeam({ id: "south", isActive: true } as { id: string }, "other")],
    staffTeamScope: [{ staffId: "member" }, { staffId: "loner" }],
    staffScope: [],
    lead: ["member", "mate", "other", "oldmate"].map((id) => ({ id: `l-${id}`, businessId: B, assigneeId: `u-${id}`, stage: "NEW", number: id, customerId: null, phoneE164: null, email: null })),
    followUpTask: ["member", "mate", "other"].map((id) => ({ id: `k-${id}`, businessId: B, assigneeId: `u-${id}`, status: "OPEN", dueAt: new Date() })),
    supportTicket: ["member", "mate", "other"].map((id) => ({ id: `t-${id}`, businessId: B, assigneeId: `u-${id}`, status: "OPEN", messages: [], customer: null, requester: null })),
    callLog: ["member", "mate", "other"].map((id) => ({ id: `c-${id}`, businessId: B, agentId: `u-${id}`, phoneE164: "+8801711000001" })),
    orderAssignment: ["member", "mate", "other"].map((id) => ({ orderId: `o-${id}`, assigneeId: `u-${id}` })),
    customer: ["member", "mate", "other"].map((id) => ({ id: `cu-${id}`, businessId: B, name: id, phoneE164: "+8801711000001", email: null, tags: [], consents: [], orders: [], leads: [], tasks: [], tickets: [{ assigneeId: `u-${id}` }], createdAt: new Date() })),
    warehouse: [{ id: "w1", businessId: B }],
    user: [],
  });
});

const ids = (r: { rows: { id: string }[] }) => r.rows.map((x) => x.id).sort();
const FORBIDDEN = { code: "FORBIDDEN" };
const NOT_FOUND = { code: "NOT_FOUND" };

describe("whose records a team-limited member sees", () => {
  it("is their own and those of their active teams; an owner and unlimited staff see all", async () => {
    expect((await scopedAssignees(member))!.sort()).toEqual(["u-mate", "u-member"]);
    expect(await scopedAssignees(full)).toBeNull();
    expect(await scopedAssignees(owner)).toBeNull();
    expect(await isAssignedOnly(member)).toBe(true);
  });
  it("is only their own when they are in no active team", async () => {
    expect(await scopedAssignees(actor("loner"))).toEqual(["u-loner"]);
    fake.table("staffTeamMember").length = 0;
    expect(await scopedAssignees(member)).toEqual(["u-member"]);
  });
  it("is only their own when they are limited to assigned records", async () => {
    fake.table("staffScope").push({ staffId: "member", assignedOnly: true, warehouseIds: [], locationIds: [] });
    expect(await scopedAssignees(member)).toEqual(["u-member"]);
  });
  it("needs the limit: membership alone changes nothing", async () => {
    expect(await scopedAssignees(actor("mate"))).toBeNull();
  });
});

describe("team scope in lists, details, totals and exports", () => {
  it("leads, follow-ups, tickets, calls and customers", async () => {
    expect(ids(await listLeads(member, {}))).toEqual(["l-mate", "l-member"]);
    expect((await listLeads(member, {})).total).toBe(2);
    expect(ids(await listTasks(member, { scope: "all" }))).toEqual(["k-mate", "k-member"]);
    expect(ids(await listTasks(member, {}))).toEqual(["k-member"]);
    expect(ids(await listTickets(member, {}))).toEqual(["t-mate", "t-member"]);
    expect(ids(await listCalls(member, {}))).toEqual(["c-mate", "c-member"]);
    expect(ids(await listCalls(member, { mine: true }))).toEqual(["c-member"]);
    expect(ids(await listCustomers(member, {}))).toEqual(["cu-mate", "cu-member"]);
    expect((await exportCustomersCsv(member, {})).rowCount).toBe(2);
    expect((await listLeads(full, {})).total).toBe(4);
  });
  it("details by id", async () => {
    expect((await getTicket(member, "t-mate")).id).toBe("t-mate");
    await expect(getTicket(member, "t-other")).rejects.toMatchObject(NOT_FOUND);
    await assertOrderInScope(member, "o-mate");
    await expect(assertOrderInScope(member, "o-other")).rejects.toMatchObject(NOT_FOUND);
    await assertCustomerInScope(member, "cu-mate");
    await expect(assertCustomerInScope(member, "cu-other")).rejects.toMatchObject(NOT_FOUND);
  });
  it("reports", async () => {
    expect((await orderScopeSql(member)).values).toEqual([["u-member", "u-mate"]]);
    expect((await assigneeScopeSql(member, "x")).values).toEqual([["u-member", "u-mate"]]);
    expect((await orderScopeSql(full)).sql).toBe("");
  });
  it("linking: a teammate's record may be linked, another team's may not", async () => {
    const task = { title: "Follow up", dueAt: "2030-01-01T10:00", assigneeId: "u-member" };
    expect((await createTask(member, { ...task, leadId: "l-mate" })).leadId).toBe("l-mate");
    await expect(createTask(member, { ...task, leadId: "l-other" })).rejects.toMatchObject(NOT_FOUND);
  });
});

describe("M1: the customer page shows limited staff only records in their scope", () => {
  const nested = async (who: StaffActor) => {
    fake.calls.length = 0;
    await getCustomer360(who, "cu-member");
    const query = fake.calls.filter((c) => c.key === "customer.findFirst").at(-1)!.args as { include: Record<string, { where?: unknown }> };
    const credit = fake.calls.find((c) => c.key === "returnRequest.aggregate")!.args as { where: { order: unknown } };
    return { where: Object.fromEntries(["orders", "calls", "tickets", "tasks", "leads"].map((k) => [k, query.include[k]!.where])), credit: credit.where.order };
  };
  beforeEach(() => Object.assign(fake.table("customer")[0]!, { addresses: [], identities: [], consentLogs: [], notes: [], calls: [], tickets: [{ assigneeId: "u-member", createdAt: new Date(), number: "T", subject: "S", status: "OPEN" }] }));
  it("filters every nested list and the store credit", async () => {
    const assigned = { assigneeId: { in: ["u-member", "u-mate"] } };
    const order = { orderAssignment: { is: assigned } };
    expect(await nested(member)).toEqual({ where: { orders: order, calls: { agentId: assigned.assigneeId }, tickets: assigned, tasks: assigned, leads: assigned }, credit: { AND: [{ customerId: "cu-member" }, order] } });
  });
  it("filters nothing for staff without limits", async () => {
    expect((await nested(full)).where).toEqual({ orders: {}, calls: {}, tickets: {}, tasks: {}, leads: {} });
  });
  it("counts and sums of the list and the export use the same orders", async () => {
    const order = { orderAssignment: { is: { assigneeId: { in: ["u-member", "u-mate"] } } } };
    await listCustomers(member, {});
    await exportCustomersCsv(member, {});
    const lists = fake.calls.filter((c) => c.key === "customer.findMany").map((c) => JSON.stringify(c.args));
    expect(lists).toHaveLength(2);
    for (const l of lists) expect(l).toContain(JSON.stringify(order));
    for (const c of fake.calls.filter((c) => c.key === "order.groupBy")) expect(JSON.stringify(c.args)).toContain(JSON.stringify(order));
  });
});

describe("who may change teams and team limits", () => {
  const scope = (over: object = {}) => ({ assignedOnly: false, teamOnly: true, warehouseIds: [], locationIds: [], ...over });
  it("a team limit is saved, replaced and removed", async () => {
    await saveStaffScope(full, "mate", scope());
    expect(fake.table("staffTeamScope").some((s) => s.staffId === "mate")).toBe(true);
    await saveStaffScope(full, "mate", scope({ teamOnly: false, assignedOnly: true }));
    expect(fake.table("staffTeamScope").some((s) => s.staffId === "mate")).toBe(false);
    await expect(saveStaffScope(full, "mate", scope({ assignedOnly: true }))).rejects.toMatchObject({ code: "VALIDATION" });
  });
  it("a team-limited manager cannot widen anyone beyond their teams", async () => {
    fake.table("staffScope").push({ staffId: "mate", assignedOnly: true, warehouseIds: [], locationIds: [] }, { staffId: "other", assignedOnly: true, warehouseIds: [], locationIds: [] });
    await saveStaffScope(member, "mate", scope());
    await expect(saveStaffScope(member, "mate", scope({ teamOnly: false }))).rejects.toMatchObject(FORBIDDEN);
    // "other" is in South: limited to that team they would see more than this manager.
    await expect(saveStaffScope(member, "other", scope())).rejects.toMatchObject(FORBIDDEN);
    await expect(saveStaffScope(member, "member", scope({ teamOnly: false }))).rejects.toMatchObject(FORBIDDEN);
  });
  it("a team-limited manager cannot reach more through membership", async () => {
    fake.table("staffScope").push(...["mate", "other"].map((staffId) => ({ staffId, assignedOnly: true, warehouseIds: [], locationIds: [] })));
    // Pulling someone into their own team would show that person's records.
    await expect(addTeamMember(member, "north", "other")).rejects.toMatchObject(FORBIDDEN);
    await expect(addTeamMember(member, "south", "mate")).rejects.toMatchObject(NOT_FOUND);
    await expect(addTeamMember(member, "south", "member")).rejects.toMatchObject(FORBIDDEN);
    await expect(saveTeam(member, "old", { name: "Old", isActive: true })).rejects.toMatchObject(FORBIDDEN);
    await expect(saveTeam(member, null, { name: "New" })).rejects.toMatchObject(FORBIDDEN);
    await removeTeamMember(member, "north", "mate");
    expect(await scopedAssignees(member)).toEqual(["u-member"]);
  });
  it("nobody reaches another business's team", async () => {
    await expect(addTeamMember(full, "foreign", "mate")).rejects.toMatchObject(NOT_FOUND);
    fake.table("staffMember").push(staff("stranger", "b2"));
    await expect(addTeamMember(full, "north", "stranger")).rejects.toMatchObject(NOT_FOUND);
  });
  it("an account created by a team-limited manager starts with assigned records only", async () => {
    const { staffId } = await createStaff(member, { name: "New Person", email: "n@example.test", roleId: "r" });
    expect(fake.table("staffScope").find((s) => s.staffId === staffId)).toMatchObject({ assignedOnly: true });
  });
});
