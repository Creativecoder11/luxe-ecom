import "server-only";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { DomainError, NotFoundError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";

/** Delivery target per courier (PRD §9). No row = no target. */
export const SLA_MIN_DAYS = 1;
export const SLA_MAX_DAYS = 60;

/** Target days by courier id; null while the table does not exist. */
export async function listCourierSlaTargets(actor: StaffActor): Promise<Map<string, number> | null> {
  assertCan(actor, "couriers.view");
  const rows = await orIfTableMissing((client) => client.courierSlaTarget.findMany({ where: { provider: { businessId: actor.businessId } }, select: { providerId: true, targetDays: true } }), null);
  return rows ? new Map(rows.map((r) => [r.providerId, r.targetDays])) : null;
}

const message = `Enter whole days from ${SLA_MIN_DAYS} to ${SLA_MAX_DAYS}, or leave it empty`;
const targetSchema = z.object({
  /** Empty clears the target. */
  targetDays: z
    .string()
    .trim()
    .refine((v) => v === "" || (/^\d{1,2}$/.test(v) && Number(v) >= SLA_MIN_DAYS && Number(v) <= SLA_MAX_DAYS), message)
    .transform((v) => (v === "" ? null : Number(v))),
});

/** Sets or clears a courier's delivery target. Returns the target now in force. */
export async function setCourierSlaTarget(actor: StaffActor, providerId: string, raw: unknown): Promise<number | null> {
  assertCan(actor, "couriers.manage");
  const { targetDays } = targetSchema.parse(raw);
  const ready = await orIfTableMissing<boolean>(async (client) => {
    await client.courierSlaTarget.findFirst({ select: { providerId: true } });
    return true;
  }, false);
  if (!ready) throw new DomainError("Delivery targets are available after the database migration is applied.", "NOT_MIGRATED");
  return db.$transaction(async (tx) => {
    const provider = await tx.courierProvider.findFirst({ where: { id: providerId, businessId: actor.businessId }, select: { id: true, name: true } });
    if (!provider) throw new NotFoundError("Courier");
    const before = await tx.courierSlaTarget.findUnique({ where: { providerId }, select: { targetDays: true } });
    if ((before?.targetDays ?? null) === targetDays) return targetDays;
    if (targetDays === null) await tx.courierSlaTarget.deleteMany({ where: { providerId } });
    else await tx.courierSlaTarget.upsert({ where: { providerId }, create: { providerId, targetDays, updatedById: actor.userId }, update: { targetDays, updatedById: actor.userId } });
    await recordAudit(tx, actor, {
      action: targetDays === null ? "courier_sla.cleared" : "courier_sla.set",
      entityType: "CourierProvider",
      entityId: providerId,
      before: { targetDays: before?.targetDays ?? null },
      after: { targetDays, name: provider.name },
    });
    return targetDays;
  });
}
