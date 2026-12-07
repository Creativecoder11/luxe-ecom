import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/** S15.1: every route handler has a row in docs/API.md, and every row names a route that exists. */
const ROOT = join(import.meta.dirname, "..", "..");
const APP = join(ROOT, "src", "app");
const doc = readFileSync(join(ROOT, "docs", "API.md"), "utf8");

/** src/app/admin/(console)/orders/export/route.ts → /admin/orders/export (route groups dropped). */
function routeOf(file: string): string {
  const parts = relative(APP, file).split(sep).slice(0, -1).filter((p) => !(p.startsWith("(") && p.endsWith(")")));
  return `/${parts.join("/")}`;
}

const handlers = (readdirSync(APP, { recursive: true, withFileTypes: true }) as import("node:fs").Dirent[])
  .filter((d) => d.isFile() && d.name === "route.ts")
  .map((d) => routeOf(join(d.parentPath, d.name)))
  .sort();

/** Paths in the doc's table cells: `GET /x`, `POST /x?query=`. */
const documented = [...doc.matchAll(/`(?:(?:GET|POST)(?:`, `(?:GET|POST))? )(\/[^`?\s]*)/g)].map((m) => m[1]!);

describe("API contracts", () => {
  it("finds the route handlers", () => {
    expect(handlers.length).toBeGreaterThan(20);
  });
  it.each(handlers)("documents %s", (route) => {
    expect(documented).toContain(route);
  });
  it("documents nothing that does not exist", () => {
    expect(documented.filter((d) => !handlers.includes(d))).toEqual([]);
  });
});
