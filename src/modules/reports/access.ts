import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import type { Permission } from "@/modules/identity/permissions";
import { REPORT_KEYS, reportDefinition, type ReportKey } from "./report-definitions";

/** reports.view plus the view permission of the module the figures come from. */
export function missingReportPermission(actor: StaffActor, key: ReportKey): Permission | null {
  const needed: Permission[] = ["reports.view", ...reportDefinition(key).permissions];
  return needed.find((p) => !can(actor, p)) ?? null;
}

export function assertReport(actor: StaffActor, key: ReportKey): void {
  assertCan(actor, "reports.view");
  for (const p of reportDefinition(key).permissions) assertCan(actor, p);
}

export function visibleReports(actor: StaffActor): ReportKey[] {
  return REPORT_KEYS.filter((key) => missingReportPermission(actor, key) === null);
}
