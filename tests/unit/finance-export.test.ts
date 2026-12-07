import { beforeEach, describe, expect, it, vi } from "vitest";

/** exportFinanceCsv: branch filter, branch column, audit entry and record limits. Real service, in-memory client. */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
const audit = vi.hoisted(() => ({ entries: [] as { action: string; entityId?: string; after?: Record<string, unknown> }[] }));
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/modules/audit/service", () => ({ recordAudit: async (_tx: unknown, _actor: unknown, entry: (typeof audit.entries)[number]) => void audit.entries.push(entry) }));

import { exportFinanceCsv, FINANCE_EXPORTS, type FinanceExport } from "@/modules/finance/register.service";
import type { StaffActor } from "@/modules/identity/actor";
import { parsePeriod } from "@/modules/reports/report-filters";

const B = "b1";
const as = (id: "full" | "branch" | "depot" | "mine" | "team", permissions = ["finance.view", "reports.export"]) => ({ kind: "staff", businessId: B, userId: `u-${id}`, staffId: id, name: id, roleKey: "finance", permissions: new Set(permissions) }) as unknown as StaffActor;
const period = parsePeriod({ period: "custom", from: "2026-01-01", to: "2026-01-31" }, new Date("2026-02-01T00:00:00Z"));
const run = (who: StaffActor, kind: FinanceExport = "expenses", locationId?: string) => exportFinanceCsv(who, kind, { period, locationId });
/** Rows as header → cell, for files without quoted commas. */
const parse = (csv: string) => {
  const [head, ...rows] = csv.replace(/^﻿/, "").trim().split("\r\n").map((l) => l.split(","));
  return rows.map((r) => Object.fromEntries(head!.map((h, i) => [h, r[i]])));
};
const expense = (id: string, locationId: string | null, over: object = {}) => ({ id, number: id, businessId: B, branch: locationId ? { locationId } : null, voidedAt: null, voidReason: null, spentOn: new Date("2026-01-15"), amountMinor: 12_345, method: "CASH", payee: null, reference: null, note: null, recordedById: null, voidedById: null, category: { name: "Rent" }, ...over });

beforeEach(() => {
  audit.entries = [];
  fake.reset({
    staffScope: [
      { staffId: "mine", assignedOnly: true, warehouseIds: [], locationIds: [] },
      { staffId: "depot", assignedOnly: false, warehouseIds: ["w1"], locationIds: [] },
      { staffId: "branch", assignedOnly: false, warehouseIds: [], locationIds: ["l1"] },
    ],
    staffTeamScope: [{ staffId: "team" }],
    staffTeamMember: [],
    expense: [expense("E1", "l1"), expense("E2", "l2"), expense("E3", null), expense("E4", "l1", { businessId: "b2" }), expense("E5", "l1", { spentOn: new Date("2026-03-01") })],
    expenseBranch: [{ expenseId: "E1", location: { name: "Gulshan" } }, { expenseId: "E2", location: { name: "Banani" } }],
    codRemittance: [{ id: "R", businessId: B, number: "REM-1", statementRef: "S", statementDate: new Date("2026-01-10"), status: "RECONCILED", provider: { name: "C" }, expectedMinor: 0, receivedMinor: 0, chargesMinor: 0, differenceMinor: 0 }],
    goodsReceipt: ["w1", "w2"].map((w) => ({ id: w, businessId: B, number: `GR-${w}`, warehouseId: w, receivedAt: new Date("2026-01-10T06:00:00Z"), purchaseOrder: null, warehouse: { name: w }, items: [{ quantity: 2, unitCostMinor: 100 }] })),
    payment: [],
  });
});

describe("expense export", () => {
  it("names the branch of every row, and leaves it empty for the business as a whole", async () => {
    const result = (await run(as("full")))!;
    expect(result.rowCount).toBe(3);
    expect(parse(result.csv).map((r) => [r.number, r.branch, r.amount_bdt])).toEqual([["E1", "Gulshan", "123.45"], ["E2", "Banani", "123.45"], ["E3", "", "123.45"]]);
  });
  it("is filtered by the chosen branch", async () => {
    expect(parse((await run(as("full"), "expenses", "l2"))!.csv).map((r) => r.number)).toEqual(["E2"]);
    expect((await run(as("full"), "expenses", "unknown"))!.rowCount).toBe(0);
  });
  it("of branch-limited staff holds only their branches, whatever they ask for", async () => {
    expect(parse((await run(as("branch")))!.csv).map((r) => r.number)).toEqual(["E1"]);
    expect((await run(as("branch"), "expenses", "l2"))!.rowCount).toBe(0);
  });
  it("records the chosen branch in the audit entry", async () => {
    await run(as("full"), "expenses", "l1");
    await run(as("full"));
    await run(as("full"), "remittances");
    expect(audit.entries.map((e) => [e.action, e.entityId, e.after])).toEqual([
      ["finance.exported", "expenses", { rows: 1, from: "2026-01-01", to: "2026-01-31", locationId: "l1" }],
      ["finance.exported", "expenses", { rows: 3, from: "2026-01-01", to: "2026-01-31", locationId: null }],
      ["finance.exported", "remittances", { rows: 1, from: "2026-01-01", to: "2026-01-31" }],
    ]);
  });
  it("neutralizes formulas in a branch name", async () => {
    fake.table("expenseBranch")[0]!.location = { name: "=1+1" };
    expect((await run(as("full"), "expenses", "l1"))!.csv).toContain("'=1+1");
  });
});

describe("record limits of the other registers", () => {
  it.each(["mine", "team"] as const)("staff limited to records (%s) get COD payments of their orders only", async (id) => {
    for (const kind of FINANCE_EXPORTS.filter((k) => k !== "cod-payments")) await expect(run(as(id), kind)).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    await run(as(id), "cod-payments");
    const query = fake.calls.find((c) => c.key === "payment.findMany")!;
    expect(JSON.stringify(query.args)).toContain(`"assigneeId":{"in":["u-${id}"]}`);
  });
  it("purchases follow the warehouse limit", async () => {
    expect(parse((await run(as("depot"), "purchases"))!.csv).map((r) => r.receipt)).toEqual(["GR-w1"]);
    expect((await run(as("full"), "purchases"))!.rowCount).toBe(2);
  });
  // Purchases and statements carry no branch: D-077 closes them to branch-limited staff (S5.4).
  it("a branch limit closes purchases and statements, and writes no audit entry", async () => {
    for (const kind of ["purchases", "remittances"] as const) await expect(run(as("branch"), kind), kind).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    expect(audit.entries).toEqual([]);
    expect((await run(as("branch"), "cod-payments"))).not.toBeNull();
  });
  it("needs both permissions, for every register", async () => {
    for (const kind of FINANCE_EXPORTS) for (const only of ["finance.view", "reports.export"]) await expect(run(as("full", [only]), kind)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(audit.entries).toEqual([]);
  });
});
