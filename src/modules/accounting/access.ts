import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertBusinessWide, assertNotLocationLimited } from "@/modules/finance/scope";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import type { Permission } from "@/modules/identity/permissions";

/** Every accounting service function starts here: permission first, then the module flag, then record scope (the ledger is business-wide). */
export async function assertAccounting(actor: StaffActor, permission: Permission): Promise<void> {
  assertCan(actor, permission);
  await assertModuleEnabled(actor.businessId, "accounts");
  await assertBusinessWide(actor);
  await assertNotLocationLimited(actor);
}

/** Serializes chart and period changes of one business (tree cycles, overlapping periods). Held until commit. */
export async function lockLedgerSetup(tx: Prisma.TransactionClient, businessId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ledger-setup:${businessId}`}))`;
}
