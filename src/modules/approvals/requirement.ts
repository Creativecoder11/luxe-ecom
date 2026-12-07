import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { DomainError } from "@/lib/errors";
import { isModuleEnabled } from "@/modules/features/flags";
import { approvalBlock, parseRequiredApprovals, type RecordType } from "./rules";

/**
 * Enforcement of required approvals (D-065), called by the record services themselves. It knows no record
 * module, so there is no import cycle with approvals/actions.ts.
 */

/** The setting belongs to the approvals module: while that is off nobody could approve, so nothing waits. */
export async function approvalRequired(businessId: string, type: RecordType): Promise<boolean> {
  return parseRequiredApprovals(process.env.APPROVAL_REQUIRED_FOR).types.has(type) && (await isModuleEnabled(businessId, "approvals"));
}

/** Refuses the protected action unless it may run now. Call it in the transaction that performs the action. */
export async function assertApprovedTx(tx: Pick<Prisma.TransactionClient, "approvalRequest">, required: boolean, businessId: string, type: RecordType, record: { id: string; updatedAt: Date }): Promise<void> {
  if (!required) return;
  const current = await tx.approvalRequest.findFirst({
    where: { businessId, entityType: type, entityId: record.id, status: { not: "CANCELLED" } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { status: true, createdAt: true },
  });
  const reason = approvalBlock(true, current, record.updatedAt);
  if (reason) throw new DomainError(reason, "APPROVAL_REQUIRED");
}
