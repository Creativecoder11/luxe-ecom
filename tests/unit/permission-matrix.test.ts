/**
 * The permission matrix in docs/ARCHITECTURE.md §6 and the roles the server seeds must say the same, and every
 * permission of the catalog must be checked by server code. It does not prove that each check is in the right place.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_PERMISSIONS, OWNER_ROLE_KEY, SYSTEM_ROLES } from "@/modules/identity/permissions";

const ROOT = path.resolve(__dirname, "../..");
const architecture = readFileSync(path.join(ROOT, "docs/ARCHITECTURE.md"), "utf8");
const section = architecture.slice(architecture.indexOf("### Enforced system roles"), architecture.indexOf("### Where the draft and the code differ"));
/** Rows "| `role_key` | `a.b`, `c.d` |" or "| `role_key` | all except `a.b` |". */
const documented = new Map([...section.matchAll(/^\| `([a-z_]+)` \| (.+) \|$/gm)].map(([, key, cell]) => {
  const named = [...cell!.matchAll(/`([a-z]+\.[a-z]+)`/g)].map((m) => m[1]!);
  return [key!, cell!.startsWith("all") ? ALL_PERMISSIONS.filter((p) => !named.includes(p)) : named] as const;
}));

describe("permission matrix", () => {
  it("documents every built-in role and no other", () => {
    expect([...documented.keys()].sort()).toEqual(SYSTEM_ROLES.map((r) => r.key).sort());
  });
  it.each(SYSTEM_ROLES.map((r) => [r.key, r.permissions] as const))("%s: the document equals the code", (key, permissions) => {
    expect([...documented.get(key)!].sort()).toEqual([...permissions].sort());
  });
  it("only the owner manages roles and exports the audit log", () => {
    for (const p of ["roles.manage", "audit.export"] as const) expect(SYSTEM_ROLES.filter((r) => r.permissions.includes(p)).map((r) => r.key)).toEqual([OWNER_ROLE_KEY]);
  });
  it("only the owner and store admin hold staff, settings and approval permissions", () => {
    const sensitive = ALL_PERMISSIONS.filter((p) => /^(staff|settings|approvals|audit)\./.test(p));
    expect(sensitive.length).toBeGreaterThan(8);
    for (const role of SYSTEM_ROLES.filter((r) => ![OWNER_ROLE_KEY, "store_admin"].includes(r.key))) expect(role.permissions.filter((p) => sensitive.includes(p)), role.key).toEqual([]);
  });
});

describe("enforcement", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  // Services only: a page that hides a button does not protect anything.
  const services = files(path.join(ROOT, "src/modules")).filter((f) => f.endsWith(".ts") && !f.endsWith(`identity${path.sep}permissions.ts`)).map((f) => readFileSync(f, "utf8")).join("\n");
  it.each([...ALL_PERMISSIONS])("%s is checked by a service", (p) => {
    expect(services).toContain(`"${p}"`);
  });
});
