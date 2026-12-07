import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { toCsv } from "@/lib/csv";
import { db } from "@/lib/db/client";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { recordAudit } from "./service";

export const AUDIT_PAGE_SIZE = 50;

export const AUDIT_EXPORT_LIMIT = 5000;

export interface AuditFilters {
  entityType?: string;
  action?: string;
  entityId?: string;
  /** User id of a staff member. */
  actorId?: string;
  /** Entries written by one request or background job. */
  correlationId?: string;
  /** yyyy-mm-dd in business time (Asia/Dhaka), both inclusive. */
  from?: string;
  to?: string;
  page?: number;
}

/** Start of a Dhaka day, or undefined when the text is not a date. */
function dhakaDay(value: string | undefined, addDays = 0): Date | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const start = new Date(`${value}T00:00:00+06:00`);
  return Number.isNaN(start.getTime()) ? undefined : new Date(start.getTime() + addDays * 86_400_000);
}

function auditWhere(actor: StaffActor, filters: AuditFilters): Prisma.AuditLogWhereInput {
  const from = dhakaDay(filters.from);
  const before = dhakaDay(filters.to, 1);
  return {
    businessId: actor.businessId,
    ...(filters.entityType ? { entityType: filters.entityType } : {}),
    ...(filters.entityId ? { entityId: filters.entityId } : {}),
    ...(filters.actorId ? { actorId: filters.actorId } : {}),
    ...(filters.correlationId ? { correlationId: filters.correlationId } : {}),
    ...(filters.action ? { action: { startsWith: filters.action } } : {}),
    ...(from || before ? { createdAt: { ...(from ? { gte: from } : {}), ...(before ? { lt: before } : {}) } } : {}),
  };
}

/** CSV of the entries matching the filters (newest first). The export itself is recorded. */
export async function exportAuditLogsCsv(actor: StaffActor, filters: AuditFilters): Promise<string> {
  assertCan(actor, "audit.view");
  assertCan(actor, "audit.export");
  const rows = await db.auditLog.findMany({ where: auditWhere(actor, filters), orderBy: { createdAt: "desc" }, take: AUDIT_EXPORT_LIMIT });
  const ids = [...new Set(rows.map((r) => r.actorId).filter((id): id is string => !!id))];
  const users = new Map((ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : []).map((u) => [u.id, u]));
  const json = (value: unknown) => (value === null || value === undefined ? null : JSON.stringify(value));
  const csv = toCsv(rows, [
    { header: "when", value: (r) => r.createdAt },
    { header: "actor_type", value: (r) => r.actorType },
    { header: "actor_name", value: (r) => (r.actorId ? (users.get(r.actorId)?.name ?? r.actorId) : null) },
    { header: "actor_email", value: (r) => (r.actorId ? (users.get(r.actorId)?.email ?? null) : null) },
    { header: "action", value: (r) => r.action },
    { header: "entity_type", value: (r) => r.entityType },
    { header: "entity_id", value: (r) => r.entityId },
    { header: "reason", value: (r) => r.reason },
    { header: "before", value: (r) => json(r.before) },
    { header: "after", value: (r) => json(r.after) },
    { header: "ip_address", value: (r) => r.ipAddress },
    { header: "correlation_id", value: (r) => r.correlationId },
  ]);
  const used = { entityType: filters.entityType, action: filters.action, entityId: filters.entityId, actorId: filters.actorId, correlationId: filters.correlationId, from: filters.from, to: filters.to };
  await db.$transaction((tx) => recordAudit(tx, actor, { action: "audit.exported", entityType: "AuditLog", after: { rows: rows.length, filters: used } }));
  return csv;
}

export async function listAuditLogs(actor: StaffActor, filters: AuditFilters) {
  assertCan(actor, "audit.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const where = auditWhere(actor, filters);
  const [rows, total, entityTypes, staff] = await Promise.all([
    db.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * AUDIT_PAGE_SIZE,
      take: AUDIT_PAGE_SIZE,
    }),
    db.auditLog.count({ where }),
    db.auditLog.findMany({
      where: { businessId: actor.businessId },
      distinct: ["entityType"],
      select: { entityType: true },
      orderBy: { entityType: "asc" },
    }),
    db.staffMember.findMany({ where: { businessId: actor.businessId }, orderBy: { user: { name: "asc" } }, take: 500, select: { userId: true, user: { select: { name: true } } } }),
  ]);

  const actorIds = [...new Set(rows.map((r) => r.actorId).filter((id): id is string => !!id))];
  const users = actorIds.length
    ? await db.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true, email: true } })
    : [];
  const userById = new Map(users.map((u) => [u.id, u]));

  return {
    rows: rows.map((r) => ({ ...r, actor: r.actorId ? (userById.get(r.actorId) ?? null) : null })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE)),
    entityTypes: entityTypes.map((e) => e.entityType),
    staff: staff.map((s) => ({ id: s.userId, name: s.user.name })),
  };
}
