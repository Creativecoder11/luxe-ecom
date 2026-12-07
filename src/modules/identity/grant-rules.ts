import { ForbiddenError } from "@/lib/errors";
import { isOwner, type StaffActor } from "./actor";
import { OWNER_ROLE_KEY, sanitizePermissions, type Permission } from "./permissions";

export interface RecordScope {
  assignedOnly: boolean;
  /** The active teams whose records they see; null when not limited to teams. */
  teamIds: readonly string[] | null;
  warehouseIds: readonly string[];
  locationIds: readonly string[];
}

export function missingPermissions(actor: StaffActor, permissions: readonly string[]): Permission[] {
  return isOwner(actor) ? [] : sanitizePermissions(permissions).filter((p) => !actor.permissions.has(p));
}

/** An empty list means all, so it is only inside another empty list. */
const listWithin = (inner: readonly string[], outer: readonly string[]) => outer.length === 0 || (inner.length > 0 && inner.every((id) => outer.includes(id)));

/** Assigned records are narrower than any team; a team scope is inside another when its teams are. */
function recordsWithin(inner: RecordScope, outer: RecordScope): boolean {
  if (outer.assignedOnly) return inner.assignedOnly;
  const { teamIds } = outer;
  if (teamIds === null) return true;
  return inner.assignedOnly || (inner.teamIds !== null && inner.teamIds.every((id) => teamIds.includes(id)));
}

/** Whether everything `inner` can reach is also reachable with `outer`. */
export function scopeWithin(inner: RecordScope, outer: RecordScope): boolean {
  return recordsWithin(inner, outer) && listWithin(inner.warehouseIds, outer.warehouseIds) && listWithin(inner.locationIds, outer.locationIds);
}

export function isScopeLimited(scope: RecordScope): boolean {
  return scope.assignedOnly || scope.teamIds !== null || scope.warehouseIds.length > 0 || scope.locationIds.length > 0;
}

/** Staff managers act only on accounts that can do no more, and reach no more records, than they can themselves. */
export function assertMayManageStaff(actor: StaffActor, actorScope: RecordScope, target: { role: { key: string; permissions: readonly string[] } }, targetScope: RecordScope): void {
  if (isOwner(actor)) return;
  if (target.role.key === OWNER_ROLE_KEY || missingPermissions(actor, target.role.permissions).length > 0 || !scopeWithin(targetScope, actorScope)) throw new ForbiddenError("staff.manage");
}
