import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Who may read, change and switch on owner policies. Real service, in-memory client. */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
const modules = vi.hoisted(() => ({ on: true }));
const audit = vi.hoisted(() => ({ actions: [] as string[] }));
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/modules/audit/service", () => ({ recordAudit: async (_tx: unknown, _actor: unknown, entry: { action: string }) => void audit.actions.push(entry.action) }));
vi.mock("@/modules/features/flags", () => ({ isModuleEnabled: async () => modules.on }));

import type { StaffActor } from "@/modules/identity/actor";
import { activatePolicy, disablePolicy, listPolicies, listPolicyAccounts, savePolicy, validatePolicy } from "@/modules/policies/policy.service";
import { POLICIES, POLICY_KEYS, policyStatus } from "@/modules/policies/rules";

const B = "b1";
const ALL = ["settings.view", "settings.manage", "hr.manage", "accounting.manage", "accounting.view", "support.manage"];
const SLA = { effectiveFrom: "2030-01-01", urgent: "2", high: "6", normal: "12", low: "48" };
/** Policies whose calculation exists (D-069, D-075; purchase VAT D-072, ledger posting D-073). Payroll stays pending (D-076). */
const BUILT_POLICIES = ["leave", "ledger.commission", "ledger.landed_cost", "ledger.production_overhead", "ledger.stock_write_off", "ledger.till_difference", "ledger.wholesale_adjustment", "purchase_vat", "support_sla"];
const actor = (id: string, over: object = {}) => ({ kind: "staff", businessId: B, userId: `u-${id}`, staffId: id, name: id, roleKey: "manager", permissions: new Set(ALL), ...over }) as unknown as StaffActor;
const full = actor("full");
const owner = actor("owner", { roleKey: "owner" });
const without = (p: string) => actor("full", { permissions: new Set(ALL.filter((x) => x !== p)) });
// Test values only: they say nothing about any real policy.
const LEAVE = { effectiveFrom: "2030-01-01", annualDays: "1", sickDays: "1", accrual: "YEARLY", yearStartsIn: "1", newJoiners: "PRORATED", dayCount: "CALENDAR_DAYS", carryForward: "NO", negativeBalance: "NO", approval: "REQUIRED" };
const LEDGER = { effectiveFrom: "2030-01-01", debitAccountId: "a1", creditAccountId: "a2" };
const row = (over: object = {}) => ({ id: "p1", businessId: B, key: "leave", config: LEAVE, version: 1, enabled: false, validatedAt: null, validatedById: null, activatedAt: null, activatedById: null, updatedById: "u-x", updatedAt: new Date(), ...over });
const account = (id: string, over: object = {}) => ({ id, businessId: B, isActive: true, code: id, name: id, children: [], ...over });
const policies = () => fake.table("businessPolicy");
const CONFLICT = { code: "CONFLICT" };
const FORBIDDEN = { code: "FORBIDDEN" };

const pending = POLICIES.leave.pending;
const ledgerPending = POLICIES["ledger.commission"].pending;
beforeEach(() => {
  modules.on = true;
  audit.actions = [];
  fake.reset({
    staffScope: [
      { staffId: "mine", assignedOnly: true, warehouseIds: [], locationIds: [] },
      { staffId: "depot", assignedOnly: false, warehouseIds: ["w1"], locationIds: [] },
      { staffId: "branch", assignedOnly: false, warehouseIds: [], locationIds: ["l1"] },
    ],
    staffTeamScope: [{ staffId: "team" }],
    staffTeamMember: [],
    businessPolicy: [row()],
    accountingAccount: [account("a1"), account("a2"), account("closed", { isActive: false }), account("parent", { children: [{ id: "a1" }] }), account("foreign", { businessId: "b2" })],
    user: [],
  });
});
afterEach(() => {
  POLICIES.leave.pending = pending;
  POLICIES["ledger.commission"].pending = ledgerPending;
});

describe("a limit of any kind closes policies, whatever the permissions", () => {
  it.each(["mine", "team", "depot", "branch"])("%s", async (id) => {
    POLICIES.leave.pending = null;
    policies()[0]!.validatedAt = new Date();
    const who = actor(id);
    for (const attempt of [() => listPolicies(who), () => listPolicyAccounts(who), () => savePolicy(who, "leave", 1, LEAVE), () => validatePolicy(who, "leave", 1), () => activatePolicy(who, "leave", 1), () => disablePolicy(who, "leave", 1)])
      await expect(attempt()).rejects.toMatchObject({ code: "OUT_OF_SCOPE" });
    expect(fake.writes()).toEqual([]);
  });
});

describe("permissions", () => {
  it("reading needs settings.view, the accounts also accounting.view", async () => {
    await expect(listPolicies(without("settings.view"))).rejects.toMatchObject(FORBIDDEN);
    await expect(listPolicyAccounts(without("settings.view"))).rejects.toMatchObject(FORBIDDEN);
    expect(await listPolicyAccounts(without("accounting.view"))).toEqual([]);
    expect((await listPolicyAccounts(full)).map((a) => a.id)).toEqual(["a1", "a2", "parent"]);
  });
  it.each([["leave", "hr.manage"], ["payroll", "hr.manage"], ["purchase_vat", "accounting.manage"], ["ledger.commission", "accounting.manage"], ["support_sla", "support.manage"]])("changing %s needs settings.manage and %s", async (key, area) => {
    for (const missing of ["settings.manage", area]) {
      const who = without(missing);
      for (const attempt of [() => savePolicy(who, key, 0, LEDGER), () => validatePolicy(who, key, 1), () => activatePolicy(who, key, 1), () => disablePolicy(who, key, 1)]) await expect(attempt()).rejects.toMatchObject(FORBIDDEN);
      expect((await listPolicies(who))!.find((p) => p.key === key)!.canEdit).toBe(false);
    }
    expect(fake.writes()).toEqual([]);
  });
  it("an unknown policy does not exist", async () => {
    for (const key of ["tax", "constructor", "ledger.other"]) await expect(savePolicy(full, key, 0, LEDGER)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("another business's policy is neither read nor changed", async () => {
    policies()[0]!.businessId = "b2";
    expect((await listPolicies(full))!.every((p) => p.status === "UNCONFIGURED")).toBe(true);
    await expect(validatePolicy(full, "leave", 1)).rejects.toMatchObject({ code: "UNCONFIGURED" });
    await expect(disablePolicy(full, "leave", 1)).rejects.toMatchObject({ code: "UNCONFIGURED" });
    expect(fake.writes()).toEqual([]);
  });
});

describe("nothing is configured or on by default", () => {
  it("no policy has a value, and none can be switched on, even by the owner", async () => {
    policies().length = 0;
    const list = (await listPolicies(owner))!;
    expect(list.map((p) => p.key)).toEqual([...POLICY_KEYS]);
    // Policies whose calculation exists still need saving, validating and the owner; the rest stay pending.
    const built = new Set(POLICY_KEYS.filter((k) => POLICIES[k].pending === null));
    expect([...built].sort()).toEqual(BUILT_POLICIES);
    for (const p of list) expect([p.status, p.config, Boolean(p.pending)], p.key).toEqual(["UNCONFIGURED", {}, !built.has(p.key)]);
    for (const key of POLICY_KEYS) await expect(activatePolicy(owner, key, 1)).rejects.toMatchObject({ code: built.has(key) ? "UNCONFIGURED" : "POLICY_PENDING" });
    for (const key of POLICY_KEYS) expect(POLICIES[key].schema.safeParse({}).success, key).toBe(false);
    expect(fake.writes()).toEqual([]);
  });
  it("status comes from what was saved, checked and switched on", () => {
    const at = new Date();
    expect([null, { enabled: false, validatedAt: null, activatedAt: at }, { enabled: false, validatedAt: at, activatedAt: null }, { enabled: true, validatedAt: at, activatedAt: at }, { enabled: false, validatedAt: at, activatedAt: at }].map(policyStatus)).toEqual(["UNCONFIGURED", "VALIDATION_REQUIRED", "CONFIGURED", "ACTIVE", "DISABLED"]);
  });
});

describe("saving and validating", () => {
  it("saves what was typed and switches an active policy off", async () => {
    Object.assign(policies()[0]!, { enabled: true, validatedAt: new Date(), validatedById: "u-x", activatedAt: new Date() });
    await savePolicy(full, "leave", 1, { ...LEAVE, key: "leave", version: "1", $ACTION_ID: "x", annualDays: "2", maxCarryForward: " " });
    expect(policies()[0]).toMatchObject({ config: { ...LEAVE, annualDays: "2" }, enabled: false, validatedAt: null, validatedById: null, version: 2 });
    expect(audit.actions).toEqual(["policy.saved"]);
  });
  it("refuses an outdated form and an empty one", async () => {
    for (const version of [0, 2, Number.NaN]) await expect(savePolicy(full, "leave", version, LEAVE)).rejects.toMatchObject(CONFLICT);
    await expect(validatePolicy(full, "leave", 2)).rejects.toMatchObject(CONFLICT);
    await expect(savePolicy(full, "payroll", 0, { key: "payroll" })).rejects.toMatchObject({ code: "VALIDATION" });
    expect(policies()).toHaveLength(1);
    expect(policies()[0]).toMatchObject({ version: 1, validatedAt: null });
  });
  it("does not validate an incomplete policy; validating switches nothing on", async () => {
    policies()[0]!.config = { ...LEAVE, sickDays: undefined };
    await expect(validatePolicy(full, "leave", 1)).rejects.toMatchObject({ code: "VALIDATION" });
    policies()[0]!.config = LEAVE;
    await validatePolicy(full, "leave", 1);
    expect(policies()[0]).toMatchObject({ enabled: false, validatedById: "u-full", activatedAt: null });
  });
  it.each([["the same account twice", "a1", "a1"], ["an inactive account", "closed", "a2"], ["an account with sub-accounts", "a1", "parent"], ["another business's account", "foreign", "a2"]])("a ledger policy refuses %s", async (_name, debitAccountId, creditAccountId) => {
    Object.assign(policies()[0]!, { key: "ledger.commission", config: { ...LEDGER, debitAccountId, creditAccountId } });
    await expect(validatePolicy(full, "ledger.commission", 1)).rejects.toMatchObject({ code: "VALIDATION" });
    expect(policies()[0]!.validatedAt).toBeNull();
  });
});

describe("switching on (as it will work once a calculation exists)", () => {
  beforeEach(() => {
    POLICIES.leave.pending = null;
    Object.assign(policies()[0]!, { validatedAt: new Date(), validatedById: "u-x" });
  });
  it("is the owner's alone", async () => {
    await expect(activatePolicy(full, "leave", 1)).rejects.toMatchObject(FORBIDDEN);
    await activatePolicy(owner, "leave", 1);
    expect(policies()[0]).toMatchObject({ enabled: true, activatedById: "u-owner" });
    expect(audit.actions).toEqual(["policy.activated"]);
    await expect(activatePolicy(owner, "leave", 1)).rejects.toMatchObject(CONFLICT);
    await disablePolicy(full, "leave", 1);
    expect(policies()[0]!.enabled).toBe(false);
  });
  it("needs the module on, a validated policy and the version that was seen", async () => {
    modules.on = false;
    await expect(activatePolicy(owner, "leave", 1)).rejects.toMatchObject({ code: "MODULE_OFF" });
    modules.on = true;
    await expect(activatePolicy(owner, "leave", 2)).rejects.toMatchObject(CONFLICT);
    policies()[0]!.validatedAt = null;
    await expect(activatePolicy(owner, "leave", 1)).rejects.toMatchObject({ code: "NOT_VALIDATED" });
    expect(policies()[0]!.enabled).toBe(false);
  });
  it("the SLA targets: whole ordered hours, and the owner switches them on after validation", async () => {
    Object.assign(policies()[0]!, { key: "support_sla", config: SLA, validatedAt: null });
    for (const bad of [{ ...SLA, high: "1" }, { ...SLA, low: "721" }, { ...SLA, urgent: "1.5" }, { ...SLA, normal: "0" }]) expect(POLICIES.support_sla.schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    await expect(activatePolicy(owner, "support_sla", 1)).rejects.toMatchObject({ code: "NOT_VALIDATED" });
    await validatePolicy(full, "support_sla", 1);
    await expect(activatePolicy(full, "support_sla", 1)).rejects.toMatchObject(FORBIDDEN);
    await activatePolicy(owner, "support_sla", 1);
    expect(policies()[0]).toMatchObject({ enabled: true, activatedById: "u-owner" });
    expect(audit.actions).toEqual(["policy.validated", "policy.activated"]);
  });
  it("checks the accounts again", async () => {
    POLICIES["ledger.commission"].pending = null;
    Object.assign(policies()[0]!, { key: "ledger.commission", config: LEDGER });
    fake.table("accountingAccount")[0]!.isActive = false;
    await expect(activatePolicy(owner, "ledger.commission", 1)).rejects.toMatchObject({ code: "VALIDATION" });
    expect(policies()[0]!.enabled).toBe(false);
  });
});
