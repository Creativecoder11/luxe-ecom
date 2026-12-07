import "server-only";
import { notFound } from "next/navigation";
import type { StaffActor } from "@/modules/identity/actor";
import { isAssignedOnly, scopedLocationIds, scopedWarehouseIds } from "@/modules/identity/scope";
import { requireStaff } from "@/modules/identity/session";
import { isModuleEnabled } from "./flags";
import { ALL_WAREHOUSES_MODULES, BUSINESS_WIDE_MODULES, NO_LOCATION_MODULES } from "./rules";

/**
 * First line of every page of a flagged module: signed-in staff, and the module switched on
 * (otherwise 404, for owners too). The page still checks its own permission.
 */
export async function requireModule(key: string): Promise<StaffActor> {
  const actor = await requireStaff();
  if (!(await isModuleEnabled(actor.businessId, key))) notFound();
  // These cannot be limited to assigned records or to a warehouse, so limited staff do not get them (services refuse too).
  if (BUSINESS_WIDE_MODULES.has(key) && (await isAssignedOnly(actor))) notFound();
  if (ALL_WAREHOUSES_MODULES.has(key) && (await scopedWarehouseIds(actor))) notFound();
  if (NO_LOCATION_MODULES.has(key) && (await scopedLocationIds(actor))) notFound();
  return actor;
}

/** Pages of records that belong to no retail location (purchases, COD statements): 404 for location-limited staff (D-077). */
export async function requireNoLocationLimit(actor: StaffActor): Promise<void> {
  if (await scopedLocationIds(actor)) notFound();
}
