import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import type { StaffActor } from "@/modules/identity/actor";
import { assertAccounting, lockLedgerSetup } from "./access";
import { dateColumnKey, daysBetween, isDateKey, parseDateKey, periodsOverlap } from "./rules";

type Tx = Prisma.TransactionClient;

export class PeriodClosedError extends DomainError {
  constructor(name: string) {
    super(`The period "${name}" is closed. Use a date in an open period, or reopen it.`, "PERIOD_CLOSED");
  }
}

/**
 * Refuses a date in a closed period. FOR SHARE makes a concurrent close wait for this transaction
 * (and this one wait for a close already running), so nothing slips into a period while it closes.
 */
export async function assertPeriodOpenTx(tx: Tx, businessId: string, dateKey: string): Promise<void> {
  const rows = await tx.$queryRaw<{ name: string; status: string }[]>`
    SELECT "name", "status"::text AS "status" FROM "fiscal_periods"
    WHERE "businessId" = ${businessId} AND ${dateKey}::date BETWEEN "startsOn" AND "endsOn" FOR SHARE`;
  const closed = rows.find((r) => r.status === "CLOSED");
  if (closed) throw new PeriodClosedError(closed.name);
}

export async function listPeriods(actor: StaffActor) {
  await assertAccounting(actor, "accounting.view");
  const periods = await db.fiscalPeriod.findMany({ where: { businessId: actor.businessId }, orderBy: { startsOn: "desc" } });
  const [drafts, users] = await Promise.all([
    Promise.all(periods.map((p) => (p.status === "OPEN" ? db.journalEntry.count({ where: { businessId: actor.businessId, status: "DRAFT", entryDate: { gte: p.startsOn, lte: p.endsOn } } }) : 0))),
    db.user.findMany({ where: { id: { in: periods.flatMap((p) => (p.closedById ? [p.closedById] : [])) } }, select: { id: true, name: true } }),
  ]);
  return periods.map((p, i) => ({ ...p, drafts: drafts[i] ?? 0, closedByName: users.find((u) => u.id === p.closedById)?.name ?? null }));
}

const dateField = (message: string) => z.string().trim().refine(isDateKey, message);
export const periodSchema = z
  .object({ name: z.string().trim().min(2, "Enter a name like FY 2026–27").max(60), startsOn: dateField("Enter the first day"), endsOn: dateField("Enter the last day") })
  .refine((p) => p.endsOn >= p.startsOn, { path: ["endsOn"], message: "The last day cannot be before the first" })
  .refine((p) => daysBetween(p.startsOn, p.endsOn) < 732, { path: ["endsOn"], message: "A period can be at most two years long" });

export async function createPeriod(actor: StaffActor, raw: unknown) {
  await assertAccounting(actor, "accounting.manage");
  const input = periodSchema.parse(raw);
  return db.$transaction(async (tx) => {
    await lockLedgerSetup(tx, actor.businessId);
    const periods = await tx.fiscalPeriod.findMany({ where: { businessId: actor.businessId } });
    const clash = periods.find((p) => periodsOverlap(input, { startsOn: dateColumnKey(p.startsOn), endsOn: dateColumnKey(p.endsOn) }));
    if (clash) throw new ValidationError(`These dates overlap "${clash.name}".`, { startsOn: "Periods cannot overlap" });
    const period = await tx.fiscalPeriod.create({ data: { businessId: actor.businessId, name: input.name, startsOn: parseDateKey(input.startsOn)!, endsOn: parseDateKey(input.endsOn)! } });
    await recordAudit(tx, actor, { action: "fiscal_period.created", entityType: "FiscalPeriod", entityId: period.id, after: input });
    return { id: period.id };
  });
}

/** The closing step; the caller has checked access. */
export async function closePeriodTx(tx: Tx, actor: StaffActor, id: string) {
  const period = await tx.fiscalPeriod.findFirst({ where: { id, businessId: actor.businessId } });
  if (!period) throw new NotFoundError("Fiscal period");
  // Close first: the row lock keeps new entries out while drafts are counted.
  const closed = await tx.fiscalPeriod.updateMany({ where: { id: period.id, status: "OPEN" }, data: { status: "CLOSED", closedAt: new Date(), closedById: actor.userId } });
  if (closed.count !== 1) throw new ConflictError("This period is already closed.");
  const drafts = await tx.journalEntry.count({ where: { businessId: actor.businessId, status: "DRAFT", entryDate: { gte: period.startsOn, lte: period.endsOn } } });
  if (drafts > 0) throw new DomainError(`Post or delete the ${drafts} draft ${drafts === 1 ? "entry" : "entries"} in this period first.`, "PERIOD_HAS_DRAFTS");
  await recordAudit(tx, actor, { action: "fiscal_period.closed", entityType: "FiscalPeriod", entityId: period.id, before: { status: "OPEN" }, after: { status: "CLOSED", name: period.name } });
}

/** Closes a period: no entry can be posted in it any more. Refused while it still has drafts. */
export async function closePeriod(actor: StaffActor, id: string) {
  await assertAccounting(actor, "accounting.close");
  return db.$transaction((tx) => closePeriodTx(tx, actor, id));
}

const reopenSchema = z.object({ reason: z.string().trim().min(5, "Say why the period is reopened").max(300) });

export async function reopenPeriod(actor: StaffActor, id: string, raw: unknown) {
  await assertAccounting(actor, "accounting.close");
  const { reason } = reopenSchema.parse(raw);
  return db.$transaction(async (tx) => {
    const period = await tx.fiscalPeriod.findFirst({ where: { id, businessId: actor.businessId } });
    if (!period) throw new NotFoundError("Fiscal period");
    const opened = await tx.fiscalPeriod.updateMany({ where: { id: period.id, status: "CLOSED" }, data: { status: "OPEN", closedAt: null, closedById: null } });
    if (opened.count !== 1) throw new ConflictError("This period is already open.");
    await recordAudit(tx, actor, { action: "fiscal_period.reopened", entityType: "FiscalPeriod", entityId: period.id, before: { status: "CLOSED", closedAt: period.closedAt, closedById: period.closedById }, after: { status: "OPEN", name: period.name }, reason });
  });
}
