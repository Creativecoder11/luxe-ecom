/**
 * Applies migrations to the integration-test database. Refuses to touch any database
 * that is not provably separate from DATABASE_URL (see tests/support/test-db-guard.ts).
 * Only `prisma migrate deploy` runs here: never reset, never db push, never migrate dev.
 */
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { assertSafeTestDatabase, databaseName } from "../tests/support/test-db-guard";

const testUrl = process.env.TEST_DATABASE_URL;
const target = assertSafeTestDatabase(testUrl, process.env.DATABASE_URL);
console.log(`Applying migrations to test database "${databaseName(target)}" on ${target.hostname}`);

// Run the local Prisma CLI with this Node binary (no pnpm/npx or shell needed). The child only
// sees the test URL as DATABASE_URL; prisma.config.ts loads .env without overriding it.
const prismaCli = createRequire(import.meta.url).resolve("prisma/build/index.js");
execFileSync(process.execPath, [prismaCli, "migrate", "deploy"], {
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: testUrl },
});
