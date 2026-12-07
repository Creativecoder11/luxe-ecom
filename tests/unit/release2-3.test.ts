import { describe, expect, it } from "vitest";
import { effectDecision, isRecordType, pendingEffect, RECORD_TYPE_LABEL, RECORD_TYPES } from "@/modules/approvals/rules";
import { AUTOMATION_EVENTS, automationRuleSchema, factChoices } from "@/modules/automation/rules";
import { isFlaggedModule } from "@/modules/features/rules";
import type { StaffActor } from "@/modules/identity/actor";
import { movingAverageCost } from "@/modules/purchasing/costing";
import { supplierPerformance, type PerformanceOrder } from "@/modules/purchasing/supplier-performance.rules";
import { assertReport, missingReportPermission } from "@/modules/reports/access";
import { METRICS, REPORT_KEYS, reportDefinition } from "@/modules/reports/report-definitions";
import { filterParams, parseReportFilters } from "@/modules/reports/report-filters";

const actor = (permissions: string[]) => ({ kind: "staff", businessId: "b", userId: "u", name: "n", roleKey: "x", permissions: new Set(permissions) }) as unknown as StaffActor;

describe("supplier performance", () => {
  const day = (d: string) => new Date(`${d}T00:00:00Z`);
  const order = (over: Partial<PerformanceOrder> = {}): PerformanceOrder => ({ status: "RECEIVED", orderedAt: day("2026-11-01"), expectedAt: day("2026-11-10"), items: [{ quantityOrdered: 10, quantityReceived: 10 }], receipts: [{ receivedAt: day("2026-11-09"), valueMinor: 5000 }], ...over });
  const now = day("2026-11-30");

  it("leaves out drafts and cancelled orders", () => {
    expect(supplierPerformance([order({ status: "DRAFT" }), order({ status: "CANCELLED" })], now)).toMatchObject({ orders: 0, receivedValueMinor: 0, averageDays: null });
  });
  it("counts an order as on time by its last receipt, in Bangladesh time", () => {
    const late = order({ receipts: [{ receivedAt: day("2026-11-09"), valueMinor: 1 }, { receivedAt: day("2026-11-11"), valueMinor: 1 }] });
    // 17:59 UTC is still 10 November in Dhaka, 18:00 UTC is already the 11th.
    const onTheDay = order({ receipts: [{ receivedAt: new Date("2026-11-10T17:59:00Z"), valueMinor: 1 }] });
    const justLate = order({ receipts: [{ receivedAt: new Date("2026-11-10T18:00:00Z"), valueMinor: 1 }] });
    expect(supplierPerformance([order(), late, onTheDay, justLate], now)).toMatchObject({ orders: 4, dated: 4, onTime: 2 });
  });
  it("counts open orders past their date as late, and orders without a date in no rate", () => {
    const p = supplierPerformance([order({ status: "ORDERED", receipts: [], items: [{ quantityOrdered: 4, quantityReceived: 0 }] }), order({ status: "PARTIALLY_RECEIVED", expectedAt: null }), order({ expectedAt: null })], now);
    expect(p).toMatchObject({ orders: 3, open: 2, late: 1, dated: 0, onTime: 0, unitsOrdered: 24, unitsReceived: 20 });
  });
  it("averages days from placing to the last receipt", () => {
    expect(supplierPerformance([order(), order({ receipts: [{ receivedAt: day("2026-11-05"), valueMinor: 1 }] })], now).averageDays).toBe(6);
  });
});

describe("average cost over all warehouses", () => {
  it("counts stock that is not in the receiving warehouse", () => {
    // 10 units elsewhere at 100, 10 received here at 200: the stored cost is per product, so 150, not 200.
    const onHandEverywhereAfter = 20;
    expect(movingAverageCost(onHandEverywhereAfter - 10, 100, 10, 200)).toBe(150);
  });
});

describe("import shipment approval", () => {
  it("is a record type that is started by an approval and untouched by a rejection", () => {
    expect(isRecordType("ImportExportShipment")).toBe(true);
    for (const t of RECORD_TYPES) expect(RECORD_TYPE_LABEL[t]).toBeTruthy();
    expect(pendingEffect({ status: "APPROVED", entityType: "ImportExportShipment", appliedAt: null })).toBe("approve");
    expect(pendingEffect({ status: "REJECTED", entityType: "ImportExportShipment", appliedAt: null })).toBeNull();
  });
  it("is refused when the shipment was edited after the request", () => {
    const requested = new Date("2026-11-01T00:00:00Z");
    expect(effectDecision("approve", { state: "ready", updatedAt: requested }, requested)).toEqual({ kind: "run" });
    expect(effectDecision("approve", { state: "ready", updatedAt: new Date(requested.getTime() + 1) }, requested).kind).toBe("refuse");
    expect(effectDecision("approve", { state: "done", updatedAt: requested }, requested)).toEqual({ kind: "already" });
    expect(effectDecision("approve", { state: "closed", updatedAt: requested }, requested).kind).toBe("refuse");
  });
});

describe("module reports", () => {
  it("belong to a real flagged module and define every metric", () => {
    for (const key of REPORT_KEYS) {
      const d = reportDefinition(key);
      if (d.module) expect(isFlaggedModule(d.module), key).toBe(true);
      for (const m of d.metrics) expect(METRICS[m], `${key} ${m}`).toBeDefined();
    }
    expect(REPORT_KEYS.filter((k) => reportDefinition(k).module)).toEqual(["pos", "distribution", "production", "trade"]);
  });
  it("need the module's own permission besides reports.view", () => {
    expect(missingReportPermission(actor(["reports.view"]), "pos")).toBe("pos.manage");
    expect(missingReportPermission(actor(["reports.view", "wholesale.view"]), "distribution")).toBe("distribution.view");
    expect(missingReportPermission(actor(["production.view"]), "production")).toBe("reports.view");
    expect(() => assertReport(actor(["reports.view", "trade.view"]), "trade")).not.toThrow();
    expect(() => assertReport(actor(["reports.view"]), "trade")).toThrow();
  });
  it("offer the retail location only where orders are counted", () => {
    expect(REPORT_KEYS.filter((k) => reportDefinition(k).filters.includes("branch"))).toEqual(["sales", "products", "pos"]);
    expect(parseReportFilters({ branch: " loc1 " }).branchId).toBe("loc1");
    expect(filterParams({ branch: "x".repeat(65) }).branch).toBeUndefined();
  });
});

describe("automation events", () => {
  it("accept payment events, without status conditions", () => {
    expect(AUTOMATION_EVENTS.map((e) => e.key)).toEqual(expect.arrayContaining(["payment.received", "payment.refunded"]));
    expect(factChoices("event.to", "payment.received")).toEqual([]);
    const rule = { name: "Thank them", event: "payment.received", conditions: [{ fact: "order.total", op: "gte", value: "5000" }], actions: [{ type: "order_note", body: "Paid" }] };
    expect(automationRuleSchema.safeParse(rule).success).toBe(true);
    expect(automationRuleSchema.safeParse({ ...rule, conditions: [{ fact: "event.to", op: "eq", value: "PAID" }] }).success).toBe(false);
  });
});
