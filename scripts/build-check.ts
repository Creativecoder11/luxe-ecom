/**
 * Production build without any database: `pnpm build:offline`.
 *
 * DATABASE_URL is replaced by an address that refuses connections at once, so no development or production
 * database can be reached. The build is expected to compile and type check, then stop collecting page data for the
 * prerendered shop pages (they are built from the catalog, README "Deployment notes"). This script reports which
 * stage was reached; only a build against a real, isolated database is a full production build (S15.2).
 */
import { spawnSync } from "node:child_process";

const UNREACHABLE = "postgresql://nobody@127.0.0.1:1/unreachable_build_check";
const result = spawnSync("npx", ["next", "build"], {
  env: { ...process.env, DATABASE_URL: UNREACHABLE, DB_POOL_MAX: "1" },
  encoding: "utf8",
  shell: process.platform === "win32",
  maxBuffer: 64 * 1024 * 1024,
});
const out = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
const compiled = /Compiled successfully/.test(out);
const typed = /Finished TypeScript/.test(out);
const pageData = /Failed to collect page data for (\S+)/.exec(out)?.[1];
const unreachable = /DatabaseNotReachable|ECONNREFUSED/.test(out);

console.log(`compiled: ${compiled ? "yes" : "NO"}`);
console.log(`type checked: ${typed ? "yes" : "NO"}`);
if (result.status === 0) console.log("build: completed (no page needed the database)");
else if (pageData && unreachable) console.log(`build: stopped collecting page data for ${pageData} because no database is reachable (expected)`);
else {
  console.log("build: FAILED for another reason; output follows");
  console.log(out.slice(-6000));
}
process.exit(compiled && typed && (result.status === 0 || (pageData !== undefined && unreachable)) ? 0 : 1);
