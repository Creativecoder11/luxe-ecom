import { describe, expect, it } from "vitest";
import { adminModules, isKnownShellPath, type AdminModule } from "@/config/modules";
import { moduleEntry } from "@/modules/home/navigation-rules";
import { isPermission, SYSTEM_ROLES } from "@/modules/identity/permissions";

const find = (key: string): AdminModule => adminModules.find((m) => m.key === key)!;
const having = (...permissions: string[]) => (p: string) => permissions.includes(p);
const nobody = { isEmployee: false, isRep: false };

describe("moduleEntry", () => {
  it("shows a home to everyone and the dashboard with reports.view", () => {
    expect(moduleEntry(find("dashboard"), having(), nobody)).toEqual({ path: "", label: "Home" });
    expect(moduleEntry(find("dashboard"), having("reports.view"), nobody)).toEqual({ path: "" });
  });

  it("denies a module without any of its permissions", () => {
    expect(moduleEntry(find("orders"), having(), nobody)).toBeNull();
    expect(moduleEntry(find("hr"), having("orders.view"), nobody)).toBeNull();
    expect(moduleEntry(find("approvals"), having("orders.view"), nobody)).toBeNull();
  });

  it("opens HR on the page the role can use", () => {
    expect(moduleEntry(find("hr"), having("hr.view", "hr.approve"), { isEmployee: true, isRep: false })).toEqual({ path: "hr" });
    expect(moduleEntry(find("hr"), having("hr.approve"), nobody)).toEqual({ path: "hr/leave" });
    expect(moduleEntry(find("hr"), having(), { isEmployee: true, isRep: false })).toEqual({ path: "hr/me", label: "My HR" });
  });

  it("opens approvals for people who may only decide or request", () => {
    expect(moduleEntry(find("approvals"), having("approvals.decide"), nobody)).toEqual({ path: "approvals" });
    expect(moduleEntry(find("approvals"), having("approvals.request"), nobody)).toEqual({ path: "approvals" });
    expect(moduleEntry(find("approvals"), having("approvals.manage"), nobody)).toEqual({ path: "approvals/chains" });
  });

  it("sends a sales rep to their own page", () => {
    expect(moduleEntry(find("sales-reps"), having("distribution.view"), { isEmployee: false, isRep: true })).toEqual({ path: "sales-reps/me", label: "My sales work" });
    expect(moduleEntry(find("sales-reps"), having("distribution.view"), nobody)).toEqual({ path: "sales-reps" });
    expect(moduleEntry(find("sales-reps"), having(), { isEmployee: false, isRep: true })).toBeNull();
  });

  it("only uses real permissions and known paths", () => {
    for (const m of adminModules) {
      for (const e of m.entryPoints ?? []) {
        expect(isPermission(e.permission), `${m.key} ${e.permission}`).toBe(true);
        expect(isKnownShellPath(`/admin/${e.path}`), e.path).toBe(true);
      }
    }
  });

  it("gives every built-in role at least one module besides home", () => {
    for (const role of SYSTEM_ROLES) {
      const modules = adminModules.filter((m) => m.key !== "dashboard" && moduleEntry(m, (p) => (role.permissions as readonly string[]).includes(p), nobody) !== null);
      expect(modules.length, role.key).toBeGreaterThan(0);
    }
  });
});
