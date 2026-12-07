/** Opening balance rules. Pure: figures are read in opening.service.ts. */
import type { CreditEntryKind, LedgerAccountType } from "@/generated/prisma/enums";
import { isDebitNormal, sumBig, type LedgerLine } from "./rules";

/** Wholesale balances before a moment: the ledger posts a credit sale on delivery, so charges of undelivered orders come later. */
export function receivableBefore(entries: readonly { kind: CreditEntryKind; amountMinor: bigint; hasOrder: boolean; deliveredAt: Date | null }[], start: Date): { amountMinor: bigint; leftOut: number } {
  const counted = entries.filter((e) => e.kind === "PAYMENT" || !e.hasOrder || (e.deliveredAt !== null && e.deliveredAt < start));
  return { amountMinor: sumBig(counted.map((e) => e.amountMinor)), leftOut: entries.length - counted.length };
}

/** Stock at the start of a day: units on hand now, less everything that moved since, at the current average cost. */
export function inventoryValue(variants: readonly { onHand: number; movedSince: number; costMinor: number | null }[]): { amountMinor: bigint; uncosted: number; negative: number } {
  let amountMinor = 0n;
  let uncosted = 0;
  let negative = 0;
  for (const v of variants) {
    const units = v.onHand - v.movedSince;
    if (units < 0) negative += 1;
    else if (units > 0 && v.costMinor === null) uncosted += 1;
    else if (units > 0) amountMinor += BigInt(units) * BigInt(v.costMinor ?? 0);
  }
  return { amountMinor, uncosted, negative };
}

export interface OpeningAmount {
  accountId: string;
  type: LedgerAccountType;
  /** In the account's own direction: money owned for assets, money owed for liabilities. */
  amountMinor: bigint;
}

/** Entry lines of the typed balances, with the balancing amount on the opening equity account. */
export function openingLines(amounts: readonly OpeningAmount[], equityAccountId: string): { lines: LedgerLine[]; balancingMinor: bigint } {
  const lines = amounts
    .filter((a) => a.amountMinor !== 0n)
    .map((a): LedgerLine => {
      const debit = isDebitNormal(a.type) ? a.amountMinor : -a.amountMinor;
      return { accountId: a.accountId, debitMinor: debit > 0n ? debit : 0n, creditMinor: debit < 0n ? -debit : 0n };
    });
  const balancingMinor = sumBig(lines.map((l) => l.debitMinor - l.creditMinor));
  if (balancingMinor > 0n) lines.push({ accountId: equityAccountId, debitMinor: 0n, creditMinor: balancingMinor });
  if (balancingMinor < 0n) lines.push({ accountId: equityAccountId, debitMinor: -balancingMinor, creditMinor: 0n });
  return { lines, balancingMinor };
}

/** Once only; a reversed opening entry may be replaced by a new one. */
export function openingSourceId(businessId: string, reversedBefore: number): string {
  return reversedBefore ? `${businessId}/${reversedBefore + 1}` : businessId;
}
