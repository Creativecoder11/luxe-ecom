import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { OPENING_SOURCE } from "./posting-rules";
import { dateColumnKey } from "./rules";

/** The opening entry in force (a reversed one no longer counts), or null. */
export async function findOpeningEntry(client: Prisma.TransactionClient, businessId: string) {
  const entry = await client.journalEntry.findFirst({
    where: { businessId, sourceType: OPENING_SOURCE, status: "POSTED", reversedBy: { is: null } },
    orderBy: { createdAt: "desc" },
    select: { id: true, number: true, entryDate: true, postedAt: true },
  });
  return entry ? { ...entry, dateKey: dateColumnKey(entry.entryDate) } : null;
}

/** Documents dated before this day are inside the opening balances and are never posted. */
export async function openingDateKey(client: Prisma.TransactionClient, businessId: string): Promise<string | null> {
  return (await findOpeningEntry(client, businessId))?.dateKey ?? null;
}
