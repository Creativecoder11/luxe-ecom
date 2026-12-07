import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, can, isOwner, type StaffActor } from "./actor";
import { OWNER_ROLE_KEY } from "./permissions";
import { getStaffScope, scopedAssignees } from "./scope";
import { getManageableStaff, managementScopes } from "./staff.service";

/**
 * Staff teams. A team and its members always belong to the actor's business: neither is ever taken from the
 * client, and both are checked in the transaction that writes. Membership decides what team-limited staff see
 * (identity/scope.ts), so staff who are limited themselves cannot use it to reach more: they may not create, rename
 * or switch teams, and may only add people whose records they already see to a team they are limited to.
 */
const teamSchema = z.object({ name: z.string().trim().min(2, "Enter a team name").max(60), isActive: z.boolean().optional().default(true) });

/** Teams with their members, and the people who can be added; null until the migration is applied. */
export async function listTeams(actor: StaffActor) {
  assertCan(actor, "staff.view");
  const { businessId } = actor;
  const teams = await orIfTableMissing(
    (client) =>
      client.staffTeam.findMany({
        where: { businessId },
        orderBy: [{ isActive: "desc" }, { name: "asc" }],
        select: { id: true, name: true, isActive: true, members: { where: { staff: { businessId } }, select: { staff: { select: { id: true, user: { select: { name: true } } } } } } },
      }),
    null,
  );
  if (teams === null) return null;
  const manage = can(actor, "staff.manage");
  const [scope, limited, staff] = await Promise.all([
    getStaffScope(actor),
    scopedAssignees(actor),
    manage ? db.staffMember.findMany({ where: { businessId, status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, role: { select: { key: true } }, user: { select: { name: true } } } }) : [],
  ]);
  // What the changes below would refuse anyway is not offered.
  const mayChange = (s: { id: string; role: { key: string } }) => isOwner(actor) || (s.id !== actor.staffId && s.role.key !== OWNER_ROLE_KEY);
  return {
    /** Creating, renaming and switching teams. */
    canManageTeams: manage && limited === null,
    teams: teams.map((t) => ({
      id: t.id,
      name: t.name,
      isActive: t.isActive,
      canChangeMembers: manage && (limited === null || (scope.teamIds ?? []).includes(t.id)),
      members: t.members.map((m) => ({ id: m.staff.id, name: m.staff.user.name, removable: staff.some((s) => s.id === m.staff.id && mayChange(s)) })),
      candidates: staff.filter((s) => mayChange(s) && !t.members.some((m) => m.staff.id === s.id)).map((s) => ({ id: s.id, name: s.user.name })),
    })),
  };
}

const duplicate = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

export async function saveTeam(actor: StaffActor, id: string | null, raw: unknown) {
  assertCan(actor, "staff.manage");
  const input = teamSchema.parse(raw);
  if (await scopedAssignees(actor)) throw new ForbiddenError("staff.manage");
  try {
    return await db.$transaction(async (tx) => {
      const before = id ? await tx.staffTeam.findFirst({ where: { id, businessId: actor.businessId }, select: { id: true, name: true, isActive: true } }) : null;
      if (id && !before) throw new NotFoundError("Team");
      const saved = before ? await tx.staffTeam.update({ where: { id: before.id }, data: input }) : await tx.staffTeam.create({ data: { ...input, businessId: actor.businessId } });
      await recordAudit(tx, actor, { action: before ? "team.updated" : "team.created", entityType: "StaffTeam", entityId: saved.id, before: before ?? undefined, after: input });
      return { id: saved.id };
    });
  } catch (error) {
    if (duplicate(error)) throw new ValidationError("A team with this name already exists.", { name: "Already in use" });
    throw error;
  }
}

async function changeMember(actor: StaffActor, teamId: string, staffId: string, add: boolean) {
  assertCan(actor, "staff.manage");
  if (staffId === actor.staffId && !isOwner(actor)) throw new ForbiddenError("staff.manage");
  const [scopes, assignees] = await Promise.all([managementScopes(actor, staffId), scopedAssignees(actor)]);
  if (assignees && !scopes.actor.teamIds?.includes(teamId)) throw new NotFoundError("Team");
  try {
    await db.$transaction(async (tx) => {
      const team = await tx.staffTeam.findFirst({ where: { id: teamId, businessId: actor.businessId }, select: { id: true, name: true, isActive: true } });
      if (!team) throw new NotFoundError("Team");
      const staff = await getManageableStaff(tx, actor, scopes, staffId);
      if (assignees && !assignees.includes(staff.userId)) throw new ForbiddenError("staff.manage");
      if (add) {
        if (!team.isActive) throw new ValidationError("This team is not active.", { teamId: "Choose an active team" });
        await tx.staffTeamMember.create({ data: { teamId: team.id, staffId: staff.id } });
      } else {
        const removed = await tx.staffTeamMember.deleteMany({ where: { teamId: team.id, staffId: staff.id } });
        if (removed.count !== 1) throw new NotFoundError("Team member");
      }
      await recordAudit(tx, actor, { action: add ? "team.member_added" : "team.member_removed", entityType: "StaffTeam", entityId: team.id, after: { team: team.name, staffId: staff.id } });
    });
  } catch (error) {
    if (duplicate(error)) throw new ConflictError("This person is already in the team.");
    throw error;
  }
}

export const addTeamMember = (actor: StaffActor, teamId: string, staffId: string) => changeMember(actor, teamId, staffId, true);
export const removeTeamMember = (actor: StaffActor, teamId: string, staffId: string) => changeMember(actor, teamId, staffId, false);
