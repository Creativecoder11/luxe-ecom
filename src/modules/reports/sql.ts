import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { StaffActor } from "@/modules/identity/actor";
import { scopedAssignees, scopedWarehouseIds } from "@/modules/identity/scope";
import { BUSINESS_UTC_OFFSET_MS, NON_REVENUE_STATUSES } from "./definitions";
import type { BucketGroup, ReportFilters } from "./report-filters";

/** Shared SQL fragments, same conventions as dashboard.ts (UTC text bounds, Asia/Dhaka buckets). */

export const NON_REVENUE = [...NON_REVENUE_STATUSES] as string[];
export const ts = (d: Date) => d.toISOString().slice(0, 23).replace("T", " ");
export const LOCAL = Prisma.raw(`'${BUSINESS_UTC_OFFSET_MS / 3_600_000} hours'::interval`);

/** Column names are constants in this module's callers, never input. */
export function within(column: string, start: Date | null, end: Date): Prisma.Sql {
  const col = Prisma.raw(column);
  return start ? Prisma.sql`AND ${col} >= ${ts(start)}::timestamp AND ${col} < ${ts(end)}::timestamp` : Prisma.sql`AND ${col} < ${ts(end)}::timestamp`;
}

/** Business-local day or month of a UTC timestamp column. */
export function bucket(column: string, group: BucketGroup): Prisma.Sql {
  return Prisma.raw(`to_char(${column} + '${BUSINESS_UTC_OFFSET_MS / 3_600_000} hours'::interval, '${group === "day" ? "YYYY-MM-DD" : "YYYY-MM"}')`);
}

/** Order filters on alias "o". The agent is the staff member who entered the order (its first history row). */
export function orderFilters(f: Pick<ReportFilters, "source" | "agentId" | "branchId">): Prisma.Sql {
  // Set only while POS is on (report.service.ts), so pos_sales is never read before it exists.
  const branch = f.branchId
    ? Prisma.sql`AND EXISTS (SELECT 1 FROM pos_sales ps JOIN pos_shifts sh ON sh.id = ps."shiftId" JOIN pos_registers rg ON rg.id = sh."registerId" WHERE ps."orderId" = o.id AND rg."locationId" = ${f.branchId})`
    : Prisma.empty;
  const source = f.source ? Prisma.sql`AND o.source::text = ${f.source}` : Prisma.empty;
  const agent = f.agentId
    ? Prisma.sql`AND EXISTS (SELECT 1 FROM order_status_history h WHERE h."orderId" = o.id AND h."fromStatus" IS NULL AND h."actorType"::text = 'STAFF' AND h."actorId" = ${f.agentId})`
    : Prisma.empty;
  return Prisma.sql`${source} ${agent} ${branch}`;
}

/**
 * StaffScope on raw SQL: "AND the order is assigned to the actor", empty unless the actor only sees
 * assigned orders (so order_assignments is referenced only when a scope row, hence the table, exists).
 * `orderId` is a constant column expression in this module's callers, never input.
 */
export async function orderScopeSql(actor: StaffActor, orderId = "o.id"): Promise<Prisma.Sql> {
  const assignees = await scopedAssignees(actor);
  if (!assignees) return Prisma.empty;
  return Prisma.sql`AND EXISTS (SELECT 1 FROM order_assignments oa WHERE oa."orderId" = ${Prisma.raw(orderId)} AND oa."assigneeId" = ANY(${assignees}::text[]))`;
}

/** Same for CRM rows with an "assigneeId" column; `agentId` is the report's own agent filter. */
export async function assigneeScopeSql(actor: StaffActor, column: string, agentId?: string): Promise<Prisma.Sql> {
  const col = Prisma.raw(column);
  const assignees = await scopedAssignees(actor);
  const mine = assignees ? Prisma.sql`AND ${col} = ANY(${assignees}::text[])` : Prisma.empty;
  const agent = agentId ? Prisma.sql`AND ${col} = ${agentId}` : Prisma.empty;
  return Prisma.sql`${mine} ${agent}`;
}

/** "AND the warehouse is one of the actor's", empty when they may use every warehouse. */
export async function warehouseScopeSql(actor: StaffActor, column: string): Promise<Prisma.Sql> {
  const ids = await scopedWarehouseIds(actor);
  return ids ? Prisma.sql`AND ${Prisma.raw(column)} = ANY(${ids}::text[])` : Prisma.empty;
}

/** Aggregates arrive as bigint; display needs a safe integer. */
export function num(value: bigint | number | null | undefined): number {
  const n = Number(value ?? 0);
  if (!Number.isSafeInteger(n)) throw new RangeError("A report total is too large to show exactly.");
  return n;
}

/** Averages (float8) rounded to one decimal; null when there is nothing to average. */
export function tenths(value: number | null | undefined): number | null {
  return value === null || value === undefined ? null : Math.round(value * 10) / 10;
}
