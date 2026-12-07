import type { AdminModule } from "@/config/modules";

export interface ModuleEntry {
  path: string;
  label?: string;
}

/**
 * Where a staff member enters a module, or null when there is nothing for them in it. Pure.
 * Own records come before management pages only for people who cannot manage the module.
 */
export function moduleEntry(module: AdminModule, permitted: (permission: string) => boolean, self: { isEmployee: boolean; isRep: boolean }): ModuleEntry | null {
  if (module.key === "dashboard") return permitted(module.permission) ? { path: module.path } : { path: module.path, label: "Home" };
  if (module.key === "sales-reps" && self.isRep && permitted(module.permission)) return { path: "sales-reps/me", label: "My sales work" };
  if (permitted(module.permission)) return { path: module.path };
  const entry = module.entryPoints?.find((e) => permitted(e.permission));
  if (entry) return { path: entry.path };
  if (module.key === "hr" && self.isEmployee) return { path: "hr/me", label: "My HR" };
  return null;
}
