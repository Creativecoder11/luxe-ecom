import { beforeEach, describe, expect, it, vi } from "vitest";

/** P14.2 (D-075): the HR service checks balances once the leave policy is on. Real service, in-memory client. */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/modules/audit/service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/modules/features/flags", () => ({ isModuleEnabled: async (_b: string, key: string) => key !== "approvals", assertModuleEnabled: async () => undefined, enabledModuleKeys: async () => new Set<string>() }));

import { addDays, businessToday } from "@/lib/calendar-day";
import { createLeaveForEmployee, decideLeave, getLeaveBalances } from "@/modules/hr/hr.service";
import type { StaffActor } from "@/modules/identity/actor";

const B = "b1";
const hr = { kind: "staff", businessId: B, userId: "u-hr", staffId: "hr", name: "HR", roleKey: "hr_manager", permissions: new Set(["hr.view", "hr.manage", "hr.approve"]) } as unknown as StaffActor;
const today = businessToday();
// The leave year starts this month, so the next days are always in one leave year. Test values only.
const POLICY = { effectiveFrom: "2020-01-01", annualDays: "2", sickDays: "1", accrual: "YEARLY", yearStartsIn: String(Number(today.slice(5, 7))), newJoiners: "PRORATED", dayCount: "CALENDAR_DAYS", carryForward: "NO", negativeBalance: "NO", approval: "REQUIRED" };
const ask = (leaveType: string, days: number) => ({ leaveType, startsOn: addDays(today, 1), endsOn: addDays(today, days), reason: "" });
const seed = (policy: object | null) =>
  fake.reset({
    businessPolicy: policy ? [{ id: "p", businessId: B, key: "leave", config: policy, enabled: true }] : [],
    employee: [{ id: "e1", businessId: B, code: "E1", userId: "u-e1", status: "ACTIVE", joinedOn: new Date("2019-01-01T00:00:00Z"), leftOn: null }],
    leaveRequest: [],
    leaveAdjustment: [],
    attendance: [],
  });

beforeEach(() => seed(POLICY));

describe("with the leave policy on", () => {
  it("refuses annual leave beyond the balance and keeps nothing", async () => {
    await expect(createLeaveForEmployee(hr, "e1", ask("Annual leave", 3))).rejects.toMatchObject({ code: "VALIDATION" });
    expect(fake.table("leaveRequest")).toHaveLength(0);
  });
  it("accepts what fits, then counts it as pending", async () => {
    await createLeaveForEmployee(hr, "e1", ask("Annual leave", 2));
    expect(fake.table("leaveRequest")[0]).toMatchObject({ status: "PENDING" });
    const [annual] = (await getLeaveBalances(hr, "e1"))!;
    expect(annual).toMatchObject({ kind: "ANNUAL", earned: 200, pending: 200, available: 0 });
  });
  it("leaves other kinds of leave without a balance", async () => {
    await createLeaveForEmployee(hr, "e1", ask("Unpaid", 20));
    expect(fake.table("leaveRequest")).toHaveLength(1);
  });
  it("refuses an approval that would overdraw after an HR correction", async () => {
    await createLeaveForEmployee(hr, "e1", ask("Sick leave", 1));
    fake.table("leaveAdjustment").push({ id: "a", businessId: B, employeeId: "e1", leaveKind: "Sick", daysHundredths: -100, effectiveOn: new Date(`${today}T00:00:00Z`) });
    const id = fake.table("leaveRequest")[0]!.id as string;
    await expect(decideLeave(hr, id, { decision: "APPROVED", note: "" })).rejects.toMatchObject({ code: "VALIDATION" });
    expect(fake.table("leaveRequest")[0]).toMatchObject({ status: "PENDING" });
  });
  it("records the leave as approved when the policy needs no approval", async () => {
    seed({ ...POLICY, approval: "NOT_REQUIRED" });
    await createLeaveForEmployee(hr, "e1", ask("Annual leave", 1));
    expect(fake.table("leaveRequest")[0]).toMatchObject({ status: "APPROVED" });
    expect(fake.table("attendance")).toHaveLength(1);
  });
});

describe("with no leave policy", () => {
  it("keeps no balance and checks none", async () => {
    seed(null);
    await createLeaveForEmployee(hr, "e1", ask("Annual leave", 30));
    expect(fake.table("leaveRequest")[0]).toMatchObject({ status: "PENDING" });
    expect(await getLeaveBalances(hr, "e1")).toBeNull();
  });
});
