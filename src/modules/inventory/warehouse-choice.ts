import "server-only";
import { db } from "@/lib/db/client";
import { DomainError, ValidationError } from "@/lib/errors";
import { isModuleEnabled } from "@/modules/features/flags";
import type { StaffActor } from "@/modules/identity/actor";
import { scopedWarehouseIds } from "@/modules/identity/scope";

export interface WarehouseOption {
  id: string;
  name: string;
  isDefault: boolean;
}

/**
 * Active warehouses the actor can work in: theirs when they are limited, all of them while the Transfers
 * module is on, otherwise only the main one (single-warehouse operation, D-014).
 */
export async function usableWarehouses(actor: StaffActor): Promise<WarehouseOption[]> {
  const [scoped, multi] = await Promise.all([scopedWarehouseIds(actor), isModuleEnabled(actor.businessId, "transfers")]);
  return db.warehouse.findMany({
    where: { businessId: actor.businessId, isActive: true, ...(scoped ? { id: { in: scoped } } : multi ? {} : { isDefault: true }) },
    orderBy: [{ isDefault: "desc" }, { name: "asc" }],
    select: { id: true, name: true, isDefault: true },
  });
}

/** The requested warehouse when the actor can use it, or their first one (the main one, unless they are limited to others). */
export async function chooseWarehouse(actor: StaffActor, requested?: string): Promise<WarehouseOption> {
  const options = await usableWarehouses(actor);
  if (requested) {
    const found = options.find((w) => w.id === requested);
    if (!found) throw new ValidationError("Choose one of your warehouses.", { warehouseId: "Choose one of your warehouses" });
    return found;
  }
  if (!options[0]) throw new DomainError("Your account has no active warehouse.", "OUT_OF_SCOPE");
  return options[0];
}
