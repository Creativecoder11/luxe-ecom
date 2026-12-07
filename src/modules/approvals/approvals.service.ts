import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { businessToday, dateToDay, dayCount, dayToDate } from "@/lib/calendar-day";
import { requiredDay } from "@/lib/day-schema";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { can, type StaffActor } from "@/modules/identity/actor";
import { OWNER_ROLE_KEY, type Permission } from "@/modules/identity/permissions";
import { isLimited } from "@/modules/identity/scope";
import { decisionAuthority, delegationState, MAX_DELEGATION_DAYS, MAX_STEPS, nextPosition, pendingEffect, REFERENCE_TYPES, type Approver } from "./rules";

type Client = Prisma.TransactionClient;

export const APPROVALS_PAGE_SIZE = 50;

async function allow(actor: StaffActor, ...anyOf: [Permission, ...Permission[]]) {
  if (!anyOf.some((p) => can(actor, p))) throw new ForbiddenError(anyOf[0]);
  await assertModuleEnabled(actor.businessId, "approvals");
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function mayDecide(role: { key: string; permissions: string[] }): boolean {
  return role.key === OWNER_ROLE_KEY || role.permissions.includes("approvals.decide");
}

const activeStaff = (businessId: string): Prisma.StaffMemberWhereInput => ({ businessId, status: "ACTIVE", user: { status: "ACTIVE", kind: "STAFF" } });

async function userNames(ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))];
  if (unique.length === 0) return new Map();
  const users = await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
  return new Map(users.map((u) => [u.id, u.name]));
}

// ---------- Chains ----------

const chainSchema = z.object({
  name: z.string().trim().min(2, "Enter a name").max(120),
  steps: z
    .array(z.object({ kind: z.enum(["ROLE", "USER"]), id: z.string().min(1, "Choose an approver") }))
    .min(1, "Add at least one step")
    .max(MAX_STEPS, `Up to ${MAX_STEPS} steps`),
});

/** Roles and staff that can decide a step. */
export async function listApprovers(actor: StaffActor) {
  await allow(actor, "approvals.manage");
  const [roles, staff] = await Promise.all([
    db.role.findMany({ where: { businessId: actor.businessId }, orderBy: { name: "asc" }, select: { id: true, key: true, name: true, permissions: true } }),
    db.staffMember.findMany({ where: activeStaff(actor.businessId), orderBy: { user: { name: "asc" } }, select: { userId: true, user: { select: { name: true } }, role: { select: { key: true, name: true, permissions: true } } } }),
  ]);
  return {
    roles: roles.filter(mayDecide).map((r) => ({ id: r.id, name: r.name })),
    users: staff.filter((s) => mayDecide(s.role)).map((s) => ({ id: s.userId, name: `${s.user.name} (${s.role.name})` })),
  };
}

const stepInclude = { orderBy: { position: "asc" as const }, include: { role: { select: { name: true } }, user: { select: { name: true } } } };

export async function listChains(actor: StaffActor) {
  await allow(actor, "approvals.view", "approvals.manage");
  const [chains, open] = await Promise.all([
    db.approvalChain.findMany({ where: { businessId: actor.businessId }, orderBy: [{ isActive: "desc" }, { name: "asc" }], include: { approvalSteps: stepInclude } }),
    db.approvalRequest.groupBy({ by: ["chainId"], where: { businessId: actor.businessId, status: "PENDING" }, _count: { _all: true } }),
  ]);
  const counts = new Map(open.map((o) => [o.chainId, o._count._all]));
  return chains.map((c) => ({ ...c, openRequests: counts.get(c.id) ?? 0 }));
}

export async function getChain(actor: StaffActor, id: string) {
  await allow(actor, "approvals.manage");
  const chain = await db.approvalChain.findFirst({ where: { id, businessId: actor.businessId }, include: { approvalSteps: stepInclude } });
  if (!chain) throw new NotFoundError("Approval chain");
  return { ...chain, openRequests: await db.approvalRequest.count({ where: { chainId: id, status: "PENDING" } }) };
}

async function stepRows(tx: Client, actor: StaffActor, steps: z.output<typeof chainSchema>["steps"]) {
  const rows: { position: number; roleId: string | null; userId: string | null }[] = [];
  for (const [index, step] of steps.entries()) {
    const field = `steps.${index}.id`;
    if (step.kind === "ROLE") {
      const role = await tx.role.findFirst({ where: { id: step.id, businessId: actor.businessId }, select: { key: true, permissions: true } });
      if (!role || !mayDecide(role)) throw new ValidationError("Choose a role that may decide approvals.", { [field]: "Choose a role that may decide approvals" });
      rows.push({ position: index + 1, roleId: step.id, userId: null });
    } else {
      const staff = await tx.staffMember.findFirst({ where: { ...activeStaff(actor.businessId), userId: step.id }, select: { role: { select: { key: true, permissions: true } } } });
      if (!staff || !mayDecide(staff.role)) throw new ValidationError("Choose active staff who may decide approvals.", { [field]: "Choose active staff who may decide approvals" });
      rows.push({ position: index + 1, roleId: null, userId: step.id });
    }
  }
  return rows;
}

export async function createChain(actor: StaffActor, raw: unknown) {
  await allow(actor, "approvals.manage");
  const input = chainSchema.parse(raw);
  try {
    return await db.$transaction(async (tx) => {
      const steps = await stepRows(tx, actor, input.steps);
      const chain = await tx.approvalChain.create({ data: { businessId: actor.businessId, name: input.name, approvalSteps: { create: steps } } });
      await recordAudit(tx, actor, { action: "approval_chain.created", entityType: "ApprovalChain", entityId: chain.id, after: { name: input.name, steps } });
      return { id: chain.id };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("A chain with this name already exists.", { name: "Already in use" });
    throw error;
  }
}

/** Row lock shared with submitting a request: steps never change under an open request. */
async function lockChain(tx: Client, actor: StaffActor, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "approval_chains" WHERE "id" = ${id} AND "businessId" = ${actor.businessId} FOR UPDATE`;
  return tx.approvalChain.findFirst({ where: { id, businessId: actor.businessId }, include: { approvalSteps: { orderBy: { position: "asc" } } } });
}

export async function updateChain(actor: StaffActor, id: string, raw: unknown) {
  await allow(actor, "approvals.manage");
  const input = chainSchema.parse(raw);
  try {
    await db.$transaction(async (tx) => {
      const before = await lockChain(tx, actor, id);
      if (!before) throw new NotFoundError("Approval chain");
      const open = await tx.approvalRequest.count({ where: { chainId: id, status: "PENDING" } });
      if (open > 0) throw new ConflictError("This chain has open requests. Deactivate it and create another one.");
      const steps = await stepRows(tx, actor, input.steps);
      await tx.approvalStep.deleteMany({ where: { chainId: id } });
      await tx.approvalStep.createMany({ data: steps.map((s) => ({ ...s, chainId: id })) });
      await tx.approvalChain.update({ where: { id }, data: { name: input.name } });
      await recordAudit(tx, actor, { action: "approval_chain.updated", entityType: "ApprovalChain", entityId: id, before: { name: before.name, steps: before.approvalSteps.map((s) => ({ position: s.position, roleId: s.roleId, userId: s.userId })) }, after: { name: input.name, steps } });
    }, HEAVY_TRANSACTION);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("A chain with this name already exists.", { name: "Already in use" });
    throw error;
  }
}

/** An inactive chain takes no new requests; open ones continue. */
export async function setChainActive(actor: StaffActor, id: string, isActive: boolean) {
  await allow(actor, "approvals.manage");
  await db.$transaction(async (tx) => {
    const updated = await tx.approvalChain.updateMany({ where: { id, businessId: actor.businessId, isActive: !isActive }, data: { isActive } });
    if (updated.count !== 1) throw new ConflictError("This chain changed. Reload the page.");
    await recordAudit(tx, actor, { action: isActive ? "approval_chain.activated" : "approval_chain.deactivated", entityType: "ApprovalChain", entityId: id, before: { isActive: !isActive }, after: { isActive } });
  });
}

// ---------- Authority ----------

/** The actor's own approver identity, and the approvers whose delegation to the actor is valid today. */
async function loadAuthority(client: Client, actor: StaffActor): Promise<{ self: Approver; delegators: Approver[] } | null> {
  if (!can(actor, "approvals.decide")) return null;
  const own = await client.staffMember.findFirst({ where: { ...activeStaff(actor.businessId), userId: actor.userId }, select: { roleId: true, role: { select: { key: true, permissions: true } } } });
  if (!own || !mayDecide(own.role)) return null;
  const today = dayToDate(businessToday());
  const delegations = await client.approvalDelegation.findMany({ where: { businessId: actor.businessId, toUserId: actor.userId, revokedAt: null, startsOn: { lte: today }, endsOn: { gte: today } }, orderBy: { createdAt: "asc" }, select: { fromUserId: true } });
  const fromIds = [...new Set(delegations.map((d) => d.fromUserId))];
  const staff = fromIds.length ? await client.staffMember.findMany({ where: { ...activeStaff(actor.businessId), userId: { in: fromIds } }, orderBy: { createdAt: "asc" }, select: { userId: true, roleId: true, role: { select: { key: true, permissions: true } } } }) : [];
  // A delegator gives away only authority they have themselves.
  return { self: { userId: actor.userId, roleId: own.roleId }, delegators: staff.filter((s) => mayDecide(s.role)).map((s) => ({ userId: s.userId, roleId: s.roleId })) };
}

// ---------- Requests ----------

const requestSchema = z
  .object({
    chainId: z.string().min(1, "Choose an approval chain"),
    title: z.string().trim().min(3, "Enter a title").max(160),
    detail: z.string().trim().max(4000).optional().default(""),
    entityType: z.union([z.literal(""), z.enum(REFERENCE_TYPES)]).optional().default(""),
    entityId: z.string().trim().max(80).optional().default(""),
  })
  .superRefine((v, ctx) => {
    if (Boolean(v.entityType) !== Boolean(v.entityId)) ctx.addIssue({ code: "custom", path: [v.entityType ? "entityId" : "entityType"], message: "Enter both the kind and the number of the reference, or neither" });
  });

/** Active chains a request can use. */
export async function listRequestableChains(actor: StaffActor) {
  await allow(actor, "approvals.request");
  return db.approvalChain.findMany({ where: { businessId: actor.businessId, isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, _count: { select: { approvalSteps: true } } } });
}

export async function createRequest(actor: StaffActor, raw: unknown) {
  await allow(actor, "approvals.request");
  const input = requestSchema.parse(raw);
  return db.$transaction((tx) => insertRequestTx(tx, actor, input));
}

/** Inserts a request; the caller has checked access and the reference. */
export async function insertRequestTx(tx: Client, actor: StaffActor, input: { chainId: string; title: string; detail: string; entityType: string; entityId: string }, createdAt = new Date()) {
  const chain = await lockChain(tx, actor, input.chainId);
  const firstStep = chain?.approvalSteps[0];
  if (!chain || !chain.isActive || !firstStep) throw new ValidationError("Choose an active approval chain.", { chainId: "Choose an active chain" });
  const number = formatDocumentNumber("APR", await nextSequenceValue(tx, actor.businessId, "APPROVAL"));
  const request = await tx.approvalRequest.create({
    data: { businessId: actor.businessId, number, chainId: chain.id, title: input.title, detail: input.detail || null, entityType: input.entityType || null, entityId: input.entityId || null, currentPosition: firstStep.position, requestedById: actor.userId, createdAt },
  });
  await recordAudit(tx, actor, { action: "approval.requested", entityType: "ApprovalRequest", entityId: request.id, after: { number, chain: chain.name, ...input } });
  return { id: request.id };
}

export type ApprovalView = "waiting" | "mine" | "all";

const requestInclude = { chain: { select: { name: true, approvalSteps: stepInclude } } } satisfies Prisma.ApprovalRequestInclude;

/** Pending requests the actor can decide now, directly or as a delegate. */
async function waitingFor(actor: StaffActor) {
  const authority = await loadAuthority(db, actor);
  if (!authority) return [];
  const approvers = [authority.self, ...authority.delegators];
  const pending = await db.approvalRequest.findMany({
    where: {
      businessId: actor.businessId,
      status: "PENDING",
      requestedById: { not: actor.userId },
      chain: { approvalSteps: { some: { OR: [{ userId: { in: approvers.map((a) => a.userId) } }, { roleId: { in: approvers.map((a) => a.roleId) } }] } } },
    },
    orderBy: { createdAt: "asc" },
    include: requestInclude,
  });
  return pending.filter((r) => {
    const step = r.chain.approvalSteps.find((s) => s.position === r.currentPosition);
    return step && decisionAuthority({ requestedById: r.requestedById, step, actor: authority.self, delegators: authority.delegators });
  });
}

/** How many requests wait for the actor's decision now. */
export async function countWaiting(actor: StaffActor): Promise<number> {
  await allow(actor, "approvals.decide");
  return (await waitingFor(actor)).length;
}

export async function listRequests(actor: StaffActor, filters: { view: ApprovalView; status?: string; page?: number }) {
  await allow(actor, filters.view === "waiting" ? "approvals.decide" : filters.view === "mine" ? "approvals.request" : "approvals.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const status = (["PENDING", "APPROVED", "REJECTED", "CANCELLED"] as const).find((s) => s === filters.status);
  const skip = (page - 1) * APPROVALS_PAGE_SIZE;
  let total: number;
  let rows: Awaited<ReturnType<typeof waitingFor>>;
  if (filters.view === "waiting") {
    const waiting = await waitingFor(actor);
    total = waiting.length;
    rows = waiting.slice(skip, skip + APPROVALS_PAGE_SIZE);
  } else {
    // A request describes a record that may be outside a limited actor's scope: they see what they asked for or decided.
    const own = await isLimited(actor) ? { OR: [{ requestedById: actor.userId }, { approvalDecisions: { some: { decidedById: actor.userId } } }] } : {};
    const where: Prisma.ApprovalRequestWhereInput = { AND: [own], businessId: actor.businessId, ...(filters.view === "mine" ? { requestedById: actor.userId } : {}), ...(status ? { status } : {}) };
    [rows, total] = await Promise.all([db.approvalRequest.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take: APPROVALS_PAGE_SIZE, include: requestInclude }), db.approvalRequest.count({ where })]);
  }
  const names = await userNames(rows.map((r) => r.requestedById));
  return {
    rows: rows.map((r) => {
      const step = r.status === "PENDING" ? r.chain.approvalSteps.find((s) => s.position === r.currentPosition) : undefined;
      return { id: r.id, number: r.number, title: r.title, status: r.status, notApplied: pendingEffect(r) !== null, createdAt: r.createdAt, chainName: r.chain.name, requestedBy: names.get(r.requestedById) ?? "Unknown", waitingOn: step ? (step.role?.name ?? step.user?.name ?? null) : null };
    }),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / APPROVALS_PAGE_SIZE)),
  };
}

/** Visible to approvals.view, the requester, anyone who can decide it now and anyone who decided a step. */
export async function getRequest(actor: StaffActor, id: string) {
  await allow(actor, "approvals.view", "approvals.request", "approvals.decide");
  const request = await db.approvalRequest.findFirst({ where: { id, businessId: actor.businessId }, include: { ...requestInclude, approvalDecisions: { orderBy: { position: "asc" } } } });
  if (!request) throw new NotFoundError("Approval request");
  const step = request.status === "PENDING" ? request.chain.approvalSteps.find((s) => s.position === request.currentPosition) : undefined;
  const authority = step ? await loadAuthority(db, actor) : null;
  const decide = step && authority ? decisionAuthority({ requestedById: request.requestedById, step, actor: authority.self, delegators: authority.delegators }) : null;
  const isRequester = request.requestedById === actor.userId;
  const readsAny = can(actor, "approvals.view") && !(await isLimited(actor));
  if (!readsAny && !isRequester && !decide && !request.approvalDecisions.some((d) => d.decidedById === actor.userId)) throw new NotFoundError("Approval request");
  const names = await userNames([request.requestedById, decide?.onBehalfOfId ?? null, ...request.approvalDecisions.flatMap((d) => [d.decidedById, d.onBehalfOfId])]);
  const name = (userId: string | null) => (userId ? (names.get(userId) ?? "Unknown") : null);
  return {
    id: request.id,
    number: request.number,
    title: request.title,
    detail: request.detail,
    entityType: request.entityType,
    entityId: request.entityId,
    appliedAt: request.appliedAt,
    applyError: request.applyError,
    status: request.status,
    currentPosition: request.currentPosition,
    createdAt: request.createdAt,
    closedAt: request.closedAt,
    chainName: request.chain.name,
    requestedBy: name(request.requestedById),
    isRequester,
    canCancel: isRequester && request.status === "PENDING" && can(actor, "approvals.request"),
    decide: decide ? { position: request.currentPosition, onBehalfOf: name(decide.onBehalfOfId) } : null,
    // A chain without open requests may have been edited since, so its steps describe open requests only.
    remaining: request.status === "PENDING" ? request.chain.approvalSteps.filter((s) => s.position >= request.currentPosition).map((s) => ({ position: s.position, approver: s.role ? `Role: ${s.role.name}` : (s.user?.name ?? "Unknown") })) : [],
    decisions: request.approvalDecisions.map((d) => ({ id: d.id, position: d.position, approved: d.approved, note: d.note, decidedBy: name(d.decidedById), onBehalfOf: name(d.onBehalfOfId), createdAt: d.createdAt })),
  };
}

const decisionSchema = z.object({
  decision: z.enum(["APPROVE", "REJECT"], "Choose approve or reject"),
  /** The step shown to the decider, so a stale page cannot decide the next step. */
  position: z.coerce.number().int().min(1),
  note: z.string().trim().max(1000).optional().default(""),
});

/** Append-only. Rejecting ends the request; approving moves on or, after the last step, approves it. */
export async function decideRequest(actor: StaffActor, id: string, raw: unknown) {
  await allow(actor, "approvals.decide");
  const input = decisionSchema.parse(raw);
  const approved = input.decision === "APPROVE";
  if (!approved && !input.note) throw new ValidationError("Say why the request is rejected.", { note: "Enter a reason" });
  const changed = "This request was already decided, cancelled or moved on. Reload the page.";
  try {
    return await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "approval_requests" WHERE "id" = ${id} AND "businessId" = ${actor.businessId} FOR UPDATE`;
      const request = await tx.approvalRequest.findFirst({ where: { id, businessId: actor.businessId }, include: { chain: { select: { approvalSteps: { orderBy: { position: "asc" } } } } } });
      if (!request) throw new NotFoundError("Approval request");
      if (request.status !== "PENDING" || request.currentPosition !== input.position) throw new ConflictError(changed);
      if (request.requestedById === actor.userId) throw new DomainError("You cannot decide your own request.", "SELF_APPROVAL");
      const step = request.chain.approvalSteps.find((s) => s.position === request.currentPosition);
      if (!step) throw new ConflictError("This step no longer exists in the chain.");
      const authority = await loadAuthority(tx, actor);
      const basis = authority ? decisionAuthority({ requestedById: request.requestedById, step, actor: authority.self, delegators: authority.delegators }) : null;
      if (!basis) throw new ForbiddenError("approvals.decide");
      const next = approved ? nextPosition(request.chain.approvalSteps, step.position) : null;
      const status = !approved ? ("REJECTED" as const) : next === null ? ("APPROVED" as const) : ("PENDING" as const);
      const updated = await tx.approvalRequest.updateMany({
        where: { id, status: "PENDING", currentPosition: step.position },
        data: status === "PENDING" ? { currentPosition: next! } : { status, closedAt: new Date() },
      });
      if (updated.count !== 1) throw new ConflictError(changed);
      await tx.approvalDecision.create({ data: { businessId: actor.businessId, requestId: id, position: step.position, approved, note: input.note || null, decidedById: actor.userId, onBehalfOfId: basis.onBehalfOfId } });
      await recordAudit(tx, actor, {
        action: approved ? "approval.step_approved" : "approval.rejected",
        entityType: "ApprovalRequest",
        entityId: id,
        before: { status: "PENDING", position: step.position },
        after: { status, position: next ?? step.position, onBehalfOfId: basis.onBehalfOfId },
        reason: input.note || null,
      });
      return { status };
    }, HEAVY_TRANSACTION);
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError(changed);
    throw error;
  }
}

/** The requester, while nothing final has happened. */
export async function cancelRequest(actor: StaffActor, id: string) {
  await allow(actor, "approvals.request");
  await db.$transaction(async (tx) => {
    const own = await tx.approvalRequest.findFirst({ where: { id, businessId: actor.businessId, requestedById: actor.userId }, select: { id: true } });
    if (!own) throw new NotFoundError("Approval request");
    const updated = await tx.approvalRequest.updateMany({ where: { id, requestedById: actor.userId, status: "PENDING" }, data: { status: "CANCELLED", closedAt: new Date() } });
    if (updated.count !== 1) throw new ConflictError("Only pending requests can be cancelled.");
    await recordAudit(tx, actor, { action: "approval.cancelled", entityType: "ApprovalRequest", entityId: id, before: { status: "PENDING" }, after: { status: "CANCELLED" } });
  });
}

// ---------- Delegation ----------

const delegationSchema = z.object({ toUserId: z.string().min(1, "Choose a colleague"), startsOn: requiredDay("Choose the first day"), endsOn: requiredDay("Choose the last day") });

/** Own delegations (given and received); approvals.manage sees all of them. */
export async function listDelegations(actor: StaffActor) {
  await allow(actor, "approvals.decide", "approvals.manage");
  const today = businessToday();
  const rows = await db.approvalDelegation.findMany({
    where: { businessId: actor.businessId, ...(can(actor, "approvals.manage") ? {} : { OR: [{ fromUserId: actor.userId }, { toUserId: actor.userId }] }) },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: { fromUser: { select: { name: true } }, toUser: { select: { name: true } } },
  });
  return rows.map((d) => {
    const state = delegationState({ startsOn: dateToDay(d.startsOn), endsOn: dateToDay(d.endsOn), revoked: d.revokedAt !== null }, today);
    return { id: d.id, from: d.fromUser.name, to: d.toUser.name, startsOn: d.startsOn, endsOn: d.endsOn, state, canRevoke: (d.fromUserId === actor.userId || can(actor, "approvals.manage")) && (state.key === "active" || state.key === "upcoming") };
  });
}

export async function listDelegates(actor: StaffActor) {
  await allow(actor, "approvals.decide");
  const staff = await db.staffMember.findMany({ where: { ...activeStaff(actor.businessId), userId: { not: actor.userId } }, orderBy: { user: { name: "asc" } }, select: { userId: true, user: { select: { name: true } }, role: { select: { key: true, name: true, permissions: true } } } });
  return staff.filter((s) => mayDecide(s.role)).map((s) => ({ userId: s.userId, label: `${s.user.name} (${s.role.name})` }));
}

/** Only for one's own authority: nobody can delegate in someone else's name. */
export async function createDelegation(actor: StaffActor, raw: unknown) {
  await allow(actor, "approvals.decide");
  const input = delegationSchema.parse(raw);
  if (input.toUserId === actor.userId) throw new ValidationError("Choose someone else.", { toUserId: "Choose someone else" });
  if (input.startsOn < businessToday()) throw new ValidationError("A delegation cannot start in the past.", { startsOn: "Choose today or later" });
  if (input.endsOn < input.startsOn) throw new ValidationError("The last day cannot be before the first day.", { endsOn: "Choose a later day" });
  if (dayCount(input.startsOn, input.endsOn) > MAX_DELEGATION_DAYS) throw new ValidationError(`A delegation can last up to ${MAX_DELEGATION_DAYS} days.`, { endsOn: "Too long" });
  await db.$transaction(async (tx) => {
    const delegate = await tx.staffMember.findFirst({ where: { ...activeStaff(actor.businessId), userId: input.toUserId }, select: { role: { select: { key: true, permissions: true } } } });
    if (!delegate || !mayDecide(delegate.role)) throw new ValidationError("Choose active staff who may decide approvals.", { toUserId: "Choose active staff" });
    const saved = await tx.approvalDelegation.create({ data: { businessId: actor.businessId, fromUserId: actor.userId, toUserId: input.toUserId, startsOn: dayToDate(input.startsOn), endsOn: dayToDate(input.endsOn) } });
    await recordAudit(tx, actor, { action: "approval.delegated", entityType: "ApprovalDelegation", entityId: saved.id, after: { fromUserId: actor.userId, ...input } });
  });
}

export async function revokeDelegation(actor: StaffActor, id: string) {
  await allow(actor, "approvals.decide", "approvals.manage");
  await db.$transaction(async (tx) => {
    const updated = await tx.approvalDelegation.updateMany({ where: { id, businessId: actor.businessId, revokedAt: null, ...(can(actor, "approvals.manage") ? {} : { fromUserId: actor.userId }) }, data: { revokedAt: new Date() } });
    if (updated.count !== 1) throw new ConflictError("This delegation was already revoked, or it is not yours.");
    await recordAudit(tx, actor, { action: "approval.delegation_revoked", entityType: "ApprovalDelegation", entityId: id, before: { revoked: false }, after: { revoked: true } });
  });
}
