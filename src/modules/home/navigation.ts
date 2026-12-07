import "server-only";
import { cache } from "react";
import { adminHref, adminModules, type AdminModule } from "@/config/modules";
import { db } from "@/lib/db/client";
import { activeRep } from "@/modules/distribution/rep-scope";
import { enabledModuleKeys } from "@/modules/features/flags";
import { ALL_WAREHOUSES_MODULES, BUSINESS_WIDE_MODULES, NO_LOCATION_MODULES } from "@/modules/features/rules";
import { can, type StaffActor } from "@/modules/identity/actor";
import { isAssignedOnly, scopedLocationIds, scopedWarehouseIds } from "@/modules/identity/scope";
import { moduleEntry } from "./navigation-rules";

export interface NavItem {
  module: AdminModule;
  href: string;
  label: string;
}

/**
 * Modules this staff member can open, and on which page. The menu only shows what exists for them:
 * every page still checks its own permission and module switch.
 */
export const staffNavigation = cache(async (actor: StaffActor): Promise<NavItem[]> => {
  const enabled = await enabledModuleKeys(actor.businessId);
  const permitted = (permission: string) => can(actor, permission as Parameters<typeof can>[1]);
  const [assignedOnly, warehouses, locations, isEmployee, isRep] = await Promise.all([
    isAssignedOnly(actor),
    scopedWarehouseIds(actor),
    scopedLocationIds(actor),
    enabled.has("hr") && !permitted("hr.view") ? db.employee.count({ where: { userId: actor.userId, businessId: actor.businessId, status: "ACTIVE" } }).then((c) => c > 0) : false,
    enabled.has("sales-reps") && permitted("distribution.view") && !permitted("distribution.manage") ? activeRep(actor).then((r) => r !== null) : false,
  ]);
  return adminModules.flatMap((module) => {
    if (module.flagged && !enabled.has(module.key)) return [];
    if (assignedOnly && BUSINESS_WIDE_MODULES.has(module.key)) return [];
    if (warehouses && ALL_WAREHOUSES_MODULES.has(module.key)) return [];
    if (locations && NO_LOCATION_MODULES.has(module.key)) return [];
    const entry = moduleEntry(module, permitted, { isEmployee, isRep });
    return entry ? [{ module, href: adminHref({ path: entry.path }), label: entry.label ?? module.label }] : [];
  });
});
