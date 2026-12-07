import "server-only";
import { DomainError } from "@/lib/errors";
import type { StaffActor } from "@/modules/identity/actor";
import { isAssignedOnly, scopedLocationIds, scopedWarehouseIds } from "@/modules/identity/scope";

/** Expenses, supplier purchases and courier statements belong to no order, so they cannot be limited to assigned records. */
export const BUSINESS_WIDE_HIDDEN = "Your assigned records only. Business-wide finance figures are hidden because they cannot be limited to your records.";

export async function assertBusinessWide(actor: StaffActor): Promise<void> {
  if (await isAssignedOnly(actor)) throw new DomainError(BUSINESS_WIDE_HIDDEN, "OUT_OF_SCOPE");
}

/**
 * S5.4 (D-077): purchases, COD statements, the ledger, supplier bills and import/export carry no retail location,
 * so staff limited to some locations cannot use them at all.
 */
export async function assertNotLocationLimited(actor: StaffActor): Promise<void> {
  if (await scopedLocationIds(actor)) throw new DomainError("Your account is limited to some retail locations, and these records belong to no location.", "OUT_OF_SCOPE");
}

/** For records of the whole business that cannot be split by warehouse or location either: supplier bills, import/export. */
export async function assertWholeBusiness(actor: StaffActor): Promise<void> {
  await assertBusinessWide(actor);
  if (await scopedWarehouseIds(actor)) throw new DomainError("Your account is limited to some warehouses, and these records cannot be split by warehouse.", "OUT_OF_SCOPE");
  await assertNotLocationLimited(actor);
}
