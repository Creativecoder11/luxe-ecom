import "server-only";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { db } from "./client";

/**
 * Tables of a migration that is written but not applied yet do not exist (P2021). Reads that existing
 * pages make from such tables use a fallback, so the page keeps working; every other error is thrown.
 *
 * The query receives the root client, never a transaction client: inside a transaction PostgreSQL
 * aborts everything after a failed statement, so a fallback there would be wrong.
 */
export async function orIfTableMissing<T>(query: (client: PrismaClient) => Promise<T>, fallback: T): Promise<T> {
  try {
    return await query(db);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2021") return fallback;
    throw error;
  }
}
