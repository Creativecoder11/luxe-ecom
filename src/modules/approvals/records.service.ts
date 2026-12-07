import "server-only";
import { z } from "zod";
import type { ApprovalStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { ConflictError, DomainError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { logger } from "@/lib/logging/logger";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled, isModuleEnabled } from "@/modules/features/flags";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { isLimited } from "@/modules/identity/scope";
import { RECORD_ACTIONS } from "./actions";
import { decideRequest, insertRequestTx } from "./approvals.service";
import { approvalRequired } from "./requirement";
import { approvalBlock, effectDecision, isRecordType, pendingEffect, RECORD_TYPE_LABEL, RECORD_TYPES, type RecordType } from "./rules";

/** Approvals connected to records: requesting from the record's page, and carrying out the decision on it. */

const MODULE = "approvals";

// ---------- State on the record pages ----------

export interface RecordApproval {
  requestId: string;
  number: string;
  status: ApprovalStatus;
  appliedAt: Date | null;
  applyError: string | null;
  /** Why it was rejected. */
  rejectionNote: string | null;
  /** The decision was not carried out on the record yet. */
  notApplied: boolean;
  canApply: boolean;
  canOpen: boolean;
}

export interface RecordApprovals {
  /** Chains to choose from; empty when this actor cannot ask or no chain is active. */
  chains: { id: string; name: string }[];
  /** Latest request per record id. */
  latest: Map<string, RecordApproval>;
  /** Why the protected action must wait, per record id; a record without an entry may go on (D-065). The service refuses as well. */
  blocked: Map<string, string>;
}

/** Latest approval of each record, or null while the module is off (nothing is read then). */
export async function recordApprovals(actor: StaffActor, type: RecordType, ids: readonly string[]): Promise<RecordApprovals | null> {
  if (!(await isModuleEnabled(actor.businessId, MODULE))) return null;
  const chains = can(actor, "approvals.request")
    ? await orIfTableMissing((client) => client.approvalChain.findMany({ where: { businessId: actor.businessId, isActive: true, approvalSteps: { some: {} } }, orderBy: { name: "asc" }, select: { id: true, name: true } }), [])
    : [];
  const rows = ids.length
    ? await orIfTableMissing(
        (client) =>
          client.approvalRequest.findMany({
            where: { businessId: actor.businessId, entityType: type, entityId: { in: [...ids] } },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            include: { approvalDecisions: { where: { approved: false }, take: 1, select: { note: true } } },
          }),
        [],
      )
    : [];
  const latest = new Map<string, RecordApproval>();
  const readsAny = can(actor, "approvals.view") && !(await isLimited(actor));
  for (const r of rows) {
    if (!r.entityId || latest.has(r.entityId)) continue;
    const notApplied = pendingEffect(r) !== null;
    latest.set(r.entityId, {
      requestId: r.id,
      number: r.number,
      status: r.status,
      appliedAt: r.appliedAt,
      applyError: r.applyError,
      rejectionNote: r.approvalDecisions[0]?.note ?? null,
      notApplied,
      canApply: notApplied && can(actor, RECORD_ACTIONS[type].permission),
      canOpen: readsAny || r.requestedById === actor.userId,
    });
  }
  const required = await approvalRequired(actor.businessId, type);
  const blocked = new Map<string, string>();
  if (required) {
    for (const id of ids) {
      const reason = approvalBlock(true, rows.find((r) => r.entityId === id && r.status !== "CANCELLED") ?? null);
      if (reason) blocked.set(id, reason);
    }
  }
  return { chains, latest, blocked };
}

/** What the request page says about the record of a request, or null for a typed reference. */
export function requestRecord(actor: StaffActor, request: { status: ApprovalStatus; entityType: string | null; entityId: string | null; appliedAt: Date | null }) {
  if (!isRecordType(request.entityType) || !request.entityId) return null;
  const action = RECORD_ACTIONS[request.entityType];
  const notApplied = pendingEffect(request) !== null;
  return { label: RECORD_TYPE_LABEL[request.entityType], href: action.href(request.entityId), effectLabel: action.effectLabel, notApplied, canApply: notApplied && can(actor, action.permission) };
}

// ---------- Requesting ----------

const requestSchema = z.object({ entityType: z.enum(RECORD_TYPES), entityId: z.string().min(1).max(40), chainId: z.string().min(1, "Choose an approval chain") });

/** Title and detail come from the record itself. One pending request per record. */
export async function requestRecordApproval(actor: StaffActor, raw: unknown) {
  assertCan(actor, "approvals.request");
  await assertModuleEnabled(actor.businessId, MODULE);
  const input = requestSchema.parse(raw);
  const action = RECORD_ACTIONS[input.entityType];
  await action.assertVisible(actor, input.entityId);
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`approval-record:${input.entityType}:${input.entityId}`}))`;
    // Taken before the record is read: an edit after this moment shows as "edited after the request".
    const requestedAt = new Date();
    const facts = await action.facts(tx, actor.businessId, input.entityId);
    if (!facts) throw new NotFoundError(RECORD_TYPE_LABEL[input.entityType]);
    if (facts.state !== "ready") throw new ConflictError("This record was already decided, so there is nothing to approve.");
    const pending = await tx.approvalRequest.findFirst({ where: { businessId: actor.businessId, entityType: input.entityType, entityId: input.entityId, status: "PENDING" }, select: { number: true } });
    if (pending) throw new ConflictError(`${pending.number} already asks for this approval.`);
    return insertRequestTx(tx, actor, { chainId: input.chainId, title: facts.title.slice(0, 160), detail: facts.detail, entityType: input.entityType, entityId: input.entityId }, requestedAt);
  });
}

// ---------- Carrying out a decision ----------

type Outcome = { kind: "none" } | { kind: "applied" } | { kind: "failed"; error: string };

/**
 * Runs the record's own service function as this actor. The decision stays as it is when that fails; the
 * reason is stored and someone with the permission applies it later. Safe to repeat: the record function
 * refuses a second run, a record that already has the decided state only gets its mark, and appliedAt is
 * set once.
 */
async function carryOut(actor: StaffActor, requestId: string): Promise<Outcome> {
  const request = await db.approvalRequest.findFirst({ where: { id: requestId, businessId: actor.businessId }, include: { approvalDecisions: { orderBy: { position: "desc" }, take: 1, select: { note: true } } } });
  if (!request) throw new NotFoundError("Approval request");
  const effect = pendingEffect(request);
  if (!effect || !isRecordType(request.entityType) || !request.entityId) return { kind: "none" };
  const action = RECORD_ACTIONS[request.entityType];
  const run = action[effect];
  if (!run) return { kind: "none" };
  let already = false;
  try {
    assertCan(actor, action.permission);
    const newer = await db.approvalRequest.findFirst({ where: { businessId: actor.businessId, entityType: request.entityType, entityId: request.entityId, id: { not: request.id }, createdAt: { gt: request.createdAt }, status: { not: "CANCELLED" } }, select: { number: true } });
    if (newer) throw new ConflictError(`${newer.number} is a newer request for this record.`);
    const decision = effectDecision(effect, await action.facts(db, actor.businessId, request.entityId), request.createdAt);
    if (decision.kind === "refuse") throw new ConflictError(decision.reason);
    already = decision.kind === "already";
    if (!already) await run.call(action, actor, request.entityId, `${request.number}${request.approvalDecisions[0]?.note ? `: ${request.approvalDecisions[0].note}` : ""}`.slice(0, 500));
  } catch (error) {
    if (!(error instanceof DomainError)) logger.error({ err: error, approvalRequestId: request.id }, "applying an approval failed");
    const message = error instanceof ForbiddenError ? `${actor.name} may not ${action.effectLabel}. Someone with that permission has to apply the decision.` : error instanceof DomainError ? error.message : "Something went wrong. Try to apply it again.";
    await db.$transaction(async (tx) => {
      const saved = await tx.approvalRequest.updateMany({ where: { id: request.id, status: request.status, appliedAt: null }, data: { applyError: message } });
      if (saved.count) await recordAudit(tx, actor, { action: "approval.apply_failed", entityType: "ApprovalRequest", entityId: request.id, after: { record: request.entityType, recordId: request.entityId, effect }, reason: message });
    });
    return { kind: "failed", error: message };
  }
  await db.$transaction(async (tx) => {
    const marked = await tx.approvalRequest.updateMany({ where: { id: request.id, status: request.status, appliedAt: null }, data: { appliedAt: new Date(), applyError: null } });
    if (marked.count) await recordAudit(tx, actor, { action: "approval.applied", entityType: "ApprovalRequest", entityId: request.id, after: { record: request.entityType, recordId: request.entityId, effect }, reason: already ? "The record already had this state." : null });
  });
  return { kind: "applied" };
}

/** A colleague's request does not make one's own record decidable. The author of a record never changes, so this needs no lock. */
async function assertNotOwnRecord(actor: StaffActor, requestId: string): Promise<void> {
  const request = await db.approvalRequest.findFirst({ where: { id: requestId, businessId: actor.businessId }, select: { entityType: true, entityId: true } });
  if (!request || !isRecordType(request.entityType) || !request.entityId) return;
  const facts = await RECORD_ACTIONS[request.entityType].facts(db, actor.businessId, request.entityId);
  if (facts?.authorIds.includes(actor.userId)) throw new DomainError("You cannot decide the approval of your own record.", "SELF_APPROVAL");
}

/** Decides a step; the last decision is carried out on the record with the decider's own permissions. */
export async function decideAndApply(actor: StaffActor, id: string, raw: unknown): Promise<{ status: ApprovalStatus; outcome: Outcome }> {
  await assertNotOwnRecord(actor, id);
  const { status } = await decideRequest(actor, id, raw);
  if (status === "PENDING") return { status, outcome: { kind: "none" } };
  try {
    return { status, outcome: await carryOut(actor, id) };
  } catch (error) {
    // The decision is saved; a failure to even start must not look like a failed decision.
    logger.error({ err: error, approvalRequestId: id }, "applying an approval failed");
    return { status, outcome: { kind: "failed", error: "It was not applied yet. Open the request and apply it." } };
  }
}

/** "Apply": someone with the record's permission carries out a decision that could not be applied before. */
export async function applyRequest(actor: StaffActor, id: string): Promise<void> {
  await assertModuleEnabled(actor.businessId, MODULE);
  const request = await db.approvalRequest.findFirst({ where: { id, businessId: actor.businessId }, select: { entityType: true, entityId: true } });
  if (!request || !isRecordType(request.entityType) || !request.entityId) throw new NotFoundError("Approval request");
  assertCan(actor, RECORD_ACTIONS[request.entityType].permission);
  if (await isLimited(actor)) await RECORD_ACTIONS[request.entityType].assertVisible(actor, request.entityId);
  const outcome = await carryOut(actor, id);
  if (outcome.kind === "none") throw new ConflictError("There is nothing left to apply.");
  if (outcome.kind === "failed") throw new DomainError(outcome.error, "APPLY_FAILED");
}
