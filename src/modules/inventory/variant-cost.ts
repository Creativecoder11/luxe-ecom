import type { Prisma } from "@/generated/prisma/client";
import { NotFoundError } from "@/lib/errors";

type Tx = Prisma.TransactionClient;

/**
 * Locks a variant's cost for the rest of the transaction and returns it with the units on hand in all
 * warehouses: the cost is kept per variant, so an average has to count all of its stock. Call it after
 * the stock movements of the same variant (balance first, then variant, as goods receipt does).
 */
export async function lockVariantCost(tx: Tx, businessId: string, variantId: string): Promise<{ costMinor: number | null; onHand: number }> {
  const [row] = await tx.$queryRaw<{ costMinor: number | null }[]>`
    SELECT "costMinor" FROM "product_variants" WHERE "id" = ${variantId} AND "businessId" = ${businessId} FOR NO KEY UPDATE`;
  if (!row) throw new NotFoundError("Product variant");
  const stock = await tx.stockBalance.aggregate({ where: { variantId, warehouse: { businessId } }, _sum: { onHand: true } });
  return { costMinor: row.costMinor, onHand: stock._sum.onHand ?? 0 };
}
