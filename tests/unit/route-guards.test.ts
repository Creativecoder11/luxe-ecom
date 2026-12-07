/**
 * Reads the source: every admin page, server action and route handler has to authenticate, and every page of
 * a flagged module has to check its switch. It does not prove that the right permission is checked.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { adminModules } from "@/config/modules";

const APP = path.resolve(__dirname, "../../src/app");
const CONSOLE = path.join(APP, "admin", "(console)");
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const source = (file: string) => readFileSync(file, "utf8");
const short = (file: string) => path.relative(APP, file).split(path.sep).join("/");
const all = files(APP);
const AUTH = /\b(requireStaff|requireModule|getStaffActor)\(/;

describe("admin pages", () => {
  const pages = all.filter((f) => f.startsWith(CONSOLE) && f.endsWith(`${path.sep}page.tsx`));
  it("exist", () => expect(pages.length).toBeGreaterThan(100));
  it.each(pages.map((f) => [short(f), f]))("%s authenticates", (_name, file) => expect(source(file)).toMatch(AUTH));

  const flagged = adminModules.filter((m) => m.flagged && m.path);
  const owned = pages.flatMap((f) => {
    const url = path.relative(CONSOLE, path.dirname(f)).split(path.sep).join("/");
    // The longest matching path owns the page (omnichannel/inbox before omnichannel).
    const owner = flagged.filter((m) => url === m.path || url.startsWith(`${m.path}/`)).sort((a, b) => b.path.length - a.path.length)[0];
    return owner ? [[short(f), f, owner.key] as const] : [];
  });
  it("of flagged modules exist", () => expect(owned.length).toBeGreaterThan(50));
  it.each(owned)("%s checks its module switch", (_name, file, key) => expect(source(file)).toContain(`requireModule("${key}")`));
});

// With Cache Components an empty generateStaticParams fails `next build`, and only there: no list may depend on data alone.
describe("prerendered routes", () => {
  const generated = all.filter((f) => /export (async )?function generateStaticParams/.test(source(f)));
  it("exist", () => expect(generated.length).toBeGreaterThan(5));
  it.each(generated.map((f) => [short(f), f]))("%s never returns an empty list", (_name, file) => expect(source(file)).toMatch(/\.length \? [^\n]+ : \[\{ \w+: \[?"__none__"\]? \}\]/));
});

describe("server actions", () => {
  // Signing in and out and changing the own password are the only actions without a staff session.
  const actions = all.filter((f) => f.startsWith(path.join(APP, "admin")) && /\.tsx?$/.test(f) && /^"use server"/.test(source(f)) && short(f) !== "admin/actions.ts");
  it("exist", () => expect(actions.length).toBeGreaterThan(40));
  it.each(actions.map((f) => [short(f), f]))("%s authenticates in every action", (_name, file) => {
    for (const body of source(file).split(/^export async function /m).slice(1)) expect(body, body.slice(0, 40)).toMatch(AUTH);
  });
});

describe("route handlers", () => {
  const admin = all.filter((f) => f.startsWith(path.join(APP, "admin")) && f.endsWith("route.ts"));
  it.each(admin.map((f) => [short(f), f]))("%s authenticates", (_name, file) => expect(source(file)).toMatch(AUTH));
  it("outside admin are the reviewed public ones", () => {
    expect(all.filter((f) => f.endsWith("route.ts") && !f.startsWith(path.join(APP, "admin"))).map(short).sort()).toEqual([
      "(storefront)/payment/[provider]/return/[ref]/route.ts",
      "api/health/route.ts",
      "api/vitals/route.ts",
      "api/webhooks/courier/[provider]/route.ts",
      "api/webhooks/meta/route.ts",
      "api/webhooks/payment/[provider]/route.ts",
      "api/webhooks/sms/[provider]/inbound/route.ts",
      "api/webhooks/sms/[provider]/route.ts",
      "media/[...key]/route.ts",
    ]);
  });
  it.each(admin.filter((f) => !/export async function GET/.test(source(f))).map((f) => [short(f), f]))("%s checks the origin before it writes", (_name, file) => expect(source(file)).toContain("isSameOrigin("));
});
