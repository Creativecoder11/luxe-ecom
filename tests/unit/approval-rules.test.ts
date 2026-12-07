import { describe, expect, it } from "vitest";
import { decisionAuthority, effectDecision, isRecordType, nextPosition, pendingEffect } from "@/modules/approvals/rules";

const at = (iso: string) => new Date(iso);

describe("pendingEffect", () => {
  it("approves every record type once", () => {
    expect(pendingEffect({ status: "APPROVED", entityType: "PurchaseOrder", appliedAt: null })).toBe("approve");
    expect(pendingEffect({ status: "APPROVED", entityType: "PurchaseOrder", appliedAt: at("2026-11-30T00:00:00Z") })).toBeNull();
  });
  it("rejects only leave requests on the record", () => {
    expect(pendingEffect({ status: "REJECTED", entityType: "LeaveRequest", appliedAt: null })).toBe("reject");
    expect(pendingEffect({ status: "REJECTED", entityType: "JournalEntry", appliedAt: null })).toBeNull();
  });
  it("does nothing for typed references, pending and cancelled requests", () => {
    expect(pendingEffect({ status: "APPROVED", entityType: "Expense", appliedAt: null })).toBeNull();
    expect(pendingEffect({ status: "APPROVED", entityType: null, appliedAt: null })).toBeNull();
    expect(pendingEffect({ status: "PENDING", entityType: "PurchaseOrder", appliedAt: null })).toBeNull();
    expect(pendingEffect({ status: "CANCELLED", entityType: "LeaveRequest", appliedAt: null })).toBeNull();
    expect(isRecordType("Purchase order")).toBe(false);
  });
});

describe("effectDecision", () => {
  const requested = at("2026-11-30T10:00:00Z");
  const before = at("2026-11-30T09:00:00Z");
  it("runs on an unchanged record", () => {
    expect(effectDecision("approve", { state: "ready", updatedAt: before }, requested)).toEqual({ kind: "run" });
  });
  it("only notes what already happened", () => {
    expect(effectDecision("approve", { state: "done", updatedAt: at("2026-11-30T11:00:00Z") }, requested)).toEqual({ kind: "already" });
    expect(effectDecision("reject", { state: "rejected", updatedAt: before }, requested)).toEqual({ kind: "already" });
  });
  it("refuses a missing, closed, differently decided or edited record", () => {
    expect(effectDecision("approve", null, requested).kind).toBe("refuse");
    expect(effectDecision("approve", { state: "closed", updatedAt: before }, requested).kind).toBe("refuse");
    expect(effectDecision("reject", { state: "done", updatedAt: before }, requested).kind).toBe("refuse");
    expect(effectDecision("approve", { state: "ready", updatedAt: at("2026-11-30T10:00:01Z") }, requested).kind).toBe("refuse");
  });
});

describe("decisionAuthority", () => {
  const step = { position: 1, roleId: "finance", userId: null };
  const actor = { userId: "a", roleId: "finance" };
  it("lets a holder of the role decide, never the requester", () => {
    expect(decisionAuthority({ requestedById: "r", step, actor, delegators: [] })).toEqual({ onBehalfOfId: null });
    expect(decisionAuthority({ requestedById: "a", step, actor, delegators: [] })).toBeNull();
  });
  it("accepts a delegator's authority, but not the requester's own", () => {
    const delegate = { userId: "d", roleId: "other" };
    expect(decisionAuthority({ requestedById: "r", step, actor: delegate, delegators: [actor] })).toEqual({ onBehalfOfId: "a" });
    expect(decisionAuthority({ requestedById: "a", step, actor: delegate, delegators: [actor] })).toBeNull();
  });
});

describe("nextPosition", () => {
  it("returns the next step or null after the last", () => {
    expect(nextPosition([{ position: 1 }, { position: 3 }, { position: 2 }], 1)).toBe(2);
    expect(nextPosition([{ position: 1 }], 1)).toBeNull();
  });
});
