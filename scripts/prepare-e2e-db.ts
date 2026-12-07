/**
 * Prepares the dedicated E2E database: applies migrations, empties all app tables and seeds
 * synthetic data. Refuses any database that is not provably separate from the development one
 * (see tests/support/test-db-guard.ts), before anything connects.
 */
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { assertSafeE2eDatabase } from "../tests/support/test-db-guard";

const url = process.env.E2E_DATABASE_URL;
// Playwright replaces DATABASE_URL for the server under test and passes the original on as DEV_DATABASE_URL.
assertSafeE2eDatabase(url, process.env.DEV_DATABASE_URL ?? process.env.DATABASE_URL);

const env = { ...process.env, DATABASE_URL: url, APP_ENV: "test" };
// The local CLIs run with this Node binary: execFile cannot start pnpm's .cmd shim on Windows.
const { resolve } = createRequire(import.meta.url);
const node = (...args: string[]) => execFileSync(process.execPath, args, { stdio: "inherit", env });

node(resolve("prisma/build/index.js"), "migrate", "deploy");

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
const [row] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
if (!row?.name.endsWith("_e2e")) throw new Error(`Refusing to empty "${row?.name ?? "(unknown)"}": not an *_e2e database.`);
const tables = await prisma.$queryRaw<{ tablename: string }[]>`
  SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
if (tables.length > 0) {
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
}
await prisma.$disconnect();

node(resolve("tsx/cli"), "prisma/seed.ts");
node(resolve("tsx/cli"), "--conditions=react-server", "prisma/seed-catalog.ts");
