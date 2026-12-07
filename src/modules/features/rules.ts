import { adminModules, type AdminModule } from "@/config/modules";

/** Optional (flagged) modules and whether one may be switched on. Pure. */
export const FLAGGED_MODULES: readonly AdminModule[] = adminModules.filter((m) => m.flagged);

export function isFlaggedModule(key: string): boolean {
  return FLAGGED_MODULES.some((m) => m.key === key);
}

/** Flagged modules whose records belong to no order or assignee: closed to staff who only see assigned records. */
export const BUSINESS_WIDE_MODULES: ReadonlySet<string> = new Set(["accounts", "payables", "import-export", "production"]);

/** Of those, the ones that cannot be split by warehouse either: closed to staff limited to warehouses. */
export const ALL_WAREHOUSES_MODULES: ReadonlySet<string> = new Set(["payables", "import-export"]);

/** S5.4 (D-077): records that carry no retail location, closed to staff limited to locations. COD statements are pages of Couriers. */
export const NO_LOCATION_MODULES: ReadonlySet<string> = new Set(["purchasing", "accounts", "payables", "import-export"]);

/**
 * Why a module cannot be switched on, or null when it can. Unbuilt modules never can; Release 3
 * modules cannot in production until each has its own sign-off (ROADMAP Gate 10).
 */
export function enableBlockedReason(module: Pick<AdminModule, "label" | "status" | "release">, appEnv: string): string | null {
  if (module.status === "planned") return `${module.label} is not built yet.`;
  if (module.release === 3 && appEnv === "production") return `${module.label} needs its own sign-off before it can be used in production.`;
  return null;
}
