import { describe, expect, it } from "vitest";
import { isPermission } from "@/modules/identity/permissions";
import { accountSections, adminHref, adminModules, isKnownShellPath, isNavigable } from "@/config/modules";

describe("module registry", () => {
  it("has unique keys and paths", () => {
    const keys = adminModules.map((m) => m.key);
    const paths = adminModules.map((m) => m.path);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(paths).size).toBe(paths.length);
    expect(new Set(accountSections.map((s) => s.href)).size).toBe(accountSections.length);
  });

  it("never exposes unbuilt Release 2/3 modules as navigable (PRD §18)", () => {
    for (const m of adminModules.filter((mod) => mod.release > 1)) {
      if (m.status === "planned") expect(isNavigable(m), m.key).toBe(false);
    }
  });

  it("only claims modules that are genuinely implemented", () => {
    // Update this list deliberately when a module is implemented and covered by tests.
    const claimed = adminModules.filter((m) => m.status === "implemented" || m.status === "tested");
    expect(claimed.map((m) => m.key).sort()).toEqual(["attributes", "audit-logs", "brands", "categories", "confirmations", "coupons", "crm", "inventory", "invoices", "leads", "omnichannel", "orders", "payments", "products", "purchasing", "returns", "staff", "support", "tasks"]);
  });

  it("flags every Release 2/3 module, so it is off until switched on (D-057)", () => {
    for (const m of adminModules.filter((mod) => mod.release > 1)) expect(m.flagged, m.key).toBe(true);
  });

  it("guards every module with a real permission", () => {
    for (const m of adminModules) expect(isPermission(m.permission), m.key).toBe(true);
  });

  it("builds admin hrefs", () => {
    expect(adminHref({ path: "" })).toBe("/admin");
    expect(adminHref({ path: "catalog/products" })).toBe("/admin/catalog/products");
  });
});

describe("isKnownShellPath", () => {
  it.each(["/admin", "/admin/", "/admin/orders", "/admin/login", "/admin/staff/roles/abc", "/admin/catalog/products", "/admin/catalog/products/import", "/admin/catalog/products/abc123", "/account", "/account/orders", "/account/orders/ORD-261012-0001", "/admin/returns/123", "/admin/orders/new", "/admin/invoices/abc", "/account/returns", "/admin/crm/customers/abc", "/admin/crm/leads", "/admin/crm/tasks", "/admin/support/abc", "/admin/support/calls", "/admin/orders/confirmations", "/account/support", "/account/support/TKT-000001", "/shop"])(
    "allows %s",
    (path) => expect(isKnownShellPath(path)).toBe(true),
  );

  it.each(["/admin/nope", "/admin/supply-chain", "/admin/returnsx", "/admin/catalog", "/admin/catalog/brandsx", "/account/nope", "/admin/crm", "/admin/crm/nope"])(
    "rejects %s",
    (path) => expect(isKnownShellPath(path)).toBe(false),
  );
});
