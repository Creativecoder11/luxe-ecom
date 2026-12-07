import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The real service functions run against a scripted client: no database is involved. */
const state = vi.hoisted(() => ({ approvalsOn: true, answers: {} as Record<string, unknown>, calls: [] as string[] }));

vi.mock("@/lib/db/client", () => {
  const model = (name: string) =>
    new Proxy({}, { get: (_t, method: string) => async () => {
      const key = `${name}.${method}`;
      state.calls.push(key);
      if (key in state.answers) return state.answers[key];
      return method === "findMany" || method === "groupBy" ? [] : /Many$|^create|^update/.test(method) ? { count: 1 } : null;
    } });
  const client: unknown = new Proxy({}, {
    get: (_t, name: string) => {
      if (name === "then") return undefined;
      if (name === "$transaction") return async (fn: (tx: unknown) => unknown) => fn(client);
      if (name === "$queryRaw" || name === "$executeRaw") return async () => [];
      return model(name);
    },
  });
  return { db: client, HEAVY_TRANSACTION: {} };
});
vi.mock("@/modules/features/flags", () => ({
  isModuleEnabled: async (_b: string, key: string) => key !== "approvals" || state.approvalsOn,
  assertModuleEnabled: async () => undefined,
  enabledModuleKeys: async () => new Set<string>(),
}));
vi.mock("@/modules/identity/scope", async (original) => ({
  ...(await original<object>()),
  isAssignedOnly: async () => false,
  scopedWarehouseIds: async () => null,
  assertWarehouseAllowed: async () => undefined,
}));
vi.mock("@/modules/audit/service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/modules/accounting/period.service", () => ({ assertPeriodOpenTx: async () => undefined }));

import { postEntry } from "@/modules/accounting/journal.service";
import { approvalRequired } from "@/modules/approvals/requirement";
import { approvalBlock, parseRequiredApprovals, PROTECTED_ACTION, RECORD_TYPES, type RecordType } from "@/modules/approvals/rules";
import { moveCommission } from "@/modules/distribution/commission.service";
import { canMoveCommission } from "@/modules/distribution/rules";
import { decideLeave } from "@/modules/hr/hr.service";
import type { StaffActor } from "@/modules/identity/actor";
import { placePurchaseOrder } from "@/modules/purchasing/purchasing.service";
import { nextTradeStatuses } from "@/modules/trade/rules";
import { moveShipment } from "@/modules/trade/trade.service";

const EDITED = new Date("2026-11-01T00:00:00Z");
const REQUESTED = new Date("2026-11-02T00:00:00Z");
const actor = { kind: "staff", businessId: "b", userId: "u", staffId: "s", name: "Staff", roleKey: "owner", permissions: new Set(["purchasing.approve", "hr.approve", "accounting.post", "commissions.approve", "distribution.view", "trade.manage"]) } as unknown as StaffActor;

const account = { code: "1000", isActive: true, businessId: "b" };
const records: Record<RecordType, { answers: Record<string, unknown>; run: () => Promise<unknown>; write: string }> = {
  PurchaseOrder: {
    answers: { "purchaseOrder.findFirst": { id: "r", status: "DRAFT", updatedAt: EDITED, items: [], receipts: [], supplier: {}, warehouse: {} } },
    run: () => placePurchaseOrder(actor, "r"),
    write: "purchaseOrder.updateMany",
  },
  LeaveRequest: {
    answers: { "leaveRequest.findFirst": { id: "r", status: "PENDING", updatedAt: EDITED, employeeId: "e", leaveType: "Casual", startsOn: EDITED, endsOn: EDITED, employee: { code: "E1" } }, "employee.findUniqueOrThrow": { userId: "other" }, "leaveRequest.count": 0, "leaveRequest.findMany": [] },
    run: () => decideLeave(actor, "r", { decision: "APPROVED", note: "" }),
    write: "leaveRequest.updateMany",
  },
  JournalEntry: {
    answers: { "journalEntry.findFirst": { id: "r", number: "JE-1", status: "DRAFT", updatedAt: EDITED, entryDate: EDITED, sourceType: null, sourceId: null, reversalOfId: null, journalLines: [{ accountId: "a", debitMinor: 100n, creditMinor: 0n, account }, { accountId: "c", debitMinor: 0n, creditMinor: 100n, account }] } },
    run: () => postEntry(actor, "r"),
    write: "journalEntry.updateMany",
  },
  CommissionEntry: {
    answers: { "commissionEntry.findFirst": { id: "r", status: "ACCRUED", updatedAt: EDITED, amountMinor: 10, baseMinor: 100, order: { number: "ORD-1", status: "DELIVERED", items: [], returns: [] } } },
    run: () => moveCommission(actor, "r", { to: "APPROVED" }),
    write: "commissionEntry.updateMany",
  },
  ImportExportShipment: {
    answers: { "importExportShipment.findFirst": { id: "r", status: "DRAFT", updatedAt: EDITED, currency: "BDT", fxRate: null, landedAppliedAt: null } },
    run: () => moveShipment(actor, "r", { to: "IN_PROGRESS" }),
    write: "importExportShipment.updateMany",
  },
};

function script(type: RecordType, request: { status: string; createdAt: Date } | null, required: string) {
  process.env.APPROVAL_REQUIRED_FOR = required;
  state.answers = { ...records[type].answers, "approvalRequest.findFirst": request };
}

beforeEach(() => {
  state.approvalsOn = true;
  state.calls = [];
});
afterEach(() => {
  delete process.env.APPROVAL_REQUIRED_FOR;
});

describe.each(RECORD_TYPES)("required approval of %s", (type) => {
  const { run, write } = records[type];
  const wrote = () => state.calls.includes(write);

  it("blocks without a request", async () => {
    script(type, null, type);
    await expect(run()).rejects.toMatchObject({ code: "APPROVAL_REQUIRED" });
    expect(wrote()).toBe(false);
  });
  it("blocks while the request is pending", async () => {
    script(type, { status: "PENDING", createdAt: REQUESTED }, type);
    await expect(run()).rejects.toMatchObject({ code: "APPROVAL_REQUIRED", message: expect.stringContaining("pending") });
    expect(wrote()).toBe(false);
  });
  it("blocks after a rejection", async () => {
    script(type, { status: "REJECTED", createdAt: REQUESTED }, type);
    await expect(run()).rejects.toMatchObject({ code: "APPROVAL_REQUIRED", message: expect.stringContaining("rejected") });
    expect(wrote()).toBe(false);
  });
  it("blocks when the record was edited after the request", async () => {
    script(type, { status: "APPROVED", createdAt: new Date(EDITED.getTime() - 1) }, type);
    await expect(run()).rejects.toMatchObject({ code: "APPROVAL_REQUIRED", message: expect.stringContaining("edited") });
    expect(wrote()).toBe(false);
  });
  it("runs once it is approved", async () => {
    script(type, { status: "APPROVED", createdAt: REQUESTED }, type);
    await run();
    expect(wrote()).toBe(true);
  });
  it("runs normally when nothing, or only another record type, requires approval", async () => {
    for (const required of ["", RECORD_TYPES.filter((t) => t !== type).join(",")]) {
      state.calls = [];
      script(type, { status: "PENDING", createdAt: REQUESTED }, required);
      await run();
      expect(wrote()).toBe(true);
      expect(state.calls).not.toContain("approvalRequest.findFirst");
    }
  });
  it("runs normally while the approvals module is off", async () => {
    state.approvalsOn = false;
    script(type, { status: "PENDING", createdAt: REQUESTED }, type);
    await run();
    expect(wrote()).toBe(true);
  });
});

describe("what is not protected", () => {
  it("lets a leave request be rejected while its approval is pending", async () => {
    script("LeaveRequest", { status: "PENDING", createdAt: REQUESTED }, "LeaveRequest");
    await decideLeave(actor, "r", { decision: "REJECTED", note: "Busy week" });
    expect(state.calls).toContain("leaveRequest.updateMany");
  });
  it("lets a shipment be cancelled while its approval is pending", async () => {
    script("ImportExportShipment", { status: "PENDING", createdAt: REQUESTED }, "ImportExportShipment");
    await moveShipment(actor, "r", { to: "CANCELLED", reason: "Not needed" });
    expect(state.calls).toContain("importExportShipment.updateMany");
  });
  it("leaves no state jump around the protected step", () => {
    expect(canMoveCommission("ACCRUED", "PAID")).toBe(false);
    expect(nextTradeStatuses("DRAFT")).toEqual(["IN_PROGRESS", "CANCELLED"]);
  });
});

describe("the setting", () => {
  it("reads known names and reports unknown ones", () => {
    expect(parseRequiredApprovals(undefined)).toEqual({ types: new Set(), unknown: [] });
    expect(parseRequiredApprovals(" PurchaseOrder, JournalEntry,PurchaseOrder ,purchaseorder,Expense")).toEqual({ types: new Set(["PurchaseOrder", "JournalEntry"]), unknown: ["purchaseorder", "Expense"] });
    for (const t of RECORD_TYPES) expect(PROTECTED_ACTION[t]).toBeTruthy();
  });
  it("needs the approvals module", async () => {
    process.env.APPROVAL_REQUIRED_FOR = "PurchaseOrder";
    expect(await approvalRequired("b", "PurchaseOrder")).toBe(true);
    expect(await approvalRequired("b", "JournalEntry")).toBe(false);
    state.approvalsOn = false;
    expect(await approvalRequired("b", "PurchaseOrder")).toBe(false);
  });
  it("treats a cancelled request as none", () => {
    expect(approvalBlock(true, { status: "CANCELLED", createdAt: REQUESTED })).toContain("needs an approval");
    expect(approvalBlock(false, { status: "REJECTED", createdAt: REQUESTED })).toBeNull();
    expect(approvalBlock(true, { status: "APPROVED", createdAt: REQUESTED }, REQUESTED)).toBeNull();
  });
});
