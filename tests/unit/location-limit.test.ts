import { beforeEach, describe, expect, it, vi } from "vitest";

/** S5.4 (D-077): purchases, COD statements and the ledger are closed to staff limited to retail locations. Real services, in-memory client. */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/modules/audit/service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/modules/features/flags", () => ({ isModuleEnabled: async () => true, assertModuleEnabled: async () => undefined, enabledModuleKeys: async () => new Set<string>() }));

import { assertAccounting } from "@/modules/accounting/access";
import { assertNotLocationLimited, assertWholeBusiness } from "@/modules/finance/scope";
import type { StaffActor } from "@/modules/identity/actor";
import { listPurchaseOrders, listSuppliers } from "@/modules/purchasing/purchasing.service";

const B = "b1";
const PERMS = ["purchasing.view", "accounting.view", "couriers.reconcile", "payables.view"];
const as = (id: string) => ({ kind: "staff", businessId: B, userId: `u-${id}`, staffId: id, name: id, roleKey: "manager", permissions: new Set(PERMS) }) as unknown as StaffActor;
const OUT = { code: "OUT_OF_SCOPE" };

beforeEach(() =>
  fake.reset({
    staffScope: [
      { staffId: "branch", assignedOnly: false, warehouseIds: [], locationIds: ["l1"] },
      { staffId: "depot", assignedOnly: false, warehouseIds: ["w1"], locationIds: [] },
    ],
    staffTeamScope: [],
    staffTeamMember: [],
    supplier: [{ id: "s1", businessId: B, name: "S", isActive: true }],
    purchaseOrder: [],
  }),
);

describe("location-limited staff", () => {
  it("cannot read or change purchases", async () => {
    await expect(listSuppliers(as("branch"))).rejects.toMatchObject(OUT);
    await expect(listPurchaseOrders(as("branch"))).rejects.toMatchObject(OUT);
    expect(fake.writes()).toEqual([]);
  });
  it("cannot use the ledger, supplier bills or other whole-business records", async () => {
    await expect(assertAccounting(as("branch"), "accounting.view")).rejects.toMatchObject(OUT);
    await expect(assertWholeBusiness(as("branch"))).rejects.toMatchObject(OUT);
    await expect(assertNotLocationLimited(as("branch"))).rejects.toMatchObject(OUT);
  });
});

describe("others are unchanged", () => {
  it("unlimited staff use purchases and the ledger", async () => {
    expect(await listSuppliers(as("full"))).toHaveLength(1);
    await expect(assertAccounting(as("full"), "accounting.view")).resolves.toBeUndefined();
  });
  it("warehouse-limited staff keep their purchases", async () => {
    await expect(listSuppliers(as("depot"))).resolves.toHaveLength(1);
    await expect(assertNotLocationLimited(as("depot"))).resolves.toBeUndefined();
  });
});
