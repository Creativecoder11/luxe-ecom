/**
 * Safety check shared by every entry point that can write to the integration-test database
 * (scripts/prepare-test-db.ts, tests/support/integration-setup.ts, resetDatabase()).
 *
 * Integration tests TRUNCATE every table, so the test database must be provably separate
 * from the development database. Refuses unless ALL of these hold:
 *  - TEST_DATABASE_URL and DATABASE_URL are both set and parse as postgres URLs;
 *  - the test database name ends with "_test" (the dev database is never named that way);
 *  - host + port + database name differ from DATABASE_URL;
 *  - for Supabase URLs, the project refs differ (separate projects, not just separate databases).
 * Error messages never include passwords or full URLs.
 */

function parse(name: string, raw: string | undefined): URL {
  if (!raw) throw new Error(`${name} is not set (see .env.example).`);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} is not a valid URL.`);
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") throw new Error(`${name} must be a postgres:// URL.`);
  return url;
}

/** Supabase project ref from a pooler user ("postgres.<ref>") or a direct host ("db.<ref>.supabase.co"). */
export function supabaseProjectRef(url: URL): string | null {
  const fromUser = decodeURIComponent(url.username).split(".")[1];
  if (fromUser && url.hostname.endsWith(".supabase.com")) return fromUser;
  return url.hostname.match(/^db\.([^.]+)\.supabase\.co$/)?.[1] ?? null;
}

export const databaseName = (url: URL) => decodeURIComponent(url.pathname.replace(/^\//, ""));

function assertIsolated(name: string, suffix: "_test" | "_e2e", raw: string | undefined, devRaw: string | undefined): URL {
  const test = parse(name, raw);
  const dev = parse("DATABASE_URL", devRaw);
  if (raw === devRaw) throw new Error(`${name} must differ from DATABASE_URL.`);

  const testDb = databaseName(test);
  if (!testDb.endsWith(suffix)) throw new Error(`Refusing test database "${testDb}": its name must end with "${suffix}".`);

  const sameServer = test.hostname === dev.hostname && (test.port || "5432") === (dev.port || "5432");
  if (sameServer && testDb === databaseName(dev)) throw new Error(`${name} points at the same database as DATABASE_URL.`);

  const testRef = supabaseProjectRef(test);
  const devRef = supabaseProjectRef(dev);
  if (testRef && devRef && testRef === devRef) {
    throw new Error(`${name} is in the same Supabase project as DATABASE_URL; use a separate project for tests.`);
  }
  return test;
}

export function assertSafeTestDatabase(testRaw: string | undefined, devRaw: string | undefined): URL {
  return assertIsolated("TEST_DATABASE_URL", "_test", testRaw, devRaw);
}

/** The browser-test database is emptied on every run too (scripts/prepare-e2e-db.ts). */
export function assertSafeE2eDatabase(e2eRaw: string | undefined, devRaw: string | undefined): URL {
  return assertIsolated("E2E_DATABASE_URL", "_e2e", e2eRaw, devRaw);
}
