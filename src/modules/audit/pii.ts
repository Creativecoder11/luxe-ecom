import "server-only";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { can, type StaffActor } from "@/modules/identity/actor";
import { recordAudit } from "./service";

/** Start of the current business day (Asia/Dhaka). */
function startOfBusinessDay(now: Date): Date {
  return new Date(`${new Date(now.getTime() + 6 * 3_600_000).toISOString().slice(0, 10)}T00:00:00+06:00`);
}

/**
 * Records that a staff member opened a record showing unmasked contact details: once per person,
 * record and business day. Call it from `after()`, so the page never waits for it; a failure is logged
 * and never breaks the page. Staff without customers.pii only see masked details: nothing is recorded.
 */
export async function recordPiiAccess(actor: StaffActor, entityType: "Customer" | "Order", entityId: string): Promise<void> {
  if (!can(actor, "customers.pii")) return;
  try {
    const now = new Date();
    const seen = { businessId: actor.businessId, entityType, entityId, actorId: actor.userId, action: "customer.pii_viewed", createdAt: { gte: startOfBusinessDay(now) } };
    if (await db.auditLog.findFirst({ where: seen, select: { id: true } })) return;
    await db.$transaction(async (tx) => {
      // Two tabs opened at once: the second waits, then finds the first one's entry.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pii:${actor.userId}:${entityType}:${entityId}`}))`;
      if (await tx.auditLog.findFirst({ where: seen, select: { id: true } })) return;
      await recordAudit(tx, actor, { action: "customer.pii_viewed", entityType, entityId });
    });
  } catch (error) {
    logger.error({ err: error, entityType, entityId }, "pii access audit failed");
  }
}
