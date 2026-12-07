import { beforeEach, describe, expect, it, vi } from "vitest";

/** Team members, expense locations and leave adjustments stay in one business. Real services, in-memory client. */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
const modules = vi.hoisted(() => ({ hr: true }));
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/modules/audit/service", () => ({
  recordAudit: async (tx: { auditLog: { create: (a: unknown) => Promise<unknown> } }, _actor: unknown, entry: { action: string }) => {
    if (failAudit) throw new Error("audit failed");
    await tx.auditLog.create({ data: { action: entry.action } });
  },
}));
vi.mock("@/modules/features/flags", async () => {
  const { DomainError } = await import("@/lib/errors");
  return { isModuleEnabled: async () => modules.hr, enabledModuleKeys: async () => new Set<string>(), assertModuleEnabled: async () => { if (!modules.hr) throw new DomainError("off", "MODULE_OFF"); } };
});
let failAudit = false;

import { recordExpense } from "@/modules/finance/expense.service";
import { recordLeaveAdjustment } from "@/modules/hr/hr.service";
import type { StaffActor } from "@/modules/identity/actor";
import { addTeamMember, removeTeamMember, saveTeam } from "@/modules/identity/team.service";

const B = "b1";
const actor = (userId: string, granted: string[], over: object = {}) => ({ kind: "staff", businessId: B, userId, staffId: `s-${userId}`, name: userId, roleKey: "manager", permissions: new Set(granted), ...over }) as unknown as StaffActor;
const manager = actor("manager", ["staff.manage", "finance.manage", "hr.approve"]);
const nobody = actor("nobody", ["staff.view", "finance.view", "hr.view", "hr.manage"]);
const role = { id: "r", key: "agent", permissions: [] as string[] };
const staff = (id: string, businessId = B, r = role) => ({ id, businessId, userId: `u-${id}`, role: r, roleId: r.id, user: {} });

beforeEach(() => {
  failAudit = false;
  modules.hr = true;
  fake.reset({
    staffTeam: [{ id: "t1", businessId: B, name: "Dhaka", isActive: true }, { id: "t-off", businessId: B, name: "Old", isActive: false }, { id: "t-foreign", businessId: "b2", name: "Other", isActive: true }],
    staffMember: [staff("s1"), staff("s-manager"), staff("s-foreign", "b2"), staff("s-wide", B, { id: "w", key: "wide", permissions: ["payments.refund"] })],
    staffTeamMember: [{ teamId: "t-foreign", staffId: "s1" }],
    staffScope: [{ staffId: "s-branch", assignedOnly: false, warehouseIds: [], locationIds: ["l1"] }],
    expenseCategory: [{ id: "cat", businessId: B, name: "Rent", isActive: true }, { id: "cat-foreign", businessId: "b2", name: "Rent", isActive: true }],
    retailLocation: [{ id: "l1", businessId: B, name: "Gulshan", isActive: true }, { id: "l2", businessId: B, name: "Banani", isActive: true }, { id: "l-off", businessId: B, name: "Closed", isActive: false }, { id: "l-foreign", businessId: "b2", name: "Other", isActive: true }],
    employee: [{ id: "e1", businessId: B, code: "EMP-1", userId: null }, { id: "e-own", businessId: B, code: "EMP-2", userId: "manager" }, { id: "e-foreign", businessId: "b2", code: "EMP-1", userId: null }],
    expense: [], expenseBranch: [], leaveAdjustment: [], auditLog: [],
  });
});

const NOT_FOUND = { code: "NOT_FOUND" };
const FORBIDDEN = { code: "FORBIDDEN" };
/** Every read and write of these models happened inside the transaction. */
const onlyInTransaction = (...names: string[]) => fake.calls.filter((c) => names.includes(c.key.split(".")[0]!)).every((c) => c.tx);

describe("team members", () => {
  it("refuses a team or a staff member of another business, for adding and removing", async () => {
    for (const change of [addTeamMember, removeTeamMember]) {
      await expect(change(manager, "t1", "s-foreign")).rejects.toMatchObject(NOT_FOUND);
      await expect(change(manager, "t-foreign", "s1")).rejects.toMatchObject(NOT_FOUND);
      await expect(change(manager, "missing", "s1")).rejects.toMatchObject(NOT_FOUND);
      await expect(change(manager, "t1", "missing")).rejects.toMatchObject(NOT_FOUND);
    }
    await expect(saveTeam(manager, "t-foreign", { name: "Mine now" })).rejects.toMatchObject(NOT_FOUND);
    expect(fake.writes()).toEqual([]);
  });
  it("adds and removes a member of the same business inside one transaction", async () => {
    await addTeamMember(manager, "t1", "s1");
    expect(fake.table("staffTeamMember")).toContainEqual(expect.objectContaining({ teamId: "t1", staffId: "s1" }));
    await removeTeamMember(manager, "t1", "s1");
    expect(fake.table("staffTeamMember")).toEqual([expect.objectContaining({ teamId: "t-foreign" })]);
    expect(onlyInTransaction("staffTeam", "staffMember", "staffTeamMember", "auditLog")).toBe(true);
    await expect(removeTeamMember(manager, "t1", "s1")).rejects.toMatchObject(NOT_FOUND);
  });
  it("creates a team in the actor's business, whatever the client sends", async () => {
    const { id } = await saveTeam(manager, null, { name: "Sylhet", businessId: "b2" });
    expect(fake.table("staffTeam").find((t) => t.id === id)).toMatchObject({ businessId: B, name: "Sylhet" });
  });
  it("refuses inactive teams, wider accounts, the own account and missing permission", async () => {
    await expect(addTeamMember(manager, "t-off", "s1")).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(addTeamMember(manager, "t1", "s-wide")).rejects.toMatchObject(FORBIDDEN);
    await expect(addTeamMember(manager, "t1", "s-manager")).rejects.toMatchObject(FORBIDDEN);
    fake.calls.length = 0;
    for (const attempt of [() => addTeamMember(nobody, "t1", "s1"), () => removeTeamMember(nobody, "t1", "s1"), () => saveTeam(nobody, null, { name: "Team" })]) await expect(attempt()).rejects.toMatchObject(FORBIDDEN);
    expect(fake.calls).toEqual([]);
  });
  it("rolls back when the audit record cannot be written", async () => {
    failAudit = true;
    await expect(addTeamMember(manager, "t1", "s1")).rejects.toThrow("audit failed");
    expect(fake.table("staffTeamMember")).toHaveLength(1);
  });
});

describe("expense locations", () => {
  const input = { categoryId: "cat", amount: "100", method: "CASH", spentOn: "2026-01-15" };
  it("refuses a location that is foreign, inactive or missing, and records nothing", async () => {
    for (const locationId of ["l-foreign", "l-off", "missing"]) await expect(recordExpense(manager, { ...input, locationId })).rejects.toMatchObject({ code: "VALIDATION", fieldErrors: { locationId: expect.any(String) } });
    await expect(recordExpense(manager, { ...input, categoryId: "cat-foreign", locationId: "l1" })).rejects.toMatchObject({ code: "VALIDATION" });
    expect(fake.writes()).toEqual([]);
  });
  it("records the branch with the expense inside one transaction, in the actor's business", async () => {
    const expense = await recordExpense(manager, { ...input, locationId: "l1", businessId: "b2" });
    expect(fake.table("expenseBranch")).toEqual([expect.objectContaining({ expenseId: expense.id, locationId: "l1" })]);
    expect(fake.table("expense")[0]).toMatchObject({ businessId: B });
    expect(onlyInTransaction("retailLocation", "expense", "expenseBranch", "auditLog")).toBe(true);
  });
  it("does not touch the new table when no location is given", async () => {
    await recordExpense(manager, input);
    expect(fake.table("expense")).toHaveLength(1);
    expect(fake.calls.some((c) => /^(expenseBranch|retailLocation)\./.test(c.key))).toBe(false);
  });
  it("refuses a location outside the actor's scope, and missing permission", async () => {
    const branch = actor("branch", ["finance.manage"]);
    await expect(recordExpense(branch, { ...input, locationId: "l2" })).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await expect(recordExpense(nobody, { ...input, locationId: "l1" })).rejects.toMatchObject(FORBIDDEN);
    expect(fake.writes()).toEqual([]);
    await recordExpense(branch, { ...input, locationId: "l1" });
    expect(fake.table("expenseBranch")).toHaveLength(1);
  });
  it("rolls the expense and its branch back together", async () => {
    failAudit = true;
    await expect(recordExpense(manager, { ...input, locationId: "l1" })).rejects.toThrow("audit failed");
    expect(fake.table("expense")).toEqual([]);
    expect(fake.table("expenseBranch")).toEqual([]);
  });
});

describe("leave adjustments", () => {
  const input = { leaveType: "Annual", days: "1.5", reason: "Carried over", effectiveOn: "2026-01-15" };
  it("refuses an employee of another business or a missing one", async () => {
    for (const id of ["e-foreign", "missing"]) await expect(recordLeaveAdjustment(manager, id, input)).rejects.toMatchObject(NOT_FOUND);
    expect(fake.writes()).toEqual([]);
  });
  it("records it in the actor's business inside one transaction, whatever the client sends", async () => {
    await recordLeaveAdjustment(manager, "e1", { ...input, businessId: "b2", employeeId: "e-foreign" });
    expect(fake.table("leaveAdjustment")[0]).toMatchObject({ businessId: B, employeeId: "e1", daysHundredths: 150, createdById: "manager" });
    expect(onlyInTransaction("employee", "leaveAdjustment", "auditLog")).toBe(true);
  });
  it.each([["1", 100], ["0.5", 50], ["-2", -200], ["-0.25", -25], ["12.05", 1205]])("stores %s days exactly", async (days, expected) => {
    await recordLeaveAdjustment(manager, "e1", { ...input, days });
    expect(fake.table("leaveAdjustment")[0]!.daysHundredths).toBe(expected);
  });
  it("refuses zero and malformed days", async () => {
    for (const days of ["0", "-0", "0.00", "1.234", "1e2", "", "abc"]) await expect(recordLeaveAdjustment(manager, "e1", { ...input, days })).rejects.toBeInstanceOf(Error);
    expect(fake.writes()).toEqual([]);
  });
  it("refuses the own record, missing permission and a module that is off", async () => {
    await expect(recordLeaveAdjustment(manager, "e-own", input)).rejects.toMatchObject({ code: "SELF_APPROVAL" });
    await expect(recordLeaveAdjustment(nobody, "e1", input)).rejects.toMatchObject(FORBIDDEN);
    modules.hr = false;
    await expect(recordLeaveAdjustment(manager, "e1", input)).rejects.toMatchObject({ code: "MODULE_OFF" });
    expect(fake.writes()).toEqual([]);
  });
  it("rolls back when the audit record cannot be written", async () => {
    failAudit = true;
    await expect(recordLeaveAdjustment(manager, "e1", input)).rejects.toThrow("audit failed");
    expect(fake.table("leaveAdjustment")).toEqual([]);
  });
});
