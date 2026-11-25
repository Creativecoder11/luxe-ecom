import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { env } from "@/lib/env";

const globalForDb = globalThis as unknown as { __ucpDb?: PrismaClient };

/**
 * `next build` prerenders in several worker processes, each with its own pool. Poolers such as
 * Supabase session mode cap total clients (e.g. 15), so keep each build worker's pool small.
 */
const isBuild = process.env.NEXT_PHASE === "phase-production-build";

function createClient(): PrismaClient {
  const { DATABASE_URL, DB_POOL_MAX } = env();
  const adapter = new PrismaPg({
    connectionString: DATABASE_URL,
    max: DB_POOL_MAX ?? (isBuild ? 3 : 10),
    // Wait for a free connection rather than failing instantly when the pool is busy.
    connectionTimeoutMillis: 30_000,
  });
  return new PrismaClient({ adapter });
}

/** Single PrismaClient per process (reused across dev hot reloads). Only module services may import this. */
export const db: PrismaClient = globalForDb.__ucpDb ?? createClient();

globalForDb.__ucpDb = db;


/**
 * Interactive-transaction budget for multi-step business writes (checkout, goods receipt,
 * product saves). Prisma's 5 s default is too tight when the server is under load; failing a
 * customer's order because the box was busy is worse than waiting a little longer.
 */
export const HEAVY_TRANSACTION = { maxWait: 10_000, timeout: 20_000 } as const;
