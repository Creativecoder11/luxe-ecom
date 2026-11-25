/**
 * Refuses to seed anything but a local database. Seeds write synthetic data (sample products,
 * a development owner), so pointing DATABASE_URL at a shared or live database by mistake must
 * fail before any query runs. Set ALLOW_REMOTE_SEED=1 to seed a remote database on purpose.
 */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function assertSeedTarget(script: string): void {
  if (process.env.APP_ENV === "production") {
    throw new Error(`Refusing to run ${script}: APP_ENV is production. Use \`pnpm bootstrap:owner\` instead.`);
  }
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new Error(`Refusing to run ${script}: DATABASE_URL is not set.`);

  let host: string;
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    throw new Error(`Refusing to run ${script}: DATABASE_URL is not a valid URL.`);
  }
  if (LOCAL_HOSTS.has(host)) return;

  if (process.env.ALLOW_REMOTE_SEED === "1") {
    console.warn(`ALLOW_REMOTE_SEED=1: running ${script} against remote host ${host}.`);
    return;
  }
  throw new Error(
    `Refusing to run ${script}: DATABASE_URL points to ${host}, not a local database. ` +
      "Point it at localhost, or set ALLOW_REMOTE_SEED=1 if you really mean to seed this database.",
  );
}
