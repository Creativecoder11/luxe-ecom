import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * High finding 3: someone with staff.manage could give out, or take over through a password reset, an account with
 * more permissions or a wider record scope than their own. The real services run on an in-memory client.
 */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/modules/audit/service", () => ({ recordAudit: async () => undefined }));
vi.mock("@/lib/auth/password", () => ({ hashPassword: async () => "new-hash" }));

import type { StaffActor } from "@/modules/identity/actor";
import { saveStaffScope } from "@/modules/identity/scope";
import { changeStaffRole, createStaff, resetStaffPassword, setStaffStatus, updateStaffProfile } from "@/modules/identity/staff.service";

const B = "b1";
const roles = {
  owner: { id: "r-owner", businessId: B, key: "owner", permissions: ["staff.manage", "staff.view", "orders.view", "roles.manage"] },
  manager: { id: "r-manager", businessId: B, key: "manager", permissions: ["staff.manage", "staff.view", "orders.view"] },
  agent: { id: "r-agent", businessId: B, key: "agent", permissions: ["orders.view"] },
  // An unknown permission is dropped, so it does not make the role "wider".
  stale: { id: "r-stale", businessId: B, key: "stale", permissions: ["orders.view", "removed.permission"] },
  wide: { id: "r-wide", businessId: B, key: "wide", permissions: ["orders.view", "payments.refund"] },
  foreign: { id: "r-foreign", businessId: "b2", key: "agent", permissions: ["orders.view"] },
};
const member = (id: string, role: keyof typeof roles, businessId = B) => ({ id, businessId, userId: `u-${id}`, roleId: roles[role].id, role: roles[role], status: "ACTIVE", jobTitle: null, user: { id: `u-${id}`, name: id, phone: null } });
const actor = (id: string, role: keyof typeof roles) => ({ kind: "staff", businessId: B, userId: `u-${id}`, staffId: id, name: id, roleKey: roles[role].key, permissions: new Set(roles[role].permissions) }) as unknown as StaffActor;
const owner = actor("owner", "owner");
const manager = actor("manager", "manager");
/** Same permissions, but limited to warehouse w1 and to assigned records. */
const limited = actor("limited", "manager");

beforeEach(() => {
  fake.reset({
    role: Object.values(roles),
    staffMember: [member("owner", "owner"), member("manager", "manager"), member("limited", "manager"), member("peer", "manager"), member("agent", "agent"), member("wide", "wide"), member("foreign", "agent", "b2"), member("inside", "agent")],
    staffScope: [
      { staffId: "limited", assignedOnly: true, warehouseIds: ["w1", "w2"], locationIds: [] },
      { staffId: "inside", assignedOnly: true, warehouseIds: ["w1"], locationIds: [] },
    ],
    user: ["owner", "manager", "limited", "peer", "agent", "wide", "foreign", "inside"].map((id) => ({ id: `u-${id}`, email: `${id}@example.test`, mustChangePassword: false, status: "ACTIVE" })),
    account: ["owner", "manager", "limited", "peer", "agent", "wide", "foreign", "inside"].map((id) => ({ userId: `u-${id}`, providerId: "credential", password: "old-hash" })),
    session: [{ id: "session", userId: "u-wide" }],
    warehouse: ["w1", "w2", "w3"].map((id) => ({ id, businessId: B })),
    retailLocation: [{ id: "l1", businessId: B }],
  });
});

const row = (id: string) => fake.table("staffMember").find((s) => s.id === id)!;
const password = (id: string) => fake.table("account").find((a) => a.userId === `u-${id}`)!.password;
const profile = { name: "New Name", phone: "", jobTitle: "" };
const person = { name: "New Person", email: "new@example.test", roleId: "" };
const scope = (over: object = {}) => ({ assignedOnly: true, warehouseIds: ["w1"], locationIds: [], ...over });
const FORBIDDEN = { code: "FORBIDDEN" };

describe("roles", () => {
  it("cannot give a role with permissions the actor does not hold, to a new or an existing account", async () => {
    await expect(createStaff(manager, { ...person, roleId: "r-wide" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(changeStaffRole(manager, "agent", "r-wide")).rejects.toMatchObject({ code: "VALIDATION" });
    expect(row("agent").roleId).toBe("r-agent");
    expect(fake.table("user")).toHaveLength(8);
    expect(fake.writes()).toEqual([]);
  });
  it("cannot give the owner role or another business's role", async () => {
    await expect(createStaff(manager, { ...person, roleId: "r-owner" })).rejects.toMatchObject(FORBIDDEN);
    await expect(createStaff(manager, { ...person, roleId: "r-foreign" })).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(changeStaffRole(owner, "agent", "r-foreign")).rejects.toMatchObject({ code: "VALIDATION" });
  });
  it("can give a role within the actor's own permissions; an owner can give any", async () => {
    await changeStaffRole(manager, "agent", "r-stale");
    expect(row("agent").roleId).toBe("r-stale");
    await createStaff(manager, { ...person, roleId: "r-agent" });
    await changeStaffRole(owner, "agent", "r-wide");
    expect(row("agent").roleId).toBe("r-wide");
  });
});

describe("accounts with more permissions than the actor", () => {
  const attempts = (who: StaffActor, id: string) => [
    () => resetStaffPassword(who, id),
    () => updateStaffProfile(who, id, profile),
    () => setStaffStatus(who, id, "SUSPENDED", "reason"),
    () => changeStaffRole(who, id, "r-agent"),
    () => saveStaffScope(who, id, scope()),
  ];
  it("cannot be taken over, edited, suspended, re-roled or limited", async () => {
    for (const attempt of [...attempts(manager, "wide"), ...attempts(manager, "owner")]) await expect(attempt()).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|VALIDATION/) });
    expect(password("wide")).toBe("old-hash");
    expect(password("owner")).toBe("old-hash");
    expect(fake.table("session")).toHaveLength(1);
    expect(fake.writes()).toEqual([]);
  });
  it("of another business do not exist, also for an owner", async () => {
    for (const attempt of attempts(owner, "foreign")) await expect(attempt()).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fake.writes()).toEqual([]);
  });
  it("can be managed by an owner, and equals by a manager", async () => {
    await resetStaffPassword(owner, "wide");
    expect(password("wide")).toBe("new-hash");
    expect(fake.table("session")).toEqual([]);
    await resetStaffPassword(manager, "peer");
    await updateStaffProfile(manager, "peer", profile);
    await setStaffStatus(manager, "peer", "SUSPENDED", "left");
    expect(row("peer").status).toBe("SUSPENDED");
    await saveStaffScope(manager, "agent", scope());
    expect(fake.table("staffScope").find((s) => s.staffId === "agent")).toMatchObject(scope());
  });
  it("nobody changes their own role, status, password or scope", async () => {
    await expect(changeStaffRole(manager, "manager", "r-agent")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(setStaffStatus(manager, "manager", "SUSPENDED")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(resetStaffPassword(manager, "manager")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(saveStaffScope(limited, "limited", scope({ assignedOnly: false }))).rejects.toMatchObject(FORBIDDEN);
  });
});

describe("staff managers with a limited record scope", () => {
  it("cannot manage an account with a wider scope", async () => {
    for (const attempt of [() => resetStaffPassword(limited, "agent"), () => updateStaffProfile(limited, "agent", profile), () => setStaffStatus(limited, "agent", "SUSPENDED"), () => changeStaffRole(limited, "agent", "r-stale"), () => saveStaffScope(limited, "agent", scope())])
      await expect(attempt()).rejects.toMatchObject(FORBIDDEN);
    expect(fake.writes()).toEqual([]);
  });
  it("cannot widen an account beyond their own scope", async () => {
    for (const over of [{ assignedOnly: false }, { warehouseIds: [] }, { warehouseIds: ["w1", "w3"] }]) await expect(saveStaffScope(limited, "inside", scope(over))).rejects.toMatchObject(FORBIDDEN);
    expect(fake.table("staffScope").find((s) => s.staffId === "inside")).toMatchObject({ assignedOnly: true, warehouseIds: ["w1"] });
    await saveStaffScope(limited, "inside", scope({ warehouseIds: ["w1", "w2"], locationIds: ["l1"] }));
    expect(fake.table("staffScope").find((s) => s.staffId === "inside")).toMatchObject({ warehouseIds: ["w1", "w2"], locationIds: ["l1"] });
  });
  it("can manage an account inside their scope, and new accounts start with their scope", async () => {
    await resetStaffPassword(limited, "inside");
    expect(password("inside")).toBe("new-hash");
    const { staffId } = await createStaff(limited, { ...person, roleId: "r-agent" });
    expect(fake.table("staffScope").find((s) => s.staffId === staffId)).toMatchObject({ assignedOnly: true, warehouseIds: ["w1", "w2"], locationIds: [] });
  });
  it("accounts created by staff without limits get none", async () => {
    const { staffId } = await createStaff(manager, { ...person, roleId: "r-agent" });
    expect(fake.table("staffScope").some((s) => s.staffId === staffId)).toBe(false);
  });
});

describe("failed attempts", () => {
  it("need staff.manage before anything is read", async () => {
    const none = actor("agent", "agent");
    for (const attempt of [() => createStaff(none, { ...person, roleId: "r-agent" }), () => changeStaffRole(none, "inside", "r-stale"), () => resetStaffPassword(none, "inside"), () => setStaffStatus(none, "inside", "SUSPENDED"), () => updateStaffProfile(none, "inside", profile), () => saveStaffScope(none, "inside", scope())])
      await expect(attempt()).rejects.toMatchObject(FORBIDDEN);
    expect(fake.calls).toEqual([]);
  });
  it("roll back: a password reset without a password sign-in keeps the sessions", async () => {
    fake.table("account").length = 0;
    await expect(resetStaffPassword(owner, "wide")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fake.table("session")).toHaveLength(1);
  });
  it("an existing email is refused and creates nothing", async () => {
    await expect(createStaff(owner, { ...person, email: "agent@example.test", roleId: "r-agent" })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fake.table("user")).toHaveLength(8);
  });
  it("the last active owner keeps the role", async () => {
    fake.table("staffMember").push(member("owner2", "owner"));
    row("owner").status = "SUSPENDED";
    await expect(changeStaffRole(owner, "owner2", "r-agent")).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(setStaffStatus(owner, "owner2", "SUSPENDED")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(row("owner2")).toMatchObject({ roleId: "r-owner", status: "ACTIVE" });
    row("owner").status = "ACTIVE";
    await changeStaffRole(owner, "owner2", "r-agent");
    expect(row("owner2").roleId).toBe("r-agent");
  });
});
