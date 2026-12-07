import { describe, expect, it, vi } from "vitest";

/** D-071 (every export needs reports.export) and D-074 (advances by Store admin and Order agent). */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/modules/audit/service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/modules/features/flags", () => ({ isModuleEnabled: async () => true, assertModuleEnabled: async () => undefined, enabledModuleKeys: async () => new Set<string>() }));

import type { StaffActor } from "@/modules/identity/actor";
import { SYSTEM_ROLES } from "@/modules/identity/permissions";
import { exportAttendanceCsv } from "@/modules/hr/hr.service";
import { recordAdvance } from "@/modules/payments/advance.service";
import { exportBillsCsv } from "@/modules/purchasing/bill.service";

const as = (...permissions: string[]) => ({ kind: "staff", businessId: "b1", userId: "u", staffId: "s", name: "s", roleKey: "x", permissions: new Set(permissions) }) as unknown as StaffActor;
const FORBIDDEN = { code: "FORBIDDEN" };
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions as readonly string[];

describe("D-071: exports need reports.export", () => {
  it("attendance and supplier bills refuse their view permission alone", async () => {
    fake.reset({ staffScope: [], staffTeamScope: [], staffTeamMember: [] });
    await expect(exportAttendanceCsv(as("hr.view"), { from: "2026-01-01", to: "2026-01-31" })).rejects.toMatchObject(FORBIDDEN);
    await expect(exportBillsCsv(as("payables.view"), {})).rejects.toMatchObject(FORBIDDEN);
  });
  it("the HR manager role keeps its attendance export", () => {
    expect(role("hr_manager")).toEqual(expect.arrayContaining(["hr.view", "reports.export"]));
  });
});

describe("D-074: advances on COD orders", () => {
  it("belong to Store admins and Order agents, not to Finance by payments.record alone", async () => {
    for (const key of ["owner", "store_admin", "order_agent"]) expect(role(key), key).toContain("payments.advance");
    expect(role("finance_officer")).not.toContain("payments.advance");
    await expect(recordAdvance(as("payments.record"), "o1", { amount: "100", method: "CASH", reference: "", idempotencyKey: "k" })).rejects.toMatchObject(FORBIDDEN);
  });
});
