import "server-only";
import { cache } from "react";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { env } from "@/lib/env";
import { DomainError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { enableBlockedReason, FLAGGED_MODULES, isFlaggedModule } from "./rules";

export class ModuleDisabledError extends DomainError {
  constructor(readonly moduleKey: string) {
    super("This module is switched off.", "MODULE_DISABLED");
  }
}

/** Flagged modules that are on for this business (memoized per request). Blocked modules are never on. */
export const enabledModuleKeys = cache(async (businessId: string): Promise<ReadonlySet<string>> => {
  // Until the Gate 7–10 migration is applied there is no table, so every flag is off.
  const rows = await orIfTableMissing((client) => client.featureFlag.findMany({ where: { businessId, enabled: true }, select: { moduleKey: true } }), []);
  const appEnv = env().APP_ENV;
  return new Set(FLAGGED_MODULES.filter((m) => enableBlockedReason(m, appEnv) === null && rows.some((r) => r.moduleKey === m.key)).map((m) => m.key));
});

/** Modules without a flag are always on; an unknown key is a programming error and is refused. */
export async function isModuleEnabled(businessId: string, key: string): Promise<boolean> {
  if (!isFlaggedModule(key)) throw new Error(`"${key}" is not a flagged module`);
  return (await enabledModuleKeys(businessId)).has(key);
}

/** Every service of a flagged module calls this: hiding the page is not enough. */
export async function assertModuleEnabled(businessId: string, key: string): Promise<void> {
  if (!(await isModuleEnabled(businessId, key))) throw new ModuleDisabledError(key);
}

export async function listModuleFlags(actor: StaffActor) {
  assertCan(actor, "settings.view");
  const enabled = await enabledModuleKeys(actor.businessId);
  const appEnv = env().APP_ENV;
  return FLAGGED_MODULES.map((m) => ({ key: m.key, label: m.label, summary: m.summary, release: m.release, requiresProvider: m.requiresProvider ?? false, enabled: enabled.has(m.key), blocked: enableBlockedReason(m, appEnv) }));
}

const flagSchema = z.object({ moduleKey: z.string().min(1), enabled: z.boolean() });

export async function setModuleFlag(actor: StaffActor, raw: unknown) {
  assertCan(actor, "settings.manage");
  const input = flagSchema.parse(raw);
  const found = FLAGGED_MODULES.find((m) => m.key === input.moduleKey);
  if (!found) throw new ValidationError("Choose a module.");
  const blocked = input.enabled ? enableBlockedReason(found, env().APP_ENV) : null;
  if (blocked) throw new DomainError(blocked, "MODULE_BLOCKED");
  const key = { businessId: actor.businessId, moduleKey: found.key };
  await db.$transaction(async (tx) => {
    const before = await tx.featureFlag.findUnique({ where: { businessId_moduleKey: key }, select: { enabled: true } });
    await tx.featureFlag.upsert({ where: { businessId_moduleKey: key }, create: { ...key, enabled: input.enabled, updatedById: actor.userId }, update: { enabled: input.enabled, updatedById: actor.userId } });
    await recordAudit(tx, actor, { action: input.enabled ? "module.enabled" : "module.disabled", entityType: "FeatureFlag", entityId: found.key, before: { enabled: before?.enabled ?? false }, after: { enabled: input.enabled } });
  });
  return found.label;
}
