import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@/generated/prisma/client";
import { env } from "@/lib/env";

const globalForDb = globalThis as unknown as { __ucpDb?: PrismaClient; __ucpDbSchema?: string };

/**
 * Fingerprint of the generated client's data model (model names + scalar fields). A client cached
 * on globalThis by a long-running `next dev` must not outlive `prisma generate`: a client built from
 * the previous schema has no delegates for new models (`db.shipment` undefined → "Cannot read
 * properties of undefined (reading 'findMany')", Gate 6 incident 2026-11-26).
 */
const SCHEMA_FINGERPRINT = [
  Object.values(Prisma.ModelName).join(","),
  ...Object.entries(Prisma)
    .filter(([key]) => key.endsWith("ScalarFieldEnum"))
    .map(([key, value]) => `${key}:${Object.values(value as Record<string, string>).join(",")}`)
    .sort(),
].join("|");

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

/**
 * Single PrismaClient per process (reused across dev hot reloads while the generated schema is the
 * same; replaced, and the stale pool closed, after `prisma generate`). Only module services may import this.
 */
const cached = globalForDb.__ucpDb && globalForDb.__ucpDbSchema === SCHEMA_FINGERPRINT ? globalForDb.__ucpDb : undefined;
if (globalForDb.__ucpDb && !cached) void globalForDb.__ucpDb.$disconnect().catch(() => undefined);
export const db: PrismaClient = cached ?? createClient();

globalForDb.__ucpDb = db;
globalForDb.__ucpDbSchema = SCHEMA_FINGERPRINT;


/**
 * Interactive-transaction budget for multi-step business writes (checkout, goods receipt,
 * product saves). Prisma's 5 s default is too tight when the server is under load; failing a
 * customer's order because the box was busy is worse than waiting a little longer.
 */
export const HEAVY_TRANSACTION = { maxWait: 10_000, timeout: 20_000 } as const;
