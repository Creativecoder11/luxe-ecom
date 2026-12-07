import { beforeEach, describe, expect, it, vi } from "vitest";

/** The staff limits form and the Teams page, from the submitted form to the stored rows. */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
const session = vi.hoisted(() => ({ actor: null as unknown }));
const audit = vi.hoisted(() => ({ entries: [] as { action: string; before?: Record<string, unknown>; after?: Record<string, unknown> }[] }));
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));
vi.mock("@/modules/audit/service", () => ({ recordAudit: async (_tx: unknown, _actor: unknown, entry: (typeof audit.entries)[number]) => void audit.entries.push(entry) }));
vi.mock("@/modules/identity/session", () => ({ requireStaff: async () => session.actor }));
vi.mock("@/lib/auth/password", () => ({ hashPassword: async () => "hash" }));
vi.mock("next/cache", () => ({ refresh: () => undefined }));

import { saveStaffScopeAction } from "@/app/admin/(console)/staff/scope-actions";
import { addTeamMemberAction, removeTeamMemberAction, saveTeamAction } from "@/app/admin/(console)/staff/teams/actions";
import type { StaffActor } from "@/modules/identity/actor";
import { saveStaffScope, savedScopeOf } from "@/modules/identity/scope";
import { listTeams } from "@/modules/identity/team.service";

const B = "b1";
const P = ["staff.view", "staff.manage"];
const actor = (id: string, over: object = {}) => ({ kind: "staff", businessId: B, userId: `u-${id}`, staffId: id, name: id, roleKey: "manager", permissions: new Set(P), ...over }) as unknown as StaffActor;
const role = { id: "r", key: "manager", permissions: P };
const staff = (id: string, over: object = {}) => ({ id, businessId: B, userId: `u-${id}`, status: "ACTIVE", role, roleId: "r", user: { name: id }, ...over });
const form = (values: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) for (const one of [v].flat()) data.append(k, one);
  return data;
};
const teamLimited = (id: string) => fake.table("staffTeamScope").some((s) => s.staffId === id);

beforeEach(() => {
  const north = { id: "north", businessId: B, isActive: true, name: "North" };
  const rowOf = (id: string) => ({ staff: { id, businessId: B, user: { name: id } } });
  fake.reset({
    staffMember: [staff("full"), staff("member"), staff("mate"), staff("gone", { status: "SUSPENDED" }), staff("boss", { role: { id: "o", key: "owner", permissions: [] } }), staff("stranger", { businessId: "b2" })],
    staffTeam: [{ ...north, members: [rowOf("member"), rowOf("boss")] }, { id: "south", businessId: B, isActive: true, name: "South", members: [] }, { id: "foreign", businessId: "b2", isActive: true, name: "Foreign", members: [] }],
    staffTeamMember: [{ teamId: "north", staffId: "member", team: north, staff: { userId: "u-member" } }, { teamId: "north", staffId: "boss", team: north, staff: { userId: "u-boss" } }],
    staffTeamScope: [{ staffId: "member" }],
    staffScope: [{ staffId: "member", assignedOnly: false, warehouseIds: [], locationIds: [] }],
    warehouse: [{ id: "w1", businessId: B }],
    retailLocation: [],
  });
  audit.entries = [];
  session.actor = actor("full");
});

describe("saving limits cannot silently remove a team limit", () => {
  it("a service call that does not mention it keeps it", async () => {
    await saveStaffScope(actor("full"), "member", { assignedOnly: false, warehouseIds: ["w1"], locationIds: [] });
    expect(teamLimited("member")).toBe(true);
    expect((await savedScopeOf("member")).teamIds).toEqual(["north"]);
    expect(audit.entries.at(-1)!.after).toMatchObject({ teamOnly: true, warehouseIds: ["w1"] });
  });
  it("nor when the person is also limited to assigned records", async () => {
    await saveStaffScope(actor("full"), "member", { assignedOnly: true, warehouseIds: [], locationIds: [] });
    expect(teamLimited("member")).toBe(true);
  });
  it("the form carries it: changing only warehouses keeps it", async () => {
    expect(await saveStaffScopeAction(null, form({ staffId: "member", records: "TEAM", warehouseIds: ["w1"] }))).toMatchObject({ ok: true });
    expect(teamLimited("member")).toBe(true);
    expect(fake.table("staffScope")[0]!.warehouseIds).toEqual(["w1"]);
  });
  it.each<Record<string, string>>([{}, { records: "" }, { records: "EVERYTHING" }, { assignedOnly: "on" }])("a form without a valid choice (%o) changes nothing", async (over) => {
    expect(await saveStaffScopeAction(null, form({ staffId: "member", ...over }))).toMatchObject({ ok: false, fieldErrors: { records: expect.any(String) } });
    expect(fake.writes()).toEqual([]);
  });
  it("choosing all or assigned records replaces it, and the audit entry says so", async () => {
    await saveStaffScopeAction(null, form({ staffId: "member", records: "ALL" }));
    expect(teamLimited("member")).toBe(false);
    expect(audit.entries.at(-1)).toMatchObject({ before: { teamOnly: true }, after: { teamOnly: false } });
    await saveStaffScopeAction(null, form({ staffId: "member", records: "TEAM" }));
    expect(teamLimited("member")).toBe(true);
    await saveStaffScopeAction(null, form({ staffId: "member", records: "ASSIGNED" }));
    expect(teamLimited("member")).toBe(false);
    expect(fake.table("staffScope")[0]!.assignedOnly).toBe(true);
  });
  it("needs staff.manage", async () => {
    session.actor = actor("full", { permissions: new Set(["staff.view"]) });
    expect((await saveStaffScopeAction(null, form({ staffId: "member", records: "ALL" }))).ok).toBe(false);
    expect(fake.writes()).toEqual([]);
  });
});

describe("the Teams page", () => {
  it("lists teams of the business only, and offers only active people of it", async () => {
    const result = (await listTeams(actor("full")))!;
    expect(result.teams.map((t) => t.id)).toEqual(["north", "south"]);
    expect(result.canManageTeams).toBe(true);
    // Not the actor, an owner, a suspended person, another business's person or somebody already in it.
    expect(result.teams[0]!.candidates.map((c) => c.id)).toEqual(["mate"]);
    expect(result.teams[0]!.members.map((m) => [m.id, m.removable])).toEqual([["member", true], ["boss", false]]);
  });
  it("is read-only without staff.manage, and closed without staff.view", async () => {
    const result = (await listTeams(actor("full", { permissions: new Set(["staff.view"]) })))!;
    expect(result.canManageTeams).toBe(false);
    expect(result.teams.every((t) => !t.canChangeMembers && t.candidates.length === 0)).toBe(true);
    await expect(listTeams(actor("full", { permissions: new Set() }))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
  it("offers a team-limited manager only their own teams", async () => {
    const result = (await listTeams(actor("member")))!;
    expect(result.canManageTeams).toBe(false);
    expect(result.teams.map((t) => t.canChangeMembers)).toEqual([true, false]);
  });
  it("creates, renames and switches off a team", async () => {
    expect((await saveTeamAction(null, form({ name: "East" }))).ok).toBe(true);
    expect(fake.table("staffTeam").at(-1)).toMatchObject({ name: "East", isActive: true, businessId: B });
    expect((await saveTeamAction(null, form({ teamId: "south", name: "South 2" }))).ok).toBe(true);
    expect(fake.table("staffTeam")[1]).toMatchObject({ name: "South 2", isActive: false });
    expect((await saveTeamAction(null, form({ teamId: "foreign", name: "Mine", isActive: "on" }))).ok).toBe(false);
    expect(fake.table("staffTeam")[2]!.name).toBe("Foreign");
  });
  it("adds and removes members of the same business only", async () => {
    expect((await addTeamMemberAction(null, form({ teamId: "south", staffId: "mate" }))).ok).toBe(true);
    expect((await removeTeamMemberAction(null, form({ teamId: "south", staffId: "mate" }))).ok).toBe(true);
    const before = fake.table("staffTeamMember").length;
    for (const values of [{ teamId: "foreign", staffId: "mate" }, { teamId: "south", staffId: "stranger" }, { teamId: "south", staffId: "boss" }, { teamId: "south", staffId: "" }])
      expect((await addTeamMemberAction(null, form(values))).ok, JSON.stringify(values)).toBe(false);
    expect((await removeTeamMemberAction(null, form({ teamId: "north", staffId: "boss" }))).ok).toBe(false);
    expect(fake.table("staffTeamMember")).toHaveLength(before);
    expect(audit.entries.map((e) => e.action)).toEqual(["team.member_added", "team.member_removed"]);
  });
  it.each(["saveTeamAction", "addTeamMemberAction", "removeTeamMemberAction"] as const)("%s needs staff.manage", async (name) => {
    session.actor = actor("full", { permissions: new Set(["staff.view"]) });
    const run = { saveTeamAction, addTeamMemberAction, removeTeamMemberAction }[name];
    expect((await run(null, form({ teamId: "north", staffId: "member", name: "Other" }))).ok).toBe(false);
    expect(fake.writes()).toEqual([]);
  });
});
