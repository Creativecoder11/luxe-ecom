import "server-only";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { LEDGER_POLICIES, POLICIES, type LedgerPolicyKey } from "@/modules/policies/rules";
import type { AccountMap } from "./posting-rules";
import { businessDateKey } from "./rules";

/**
 * Automatic posting by owner policy (P13.6, D-073). A ledger policy names one debit and one credit account chosen
 * by the accountant; it runs only after it was validated and the owner switched it on, and only from its start day.
 * Off, or before the migration, nothing is found and nothing is posted: manual journals stay available.
 */
export interface LedgerPolicyAccounts {
  effectiveFrom: string;
  debitAccountId: string;
  creditAccountId: string;
}

export type ActiveLedgerPolicies = ReadonlyMap<LedgerPolicyKey, LedgerPolicyAccounts>;

/** Read outside any transaction: a missing table must not abort one. */
export async function activeLedgerPolicies(businessId: string): Promise<ActiveLedgerPolicies> {
  const rows = await orIfTableMissing((client) => client.businessPolicy.findMany({ where: { businessId, enabled: true, key: { in: Object.keys(LEDGER_POLICIES) } }, select: { key: true, config: true } }), []);
  const today = businessDateKey(new Date());
  const active = new Map<LedgerPolicyKey, LedgerPolicyAccounts>();
  for (const row of rows) {
    const definition = POLICIES[row.key as LedgerPolicyKey];
    // Courier charges have no posting of their own (they are posted with COD statements): never active here.
    if (!definition || definition.pending) continue;
    const parsed = definition.schema.safeParse(row.config);
    if (!parsed.success) continue;
    const config = parsed.data as unknown as LedgerPolicyAccounts;
    if (config.effectiveFrom <= today) active.set(row.key as LedgerPolicyKey, config);
  }
  return active;
}

/** Map key of a policy account, used by the posting builders. */
export const policyAccountKey = (policy: LedgerPolicyKey, side: "debit" | "credit") => `${policy}:${side}`;

/** The account map plus the accounts of active ledger policies (with their current active state). */
export async function withPolicyAccounts(map: AccountMap, policies: ActiveLedgerPolicies, client: Pick<typeof db, "accountingAccount"> = db): Promise<AccountMap> {
  if (policies.size === 0) return map;
  const ids = [...policies.values()].flatMap((p) => [p.debitAccountId, p.creditAccountId]);
  const accounts = await client.accountingAccount.findMany({ where: { id: { in: ids } }, select: { id: true, isActive: true } });
  const isActive = (id: string) => accounts.find((a) => a.id === id)?.isActive ?? false;
  const merged = new Map(map);
  for (const [key, p] of policies) {
    merged.set(policyAccountKey(key, "debit"), { accountId: p.debitAccountId, isActive: isActive(p.debitAccountId) });
    merged.set(policyAccountKey(key, "credit"), { accountId: p.creditAccountId, isActive: isActive(p.creditAccountId) });
  }
  return merged;
}
