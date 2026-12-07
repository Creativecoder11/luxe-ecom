import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "@/lib/auth/password";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { normalizeBdMobile } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, isOwner, type StaffActor } from "./actor";
import { assertMayManageStaff, isScopeLimited, missingPermissions } from "./grant-rules";
import { OWNER_ROLE_KEY } from "./permissions";
import { getStaffScope, savedScopeOf, type StaffScope } from "./scope";

type Tx = Prisma.TransactionClient;

/** 16 random bytes → 22 url-safe characters; shown once to the admin who created/reset the account. */
export function generateTemporaryPassword(): string {
  return randomBytes(16).toString("base64url");
}

export const createStaffSchema = z.object({
  name: z.string().trim().min(2, "Enter the staff member's name").max(120),
  email: z.email("Enter a valid email address").trim().toLowerCase().max(254),
  phone: z.string().trim().max(30).optional().default(""),
  jobTitle: z.string().trim().max(80).optional().default(""),
  roleId: z.string().min(1, "Choose a role"),
});

export const STAFF_PAGE_SIZE = 50;

export async function listStaff(actor: StaffActor, filters: { q?: string; status?: string; roleId?: string; page?: number } = {}) {
  assertCan(actor, "staff.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const q = filters.q?.trim();
  const where: Prisma.StaffMemberWhereInput = {
    businessId: actor.businessId,
    ...(filters.status === "ACTIVE" || filters.status === "SUSPENDED" ? { status: filters.status } : {}),
    ...(filters.roleId ? { roleId: filters.roleId } : {}),
    ...(q ? { OR: [{ user: { name: { contains: q, mode: "insensitive" } } }, { user: { email: { contains: q, mode: "insensitive" } } }, { jobTitle: { contains: q, mode: "insensitive" } }] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.staffMember.findMany({
      where,
      orderBy: [{ status: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      skip: (page - 1) * STAFF_PAGE_SIZE,
      take: STAFF_PAGE_SIZE,
      include: {
        role: { select: { id: true, key: true, name: true } },
        user: { select: { id: true, name: true, email: true, phone: true, mustChangePassword: true, createdAt: true } },
      },
    }),
    db.staffMember.count({ where }),
  ]);
  return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / STAFF_PAGE_SIZE)) };
}

const staffProfileSchema = createStaffSchema.pick({ name: true, phone: true, jobTitle: true });

/** Edits name, mobile and job title. The email is the sign-in and is not changed here. */
export async function updateStaffProfile(actor: StaffActor, staffId: string, raw: unknown) {
  assertCan(actor, "staff.manage");
  const input = staffProfileSchema.parse(raw);
  const scopes = await managementScopes(actor, staffId);
  let phone: string | null = null;
  if (input.phone) {
    const parsed = normalizeBdMobile(input.phone);
    if (!parsed.ok) throw new ValidationError("Enter a valid Bangladesh mobile number.", { phone: "Enter a valid Bangladesh mobile number" });
    phone = parsed.e164;
  }
  const after = { name: input.name, phone, jobTitle: input.jobTitle || null };
  await db.$transaction(async (tx) => {
    const staff = await getManageableStaff(tx, actor, scopes, staffId);
    await tx.user.update({ where: { id: staff.userId }, data: { name: after.name, phone: after.phone } });
    await tx.staffMember.update({ where: { id: staff.id }, data: { jobTitle: after.jobTitle } });
    await recordAudit(tx, actor, { action: "staff.updated", entityType: "StaffMember", entityId: staff.id, before: { name: staff.user.name, phone: staff.user.phone, jobTitle: staff.jobTitle }, after });
  });
}

/** Same rule as editing roles: nobody gives out permissions they do not hold. */
async function getAssignableRole(tx: Tx, actor: StaffActor, roleId: string) {
  const role = await tx.role.findFirst({ where: { id: roleId, businessId: actor.businessId } });
  if (!role) throw new ValidationError("Choose a valid role.", { roleId: "Choose a valid role" });
  if (role.key === OWNER_ROLE_KEY && !isOwner(actor)) {
    throw new ForbiddenError("staff.manage");
  }
  if (missingPermissions(actor, role.permissions).length > 0) throw new ValidationError("This role has permissions you do not hold. Ask an owner to assign it.", { roleId: "You cannot assign this role" });
  return role;
}

export async function createStaff(actor: StaffActor, raw: unknown) {
  assertCan(actor, "staff.manage");
  const input = createStaffSchema.parse(raw);
  let phone: string | null = null;
  if (input.phone) {
    const parsed = normalizeBdMobile(input.phone);
    if (!parsed.ok) throw new ValidationError("Enter a valid Bangladesh mobile number.", { phone: "Enter a valid Bangladesh mobile number" });
    phone = parsed.e164;
  }
  const actorScope = await getStaffScope(actor);
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  const userId = randomUUID();

  const staff = await db.$transaction(async (tx) => {
    const role = await getAssignableRole(tx, actor, input.roleId);
    const existing = await tx.user.findUnique({ where: { email: input.email }, select: { id: true } });
    if (existing) throw new ConflictError("An account with this email already exists.");
    await tx.user.create({
      data: { id: userId, name: input.name, email: input.email, phone, kind: "STAFF", mustChangePassword: true, emailVerified: false },
    });
    await tx.account.create({
      data: { id: randomUUID(), accountId: userId, providerId: "credential", userId, password: passwordHash },
    });
    const member = await tx.staffMember.create({
      data: {
        businessId: actor.businessId,
        userId,
        roleId: role.id,
        jobTitle: input.jobTitle || null,
        createdById: actor.userId,
      },
    });
    // Someone limited to part of the records cannot create an account that reaches more.
    // A team-limited creator's new account starts with assigned records only, until someone adds it to a team.
    const scope = isScopeLimited(actorScope) ? { assignedOnly: actorScope.assignedOnly || actorScope.teamIds !== null, warehouseIds: [...actorScope.warehouseIds], locationIds: [...actorScope.locationIds] } : null;
    if (scope) await tx.staffScope.create({ data: { staffId: member.id, ...scope } });
    await recordAudit(tx, actor, {
      action: "staff.created",
      entityType: "StaffMember",
      entityId: member.id,
      after: { name: input.name, email: input.email, role: role.key, jobTitle: input.jobTitle || null, ...(scope ? { scope } : {}) },
    });
    return member;
  });

  return { staffId: staff.id, temporaryPassword };
}

interface ManagementScopes {
  actor: StaffScope;
  target: StaffScope;
}

/** Read before the transaction (the scope table may not exist yet). */
export async function managementScopes(actor: StaffActor, staffId: string): Promise<ManagementScopes> {
  const [own, target] = await Promise.all([getStaffScope(actor), savedScopeOf(staffId)]);
  return { actor: own, target };
}

/** The staff member, if they belong to the actor's business and have no wider access than the actor. */
export async function getManageableStaff(tx: Tx, actor: StaffActor, scopes: ManagementScopes, staffId: string, ownAccount?: string) {
  const staff = await tx.staffMember.findFirst({
    where: { id: staffId, businessId: actor.businessId },
    include: { role: true, user: true },
  });
  if (!staff) throw new NotFoundError("Staff member");
  if (ownAccount && staff.id === actor.staffId) throw new ConflictError(ownAccount);
  assertMayManageStaff(actor, scopes.actor, staff, scopes.target);
  return staff;
}

/** Locks the business first, so two owners cannot remove each other at the same moment. */
async function assertAnotherActiveOwner(tx: Tx, businessId: string, excludingStaffId: string) {
  await tx.$queryRaw`SELECT "id" FROM "businesses" WHERE "id" = ${businessId} FOR UPDATE`;
  const owners = await tx.staffMember.count({
    where: { businessId, status: "ACTIVE", role: { key: OWNER_ROLE_KEY }, id: { not: excludingStaffId } },
  });
  if (owners === 0) throw new ConflictError("The business must keep at least one active owner.");
}

export async function changeStaffRole(actor: StaffActor, staffId: string, roleId: string) {
  assertCan(actor, "staff.manage");
  const scopes = await managementScopes(actor, staffId);
  await db.$transaction(async (tx) => {
    const staff = await getManageableStaff(tx, actor, scopes, staffId, "You cannot change your own role.");
    const role = await getAssignableRole(tx, actor, roleId);
    if (role.id === staff.roleId) return;
    if (staff.role.key === OWNER_ROLE_KEY) await assertAnotherActiveOwner(tx, actor.businessId, staff.id);
    await tx.staffMember.update({ where: { id: staff.id }, data: { roleId: role.id } });
    await recordAudit(tx, actor, {
      action: "staff.role_changed",
      entityType: "StaffMember",
      entityId: staff.id,
      before: { role: staff.role.key },
      after: { role: role.key },
    });
  });
}

export async function setStaffStatus(actor: StaffActor, staffId: string, status: "ACTIVE" | "SUSPENDED", reason?: string) {
  assertCan(actor, "staff.manage");
  const scopes = await managementScopes(actor, staffId);
  await db.$transaction(async (tx) => {
    const staff = await getManageableStaff(tx, actor, scopes, staffId, "You cannot suspend your own account.");
    if (staff.status === status) return;
    if (status === "SUSPENDED" && staff.role.key === OWNER_ROLE_KEY) await assertAnotherActiveOwner(tx, actor.businessId, staff.id);
    await tx.staffMember.update({ where: { id: staff.id }, data: { status } });
    await tx.user.update({ where: { id: staff.userId }, data: { status: status === "ACTIVE" ? "ACTIVE" : "DISABLED" } });
    // Suspension takes effect immediately: every open session is revoked.
    if (status === "SUSPENDED") await tx.session.deleteMany({ where: { userId: staff.userId } });
    await recordAudit(tx, actor, {
      action: status === "SUSPENDED" ? "staff.suspended" : "staff.reactivated",
      entityType: "StaffMember",
      entityId: staff.id,
      before: { status: staff.status },
      after: { status },
      reason: reason || null,
    });
  });
}

/** Issues a new temporary password (no email provider yet), forces a change and revokes sessions. */
export async function resetStaffPassword(actor: StaffActor, staffId: string) {
  assertCan(actor, "staff.manage");
  const scopes = await managementScopes(actor, staffId);
  const temporaryPassword = generateTemporaryPassword();
  const passwordHash = await hashPassword(temporaryPassword);
  await db.$transaction(async (tx) => {
    const staff = await getManageableStaff(tx, actor, scopes, staffId, "Use “Change password” for your own account.");
    const updated = await tx.account.updateMany({
      where: { userId: staff.userId, providerId: "credential" },
      data: { password: passwordHash },
    });
    if (updated.count !== 1) throw new ConflictError("This account has no password sign-in.");
    await tx.user.update({ where: { id: staff.userId }, data: { mustChangePassword: true } });
    await tx.session.deleteMany({ where: { userId: staff.userId } });
    await recordAudit(tx, actor, { action: "staff.password_reset", entityType: "StaffMember", entityId: staff.id });
  });
  return { temporaryPassword };
}
