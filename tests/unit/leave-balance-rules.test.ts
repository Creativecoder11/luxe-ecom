import { describe, expect, it } from "vitest";
import { balanceKindOf, balanceRefusal, formatDays, leaveBalance, leaveYearOf, type LeaveFacts, type LeavePolicy } from "@/modules/hr/leave-balance.rules";

/** P14.2 (D-075). Test values only: they say nothing about the business's real policy. */
const policy = (over: Partial<LeavePolicy> = {}): LeavePolicy => ({
  effectiveFrom: "2026-01-01", annualDays: "12", sickDays: "6", accrual: "MONTHLY", yearStartsIn: "1", newJoiners: "PRORATED",
  carryForward: "NO", negativeBalance: "NO", approval: "REQUIRED", ...over,
});
const facts = (over: Partial<LeaveFacts> = {}): LeaveFacts => ({ joinedOn: "2020-01-01", leftOn: null, requests: [], adjustments: [], ...over });

describe("leave year and kinds", () => {
  it("finds the leave year from its start month", () => {
    expect(leaveYearOf("2026-03-10", 7)).toEqual({ from: "2025-07-01", to: "2026-06-30" });
    expect(leaveYearOf("2026-07-01", 7)).toEqual({ from: "2026-07-01", to: "2027-06-30" });
    expect(leaveYearOf("2026-12-31", 1)).toEqual({ from: "2026-01-01", to: "2026-12-31" });
  });
  it("only annual and sick leave have a balance", () => {
    expect(["Annual leave", "annual", "Sick", "sick leave", "Unpaid", "Casual leave", "Bereavement"].map(balanceKindOf)).toEqual(["ANNUAL", "ANNUAL", "SICK", "SICK", null, null, null]);
  });
  it("formats hundredths of a day", () => {
    expect([1200, 150, 105, 0, -50].map(formatDays)).toEqual(["12", "1.5", "1.05", "0", "−0.5"]);
  });
});

describe("monthly accrual: annual ÷ 12 at each month end", () => {
  it("earns one twelfth per completed month", () => {
    expect(leaveBalance(policy(), "ANNUAL", facts(), "2026-01-30").earned).toBe(0);
    expect(leaveBalance(policy(), "ANNUAL", facts(), "2026-01-31").earned).toBe(100);
    expect(leaveBalance(policy(), "ANNUAL", facts(), "2026-06-15").earned).toBe(500);
    expect(leaveBalance(policy(), "SICK", facts(), "2026-12-31").earned).toBe(600);
  });
  it("prorates a joiner by full months only", () => {
    expect(leaveBalance(policy(), "ANNUAL", facts({ joinedOn: "2026-03-15" }), "2026-04-30").earned).toBe(100);
    expect(leaveBalance(policy(), "ANNUAL", facts({ joinedOn: "2026-03-01" }), "2026-04-30").earned).toBe(200);
  });
  it("stops at the last working day", () => {
    expect(leaveBalance(policy(), "ANNUAL", facts({ leftOn: "2026-05-20" }), "2026-12-31").earned).toBe(400);
  });
  it("earns nothing before the policy starts", () => {
    expect(leaveBalance(policy({ effectiveFrom: "2026-04-10" }), "ANNUAL", facts(), "2026-06-30").earned).toBe(200);
  });
  it("never drifts: thirds of a day are floored on the running total", () => {
    expect(leaveBalance(policy({ annualDays: "10" }), "ANNUAL", facts(), "2026-12-31").earned).toBe(1000);
    expect(leaveBalance(policy({ annualDays: "10" }), "ANNUAL", facts(), "2026-01-31").earned).toBe(83);
  });
});

describe("yearly accrual", () => {
  it("gives the whole year at its start, and prorates or not a joiner as the policy says", () => {
    expect(leaveBalance(policy({ accrual: "YEARLY" }), "ANNUAL", facts(), "2026-01-01").earned).toBe(1200);
    expect(leaveBalance(policy({ accrual: "YEARLY" }), "ANNUAL", facts({ joinedOn: "2026-07-01" }), "2026-08-01").earned).toBe(600);
    expect(leaveBalance(policy({ accrual: "YEARLY", newJoiners: "FULL_ENTITLEMENT" }), "ANNUAL", facts({ joinedOn: "2026-07-01" }), "2026-08-01").earned).toBe(1200);
  });
});

describe("taking, pending, corrections and carry forward", () => {
  const used = facts({
    requests: [
      { leaveType: "Annual leave", startsOn: "2026-02-02", endsOn: "2026-02-04", status: "APPROVED" },
      { leaveType: "annual", startsOn: "2026-03-01", endsOn: "2026-03-01", status: "PENDING" },
      { leaveType: "Unpaid", startsOn: "2026-03-10", endsOn: "2026-03-20", status: "APPROVED" },
      { leaveType: "Annual leave", startsOn: "2025-12-30", endsOn: "2026-01-02", status: "APPROVED" },
    ],
    adjustments: [{ leaveKind: "Annual leave", daysHundredths: 50, effectiveOn: "2026-02-01" }, { leaveKind: "Sick", daysHundredths: -100, effectiveOn: "2026-02-01" }],
  });
  it("counts calendar days inside the year, of its own kind only", () => {
    const b = leaveBalance(policy(), "ANNUAL", used, "2026-06-30");
    expect([b.earned, b.taken, b.pending, b.adjusted, b.available]).toEqual([600, 500, 100, 50, 50]);
  });
  it("carries unused days forward up to the cap, never a debt", () => {
    const p = policy({ carryForward: "YES", maxCarryForward: "3", effectiveFrom: "2025-01-01" });
    expect(leaveBalance(p, "ANNUAL", facts(), "2026-01-15").carriedIn).toBe(300);
    expect(leaveBalance(policy({ effectiveFrom: "2025-01-01" }), "ANNUAL", facts(), "2026-01-15").carriedIn).toBe(0);
    const overdrawn = facts({ requests: [{ leaveType: "Annual", startsOn: "2025-02-01", endsOn: "2025-02-28", status: "APPROVED" }] });
    expect(leaveBalance(p, "ANNUAL", overdrawn, "2026-01-15").carriedIn).toBe(0);
  });
  it("refuses a request beyond the balance unless the policy allows a negative balance", () => {
    const b = leaveBalance(policy(), "ANNUAL", used, "2026-06-30");
    expect(balanceRefusal(policy(), b, 50)).toBeNull();
    expect(balanceRefusal(policy(), b, 100)).toMatch(/0\.5 days available, 1 asked/);
    expect(balanceRefusal(policy({ negativeBalance: "YES" }), b, 1000)).toBeNull();
  });
});
