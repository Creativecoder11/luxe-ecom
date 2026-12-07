import type { ApprovalStatus } from "@/generated/prisma/enums";

/** Approval rules (FR-ERP-01, PRD §14): pure. */

type Tone = "neutral" | "info" | "warning" | "success" | "danger";

export const APPROVAL_STATUS: Record<ApprovalStatus, { label: string; tone: Tone }> = {
  PENDING: { label: "Pending", tone: "warning" },
  APPROVED: { label: "Approved", tone: "success" },
  REJECTED: { label: "Rejected", tone: "danger" },
  CANCELLED: { label: "Cancelled", tone: "neutral" },
};

/** What a typed request may refer to. Such a reference is text only: a decision does not change that record. */
export const REFERENCE_TYPES = ["Purchase order", "Expense", "Supplier bill", "Shipment", "Work order", "Project", "Other"] as const;

/** Records whose request, once decided, is carried out on the record (approvals/actions.ts). Set by the server, never typed. */
export const RECORD_TYPES = ["PurchaseOrder", "LeaveRequest", "JournalEntry", "CommissionEntry", "ImportExportShipment"] as const;
export type RecordType = (typeof RECORD_TYPES)[number];
export const isRecordType = (value: string | null | undefined): value is RecordType => (RECORD_TYPES as readonly string[]).includes(value ?? "");

export const RECORD_TYPE_LABEL: Record<RecordType, string> = { PurchaseOrder: "Purchase order", LeaveRequest: "Leave request", JournalEntry: "Journal entry", CommissionEntry: "Commission", ImportExportShipment: "Import/export shipment" };

/** What happened on the record: the decision alone changes nothing until it is applied. */
export type RecordEffect = "approve" | "reject";

/** The effect a decided request still has to have on its record, or null. Only a leave request is also rejected there. */
export function pendingEffect(request: { status: ApprovalStatus; entityType: string | null; appliedAt: Date | null }): RecordEffect | null {
  if (request.appliedAt !== null || !isRecordType(request.entityType)) return null;
  if (request.status === "APPROVED") return "approve";
  return request.status === "REJECTED" && request.entityType === "LeaveRequest" ? "reject" : null;
}

/** "ready": the action is still possible; "done"/"rejected": it was already carried out; "closed": no longer possible. */
export type RecordState = "ready" | "done" | "rejected" | "closed";

/**
 * Whether the effect can be carried out: run it, take note that it already happened, or why it cannot.
 * A record that changed after the request is not what the approvers saw.
 */
export function effectDecision(effect: RecordEffect, record: { state: RecordState; updatedAt: Date } | null, requestedAt: Date): { kind: "run" } | { kind: "already" } | { kind: "refuse"; reason: string } {
  if (!record) return { kind: "refuse", reason: "The record no longer exists." };
  if (record.state === (effect === "approve" ? "done" : "rejected")) return { kind: "already" };
  if (record.state !== "ready") return { kind: "refuse", reason: "The record changed since, so this decision can no longer be carried out on it." };
  if (record.updatedAt > requestedAt) return { kind: "refuse", reason: "The record was edited after the request, so it is not what was decided on. Request approval again." };
  return { kind: "run" };
}

// ---------- Required approvals (D-065) ----------

/** The action of each record type that can be made to wait for an approval. */
export const PROTECTED_ACTION: Record<RecordType, string> = {
  PurchaseOrder: "Placing a purchase order",
  LeaveRequest: "Approving leave",
  JournalEntry: "Posting a manual journal entry",
  CommissionEntry: "Approving a commission",
  ImportExportShipment: "Starting an import or export shipment",
};

/** Reads APPROVAL_REQUIRED_FOR, e.g. "PurchaseOrder,JournalEntry". A name that is not a record type is reported, never guessed. */
export function parseRequiredApprovals(raw: string | undefined): { types: ReadonlySet<RecordType>; unknown: string[] } {
  const names = [...new Set((raw ?? "").split(",").map((n) => n.trim()).filter(Boolean))];
  const known = names.filter(isRecordType);
  return { types: new Set(known), unknown: names.filter((n) => !isRecordType(n)) };
}

/** A record's latest request that was not cancelled. */
export interface CurrentRequest {
  status: ApprovalStatus;
  createdAt: Date;
}

/**
 * Why the protected action must wait, or null when it may run. Without a requirement it always may. With one,
 * only an approval of the record as it is now allows it; pending and rejected requests keep it blocked.
 */
export function approvalBlock(required: boolean, current: CurrentRequest | null, recordUpdatedAt?: Date): string | null {
  if (!required) return null;
  if (!current || current.status === "CANCELLED") return "This needs an approval first. Request it on the record.";
  if (current.status === "PENDING") return "This waits for an approval that is still pending.";
  if (current.status === "REJECTED") return "The approval was rejected. It stays blocked until a new request is approved.";
  if (recordUpdatedAt && recordUpdatedAt > current.createdAt) return "The record was edited after its approval was requested. Request approval again.";
  return null;
}

export const MAX_STEPS = 10;
export const MAX_DELEGATION_DAYS = 92;

export interface Step {
  position: number;
  roleId: string | null;
  userId: string | null;
}

/** Someone with authority to decide: active staff whose role may decide approvals. */
export interface Approver {
  userId: string;
  roleId: string;
}

export function holdsStep(step: Step, approver: Approver): boolean {
  return step.userId !== null ? step.userId === approver.userId : step.roleId === approver.roleId;
}

/**
 * How the actor may decide this step: directly, on behalf of a delegator, or not at all. Nobody decides
 * their own request, and a requester's authority cannot be used on their own request through a delegate.
 * `delegators` are the approvers whose delegation to the actor is valid today. Delegated authority is
 * not passed on: only what a delegator holds directly counts.
 */
export function decisionAuthority(input: { requestedById: string; step: Step; actor: Approver; delegators: readonly Approver[] }): { onBehalfOfId: string | null } | null {
  if (input.requestedById === input.actor.userId) return null;
  if (holdsStep(input.step, input.actor)) return { onBehalfOfId: null };
  const delegator = input.delegators.find((d) => d.userId !== input.requestedById && d.userId !== input.actor.userId && holdsStep(input.step, d));
  return delegator ? { onBehalfOfId: delegator.userId } : null;
}

/** The position after `current`, or null when the last step was decided. */
export function nextPosition(steps: readonly Pick<Step, "position">[], current: number): number | null {
  const later = steps.map((s) => s.position).filter((p) => p > current);
  return later.length ? Math.min(...later) : null;
}

export function delegationState(d: { startsOn: string; endsOn: string; revoked: boolean }, today: string): { key: "active" | "upcoming" | "ended" | "revoked"; label: string; tone: Tone } {
  if (d.revoked) return { key: "revoked", label: "Revoked", tone: "danger" };
  if (d.endsOn < today) return { key: "ended", label: "Ended", tone: "neutral" };
  if (d.startsOn > today) return { key: "upcoming", label: "Upcoming", tone: "info" };
  return { key: "active", label: "Active", tone: "success" };
}
