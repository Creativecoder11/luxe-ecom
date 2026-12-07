/**
 * READ-ONLY check of the integration-test database before anything is migrated or emptied there.
 * Run only with the owner's approval:   pnpm exec tsx scripts/verify-test-db.ts
 *
 * - Uses TEST_DATABASE_URL only, after the same isolation guard as the test suite (tests/support/test-db-guard.ts).
 *   It never reads or falls back to DATABASE_URL for a connection; DATABASE_URL is only compared against.
 * - One connection, one transaction opened READ ONLY (the server confirms it), rolled back at the end. Table
 *   sizes come from the catalogue; only eight key tables are counted exactly. No statement writes.
 * - Prints no user name, password, host or project ref.
 * - TLS is required and verified: the server certificate must chain to the CA in TEST_DATABASE_CA_FILE (default
 *   certs/supabase-test-ca.crt; download it from the test project's dashboard, Database settings, SSL
 *   configuration) and name the host. There is no fallback to an unencrypted or unverified connection. The
 *   URL's TLS parameters (sslmode, sslrootcert, ...) are refused rather than merged, because node-postgres lets
 *   them override the settings below; the connection is built from the URL's parts, not the URL itself.
 * - Gives up after 10 s connecting and 20 s per query, so it cannot hang.
 *
 * It answers: is this the expected `*_test` database, which migrations are applied, and does it hold data
 * that would be lost when the suite empties it (rows in business tables)?
 */
import "dotenv/config";
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { TLSSocket } from "node:tls";
import pg from "pg";
import { assertSafeTestDatabase, databaseName } from "../tests/support/test-db-guard";

const CONNECT_TIMEOUT_MS = 10_000;
const QUERY_TIMEOUT_MS = 20_000;
/** Connection-string parameters through which node-postgres would change or switch off TLS. */
const TLS_PARAMS = ["ssl", "sslmode", "sslcert", "sslkey", "sslrootcert", "sslnegotiation", "uselibpqcompat"];

const target = assertSafeTestDatabase(process.env.TEST_DATABASE_URL, process.env.DATABASE_URL);

/** The CA that must have signed the server certificate; refuses anything that is not a current CA certificate. */
function loadCa(): { pem: string; subject: string; fingerprint: string; validTo: string } {
  const path = resolve(process.env.TEST_DATABASE_CA_FILE || "certs/supabase-test-ca.crt");
  if (!existsSync(path)) throw new Error("The CA certificate file was not found. Set TEST_DATABASE_CA_FILE or save it as certs/supabase-test-ca.crt.");
  const pem = readFileSync(path, "utf8");
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(pem);
  } catch {
    throw new Error("The CA certificate file is not a PEM certificate.");
  }
  if (!cert.ca) throw new Error("The CA certificate file holds a certificate that is not a CA.");
  const now = Date.now();
  if (Date.parse(cert.validFrom) > now || Date.parse(cert.validTo) < now) throw new Error("The CA certificate is not valid today.");
  return { pem, subject: cert.subject.replace(/\n/g, ", "), fingerprint: cert.fingerprint256, validTo: cert.validTo };
}

function clientConfig(ca: string): pg.ClientConfig {
  const refused = TLS_PARAMS.filter((p) => target.searchParams.has(p));
  if (refused.length) throw new Error(`The TEST_DATABASE_URL has TLS parameters (${refused.join(", ")}). Remove them; TLS is set by this script.`);
  const host = target.hostname;
  return {
    host,
    port: Number(target.port || 5432),
    user: decodeURIComponent(target.username),
    password: decodeURIComponent(target.password),
    database: databaseName(target),
    // Only this CA is trusted (Node's default roots are replaced), the chain must verify, and the certificate
    // must name the host (Node's default identity check). No rejectUnauthorized: false anywhere.
    ssl: { ca, rejectUnauthorized: true, servername: host },
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
    statement_timeout: 15_000,
  };
}

async function main() {
  const ca = loadCa();
  const client = new pg.Client(clientConfig(ca.pem));
  await client.connect();
  try {
    // Confirms on the client side that this connection really is TLS with a verified certificate.
    const socket = (client as unknown as { connection?: { stream?: Partial<TLSSocket> } }).connection?.stream;
    if (!socket?.encrypted || socket.authorized !== true) throw new Error("The connection is not TLS with a verified certificate. Stopping.");
    const tlsProtocol = socket.getProtocol?.() ?? "unknown";

    await client.query("BEGIN READ ONLY");
    const one = async <T extends object>(sql: string) => (await client.query<T>(sql)).rows;
    const [identity] = await one<{ db: string; version: string; readOnly: string }>("SELECT current_database() AS db, current_setting('server_version') AS version, current_setting('transaction_read_only') AS \"readOnly\"");
    if (identity?.db !== databaseName(target)) throw new Error("The server reports a different database than TEST_DATABASE_URL names. Stopping.");
    if (identity.readOnly !== "on") throw new Error("The transaction is not read-only. Stopping.");
    // A failed statement would abort the whole transaction, so tables that may not exist yet (a fresh database)
    // are looked up first instead of being queried and caught.
    const exists = async (table: string) => (await one<{ found: boolean }>(`SELECT to_regclass('public.${table}') IS NOT NULL AS found`))[0]?.found === true;
    const migrations = (await exists("_prisma_migrations"))
      ? await one<{ name: string; finished: boolean; rolledBack: boolean }>(
          "SELECT migration_name AS name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS \"rolledBack\" FROM _prisma_migrations ORDER BY started_at",
        )
      : [];
    // Sizes come from the catalogue (no scan). reltuples is -1 for a table never analysed, so it is shown as
    // "unknown" rather than 0, and the on-disk size is printed beside it.
    const tables = await one<{ table: string; rows: string; bytes: string; size: string }>(
      `SELECT c.relname AS table, CASE WHEN c.reltuples < 0 THEN 'unknown' ELSE c.reltuples::bigint::text END AS rows,
              pg_total_relation_size(c.oid)::text AS bytes, pg_size_pretty(pg_total_relation_size(c.oid)) AS size
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY pg_total_relation_size(c.oid) DESC`,
    );
    // Exact counts for the tables whose rows would matter if lost (small on a test database; read only).
    const KEY_TABLES = ["businesses", "users", "staff_members", "customers", "products", "orders", "payments", "audit_logs"];
    const counts: Record<string, string> = {};
    for (const table of KEY_TABLES) counts[table] = (await exists(table)) ? ((await one<{ count: string }>(`SELECT count(*)::text AS count FROM "${table}"`))[0]?.count ?? "?") : "(no table)";
    const totalBytes = tables.reduce((sum, t) => sum + BigInt(t.bytes), BigInt(0));

    console.log(JSON.stringify({ database: identity.db, serverVersion: identity.version, readOnly: identity.readOnly, tls: { protocol: tlsProtocol, verified: true, ca: ca.subject, caSha256: ca.fingerprint, caValidTo: ca.validTo } }, null, 2));
    const unfinished = migrations.filter((m) => !m.finished && !m.rolledBack).map((m) => m.name);
    console.log(`migrations applied: ${migrations.filter((m) => m.finished).length}; unfinished (would block migrate deploy): ${unfinished.join(", ") || "none"}`);
    for (const m of migrations) console.log(`  ${m.finished ? "✓" : m.rolledBack ? "↺" : "✗"} ${m.name}`);
    console.log(`public tables: ${tables.length}; total size: ${totalBytes.toString()} bytes`);
    console.log("exact rows in key tables:");
    for (const [table, count] of Object.entries(counts)) console.log(`  ${table}: ${count}`);
    console.log("largest tables (estimated rows, size on disk):");
    for (const t of tables.slice(0, 15)) console.log(`  ${t.table}: ${t.rows} rows, ${t.size}`);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end();
  }
}

main().catch((error: unknown) => {
  // Driver and TLS errors can echo connection details (user, host); only the class and a code are shown.
  const e = error as { name?: string; code?: string; message?: string };
  const timedOut = !e.message?.startsWith("The ") && /timeout/i.test(e.message ?? "");
  console.error(`verify-test-db failed: ${e.name ?? "Error"}${e.code ? ` (${e.code})` : ""}${e.message?.startsWith("The ") ? `: ${e.message}` : ""}${timedOut ? ": timed out" : ""}`);
  process.exit(1);
});
