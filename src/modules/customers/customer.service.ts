import type { Prisma } from "@/generated/prisma/client";

type Tx = Prisma.TransactionClient;

/**
 * Resolves the customer record for an order. One customer per normalized mobile number per business
 * (staff-side dedup, FR-CRM-01). A signed-in user's own customer record is used when it exists.
 *
 * Security: an account is never linked to an existing guest customer just because the phone matches
 * (phones are not verified until SMS OTP exists), otherwise anyone could claim someone else's order
 * history. Customer-facing order lists therefore use Order.placedByUserId, not the phone.
 */
export async function resolveOrderCustomer(
  tx: Tx,
  businessId: string,
  input: { name: string; phoneE164: string; email: string | null; userId: string | null },
): Promise<{ id: string }> {
  let linkUserId = input.userId;
  if (input.userId) {
    const own = await tx.customer.findUnique({ where: { userId: input.userId }, select: { id: true, businessId: true } });
    if (own?.businessId === businessId) return { id: own.id };
    // A login is linked to one customer record only. If that is another business's, it is neither used nor moved.
    if (own) linkUserId = null;
  }
  const byPhone = await tx.customer.findUnique({ where: { businessId_phoneE164: { businessId, phoneE164: input.phoneE164 } }, select: { id: true, userId: true } });
  if (byPhone) return { id: byPhone.id };
  // Race-safe create: two simultaneous first orders for one phone must share one customer. A plain
  // create would fail the second with a unique violation (P2002); INSERT … ON CONFLICT DO NOTHING
  // waits for the other transaction, then the lookup below sees its committed row.
  await tx.customer.createMany({
    data: [{ businessId, name: input.name, phoneE164: input.phoneE164, email: input.email, userId: linkUserId }],
    skipDuplicates: true,
  });
  const created = await tx.customer.findUnique({ where: { businessId_phoneE164: { businessId, phoneE164: input.phoneE164 } }, select: { id: true } });
  if (created) return created;
  // Only reachable when the conflict was on userId (the same account checking out twice at once).
  if (!linkUserId) throw new Error("Customer insert was skipped but no customer exists for this phone");
  return tx.customer.findFirstOrThrow({ where: { userId: linkUserId, businessId }, select: { id: true } });
}
