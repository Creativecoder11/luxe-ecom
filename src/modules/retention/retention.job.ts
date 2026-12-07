import "server-only";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { recordAudit } from "@/modules/audit/service";
import { readRetention, retentionCutoff } from "./retention.rules";

/** Per kind and run; the rest follows the next day, so no run locks a table for long. */
const BATCH = 1000;

export interface RetentionResult {
  messageTexts: number;
  webhooks: number;
  jobRuns: number;
  guestCarts: number;
}

/** Removes only what the configured periods allow. Safe to repeat. */
export async function runRetention(businessId: string, now = new Date()): Promise<RetentionResult> {
  const policy = readRetention(process.env);
  const result: RetentionResult = { messageTexts: 0, webhooks: 0, jobRuns: 0, guestCarts: 0 };

  if (policy.messageTextDays) {
    const before = retentionCutoff(now, policy.messageTextDays);
    // QUEUED, FAILED and UNCONFIGURED messages can still be sent, which needs their text.
    const where = { businessId, createdAt: { lt: before }, status: { in: ["SENT" as const, "DELIVERED" as const, "SKIPPED_NO_CONSENT" as const, "SKIPPED_NO_RECIPIENT" as const] }, OR: [{ renderedBody: { not: null } }, { renderedSubject: { not: null } }] };
    const rows = await db.messageDispatch.findMany({ where, orderBy: { createdAt: "asc" }, take: BATCH, select: { id: true } });
    result.messageTexts = (await db.messageDispatch.updateMany({ where: { ...where, id: { in: rows.map((r) => r.id) } }, data: { renderedBody: null, renderedSubject: null } })).count;
  }

  if (policy.webhookDays) {
    const before = retentionCutoff(now, policy.webhookDays);
    result.webhooks = await orIfTableMissing(async (client) => {
      const where = { businessId, createdAt: { lt: before }, status: { in: ["PROCESSED" as const, "IGNORED" as const] } };
      const rows = await client.webhookEvent.findMany({ where, orderBy: { createdAt: "asc" }, take: BATCH, select: { id: true } });
      return (await client.webhookEvent.deleteMany({ where: { ...where, id: { in: rows.map((r) => r.id) } } })).count;
    }, 0);
  }

  if (policy.jobRunDays) {
    const before = retentionCutoff(now, policy.jobRunDays);
    // The newest run of each job is what the schedule is computed from.
    const latest = await db.jobRun.findMany({ where: { businessId }, orderBy: [{ job: "asc" }, { startedAt: "desc" }], distinct: ["job"], select: { id: true } });
    const where = { businessId, startedAt: { lt: before }, status: { not: "RUNNING" } };
    const rows = await db.jobRun.findMany({ where: { ...where, id: { notIn: latest.map((r) => r.id) } }, orderBy: { startedAt: "asc" }, take: BATCH, select: { id: true } });
    result.jobRuns = (await db.jobRun.deleteMany({ where: { ...where, id: { in: rows.map((r) => r.id) } } })).count;
  }

  if (policy.guestCartDays) {
    const before = retentionCutoff(now, policy.guestCartDays);
    const where = { businessId, userId: null, updatedAt: { lt: before }, items: { none: { addedAt: { gte: before } } } };
    const rows = await db.cart.findMany({ where, orderBy: { updatedAt: "asc" }, take: BATCH, select: { id: true } });
    result.guestCarts = (await db.cart.deleteMany({ where: { ...where, id: { in: rows.map((r) => r.id) } } })).count;
  }

  if (result.messageTexts + result.webhooks + result.jobRuns + result.guestCarts > 0) {
    await db.$transaction((tx) => recordAudit(tx, { kind: "system", businessId, label: "worker: data retention" }, { action: "retention.applied", entityType: "Business", entityId: businessId, after: { ...result, ...policy } }));
  }
  return result;
}
