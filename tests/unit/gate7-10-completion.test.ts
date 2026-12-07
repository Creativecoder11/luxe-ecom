import { describe, expect, it } from "vitest";
import { correlationFromHeader, REQUEST_ID_HEADER } from "@/lib/correlation-id";
import { currentCorrelationId, withCorrelation } from "@/lib/correlation";
import { proxy } from "@/proxy";
import { NextRequest } from "next/server";
import { branchTable } from "@/modules/accounting/branch.rules";
import { BUSINESS_WIDE_MODULES, isFlaggedModule } from "@/modules/features/rules";
import type { StaffActor } from "@/modules/identity/actor";
import { assertReport, visibleReports } from "@/modules/reports/access";
import { groupAttribution } from "@/modules/reports/attribution.rules";
import { METRICS, REPORT_FILTERS, REPORT_KEYS, reportDefinition } from "@/modules/reports/report-definitions";
import { readRetention, retentionCutoff, retentionEnabled } from "@/modules/retention/retention.rules";
import { recordAudit } from "@/modules/audit/service";
import { minuteLimiter, vitalRoute, vitalSchema } from "@/modules/vitals/rules";

const UUID = "3f2c1b6a-0d7e-4c1a-9b1e-0a1b2c3d4e5f";

describe("correlation ids", () => {
  it("accepts a UUID and nothing else", () => {
    expect(correlationFromHeader(UUID.toUpperCase())).toBe(UUID);
    for (const bad of [null, undefined, "", "abc", `${UUID}\n`, `${UUID} x`, "'; drop table--"]) expect(correlationFromHeader(bad)).toBeNull();
  });

  it("is the same for everything inside one job, different between jobs, and absent outside", async () => {
    const [a, b] = await Promise.all([
      withCorrelation(async () => [await currentCorrelationId(), await Promise.resolve().then(currentCorrelationId)]),
      withCorrelation(async () => [await currentCorrelationId()]),
    ]);
    expect(a[0]).toBe(a[1]);
    expect(a[0]).not.toBe(b[0]);
    expect(await currentCorrelationId()).toBeNull();
  });

  it("is written to the audit record", async () => {
    let data: Record<string, unknown> = {};
    const tx = { auditLog: { create: async (args: { data: Record<string, unknown> }) => ((data = args.data), {}) } };
    await withCorrelation(() => recordAudit(tx as never, { kind: "system", businessId: "b", label: "t" }, { action: "x", entityType: "Y" }), UUID);
    expect(data.correlationId).toBe(UUID);
    await recordAudit(tx as never, { kind: "system", businessId: "b", label: "t" }, { action: "x", entityType: "Y" });
    expect(data.correlationId).toBeNull();
  });

  it("replaces a value sent by the client", () => {
    const request = new NextRequest("http://localhost/admin/orders", { headers: { [REQUEST_ID_HEADER]: UUID, cookie: "ucp.session_token=x" } });
    const set = proxy(request).headers.get(`x-middleware-request-${REQUEST_ID_HEADER}`);
    expect(correlationFromHeader(set)).not.toBeNull();
    expect(set).not.toBe(UUID);
  });
});

describe("data retention", () => {
  it("keeps everything unless a valid period is set", () => {
    expect(retentionEnabled(readRetention({}))).toBe(false);
    expect(retentionEnabled(readRetention({ RETENTION_WEBHOOK_DAYS: "89", RETENTION_JOB_RUN_DAYS: "29", RETENTION_MESSAGE_TEXT_DAYS: "-1", RETENTION_GUEST_CART_DAYS: "1e3" }))).toBe(false);
    expect(readRetention({ RETENTION_WEBHOOK_DAYS: "90", RETENTION_MESSAGE_TEXT_DAYS: "365" })).toEqual({ messageTextDays: 365, webhookDays: 90, jobRunDays: null, guestCartDays: null });
  });
  it("computes the cut-off", () => {
    expect(retentionCutoff(new Date("2026-11-30T00:00:00Z"), 30).toISOString()).toBe("2026-10-31T00:00:00.000Z");
  });
});

describe("web vitals", () => {
  it("accepts the five metrics only, without extra data", () => {
    const ok = { name: "LCP", value: 1200.5, rating: "good", path: "/shop" };
    expect(vitalSchema.safeParse(ok).success).toBe(true);
    for (const bad of [{ ...ok, name: "X" }, { ...ok, value: -1 }, { ...ok, value: Infinity }, { ...ok, path: "shop" }, { ...ok, email: "a@b.c" }, { ...ok, path: `/${"x".repeat(400)}` }]) expect(vitalSchema.safeParse(bad).success).toBe(false);
  });
  it("logs the shape of a page, never its token, slug or query", () => {
    expect(vitalRoute("/")).toBe("/");
    expect(vitalRoute("/products/silk-scarf?utm=1")).toBe("/products/*");
    expect(vitalRoute("/checkout/success/secret-token")).toBe("/checkout/*");
    expect(vitalRoute("/anything/01712345678")).toBe("/other");
  });
  it("limits log lines per minute", () => {
    const allow = minuteLimiter(2);
    expect([allow(0), allow(1), allow(2), allow(60_000)]).toEqual([true, true, false, true]);
  });
});

describe("reports", () => {
  it("define every metric and filter they list", () => {
    expect(REPORT_KEYS).toContain("attribution");
    for (const key of REPORT_KEYS) {
      const d = reportDefinition(key);
      for (const m of d.metrics) expect(METRICS[m], `${key} ${m}`).toBeDefined();
      for (const f of d.filters) expect(REPORT_FILTERS).toContain(f);
    }
  });
  const actor = (permissions: string[]) => ({ kind: "staff", businessId: "b", userId: "u", name: "n", roleKey: "x", permissions: new Set(permissions) }) as unknown as StaffActor;
  it("need reports.view and the module's own permission", () => {
    expect(visibleReports(actor([]))).toEqual([]);
    expect(visibleReports(actor(["reports.view"]))).toEqual(expect.arrayContaining(["sales", "channels", "attribution"]));
    expect(visibleReports(actor(["reports.view"]))).not.toContain("finance");
    expect(() => assertReport(actor([]), "attribution")).toThrow();
    expect(() => assertReport(actor(["reports.view"]), "finance")).toThrow();
  });
  it("group attribution with unknown last and lose nothing", () => {
    const rows = [
      { source: "facebook", medium: "cpc", campaign: "eid", referrer: null, orders: 2, total: 300 },
      { source: "facebook", medium: "cpc", campaign: null, referrer: null, orders: 1, total: 100 },
      { source: null, medium: null, campaign: null, referrer: "google.com", orders: 1, total: 900 },
      { source: null, medium: null, campaign: null, referrer: null, orders: 5, total: 5000 },
    ];
    const by = groupAttribution(rows, (r) => r.source ?? r.referrer);
    expect(by.map((r) => r.label)).toEqual(["google.com", "facebook", "Direct or unknown"]);
    expect(by.reduce((n, r) => n + r.total, 0)).toBe(6300);
    expect(by[1]).toMatchObject({ orders: 3, total: 400 });
  });
});

describe("business-wide modules", () => {
  it("are real flagged modules", () => {
    for (const key of BUSINESS_WIDE_MODULES) expect(isFlaggedModule(key), key).toBe(true);
  });
});

describe("branch results", () => {
  it("keeps branches, other orders and unlinked entries apart and adds up", () => {
    const t = branchTable([
      { branch: "Uttara", linked: true, income: 500n, expense: 200n },
      { branch: "Banani", linked: true, income: 900n, expense: 400n },
      { branch: null, linked: false, income: 0n, expense: 1000n },
      { branch: null, linked: true, income: 700n, expense: 300n },
    ]);
    expect(t.rows.map((r) => r.cells[0])).toEqual(["Banani", "Uttara", "Online, phone and wholesale orders", "Other entries (not linked to a branch)", "Total"]);
    expect(t.rows.at(-1)!.cells.slice(1)).toEqual([2100n, 1900n, 200n]);
    expect(branchTable([]).rows).toEqual([]);
  });
});
