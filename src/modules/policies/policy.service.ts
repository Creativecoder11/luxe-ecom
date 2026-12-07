import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { dayToDate } from "@/lib/calendar-day";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { isModuleEnabled } from "@/modules/features/flags";
import { assertCan, can, isOwner, type StaffActor } from "@/modules/identity/actor";
import { isLimited } from "@/modules/identity/scope";
import { isLedgerPolicy, isPolicyKey, MANAGE_PERMISSION, POLICIES, POLICY_KEYS, policyStatus, type PolicyKey } from "./rules";

type Tx = Prisma.TransactionClient;

function definitionOf(key: string) {
  if (!isPolicyKey(key)) throw new NotFoundError("Policy");
  return { key, ...POLICIES[key] };
}

/** A policy covers the whole business, so any limit (assigned records, teams, warehouses, locations) closes it. */
async function assertNotLimited(actor: StaffActor) {
  if (await isLimited(actor)) throw new DomainError("Policies cover the whole business, and your account is limited to part of it.", "OUT_OF_SCOPE");
}

/** settings.manage and the area's own permission, without any record limit. */
async function assertMayEdit(actor: StaffActor, key: string) {
  assertCan(actor, "settings.manage");
  const definition = definitionOf(key);
  assertCan(actor, MANAGE_PERMISSION[definition.area]);
  await assertNotLimited(actor);
  return definition;
}

/** Every policy with its state; null until the migration is applied. */
export async function listPolicies(actor: StaffActor) {
  assertCan(actor, "settings.view");
  await assertNotLimited(actor);
  const rows = await orIfTableMissing((client) => client.businessPolicy.findMany({ where: { businessId: actor.businessId } }), null);
  if (rows === null) return null;
  const ids = [...new Set(rows.flatMap((r) => [r.updatedById, r.validatedById, r.activatedById]).filter((id): id is string => !!id))];
  const users = ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const name = (id: string | null) => (id ? (users.find((u) => u.id === id)?.name ?? "Former staff") : null);
  return POLICY_KEYS.map((key) => {
    const row = rows.find((r) => r.key === key) ?? null;
    const { label, area, pending } = POLICIES[key];
    return {
      key,
      label,
      area,
      pending,
      status: policyStatus(row),
      version: row?.version ?? 0,
      config: (row?.config ?? {}) as Record<string, string>,
      updatedAt: row?.updatedAt ?? null,
      updatedBy: name(row?.updatedById ?? null),
      validatedAt: row?.validatedAt ?? null,
      validatedBy: name(row?.validatedById ?? null),
      activatedAt: row?.activatedAt ?? null,
      activatedBy: name(row?.activatedById ?? null),
      canEdit: can(actor, "settings.manage") && can(actor, MANAGE_PERMISSION[area]),
    };
  });
}

/** Active accounts for the ledger policies; empty while the chart does not exist or the actor may not see it. */
export async function listPolicyAccounts(actor: StaffActor) {
  assertCan(actor, "settings.view");
  await assertNotLimited(actor);
  if (!can(actor, "accounting.view")) return [];
  return orIfTableMissing((client) => client.accountingAccount.findMany({ where: { businessId: actor.businessId, isActive: true }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }), []);
}

function parseConfig(key: PolicyKey, raw: unknown) {
  const result = POLICIES[key].schema.safeParse(raw);
  if (result.success) return;
  throw new ValidationError("Please complete the policy.", Object.fromEntries(result.error.issues.map((i) => [String(i.path[0] ?? "key"), i.message]).reverse()));
}

/** Only fields of this policy, as typed: nothing is added or assumed. */
const configSchema = z.record(z.string().max(40), z.string().max(500));
const META = new Set(["key", "version"]);

/**
 * Saves the values as typed. Anything saved needs validating again and is off: changing an active policy switches
 * it off. `version` is the one the form showed, so two people cannot overwrite each other.
 */
export async function savePolicy(actor: StaffActor, key: string, version: number, raw: unknown) {
  const definition = await assertMayEdit(actor, key);
  const config = Object.fromEntries(Object.entries(configSchema.parse(raw)).filter(([k, v]) => !META.has(k) && !k.startsWith("$") && v.trim() !== ""));
  if (Object.keys(config).length === 0) throw new ValidationError("Nothing was entered.");
  try {
    await db.$transaction(async (tx) => {
      const before = await tx.businessPolicy.findFirst({ where: { businessId: actor.businessId, key: definition.key } });
      if ((before?.version ?? 0) !== version) throw new ConflictError("This policy was just changed by someone else. Reload and try again.");
      const data = { config, enabled: false, effectiveFrom: null, validatedAt: null, validatedById: null, updatedById: actor.userId };
      if (before) {
        const saved = await tx.businessPolicy.updateMany({ where: { id: before.id, version }, data: { ...data, version: version + 1 } });
        if (saved.count !== 1) throw new ConflictError("This policy was just changed by someone else. Reload and try again.");
      } else await tx.businessPolicy.create({ data: { ...data, businessId: actor.businessId, key: definition.key, version: 1 } });
      await recordAudit(tx, actor, { action: "policy.saved", entityType: "BusinessPolicy", entityId: definition.key, before: before ? { config: before.config, enabled: before.enabled, version: before.version } : undefined, after: { config, enabled: false, version: version + 1 } });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("This policy was just changed by someone else. Reload and try again.");
    throw error;
  }
}

async function loadPolicy(tx: Tx, actor: StaffActor, key: PolicyKey) {
  const row = await tx.businessPolicy.findFirst({ where: { businessId: actor.businessId, key } });
  if (!row) throw new DomainError("Save the policy first.", "UNCONFIGURED");
  return row;
}

/** Complete, and for ledger policies: two different, active accounts of this business that can take postings. */
async function assertUsable(tx: Tx, actor: StaffActor, key: PolicyKey, config: Prisma.JsonValue) {
  parseConfig(key, config);
  if (!isLedgerPolicy(key)) return;
  const { debitAccountId, creditAccountId } = config as { debitAccountId: string; creditAccountId: string };
  if (debitAccountId === creditAccountId) throw new ValidationError("Debit and credit must be different accounts.", { creditAccountId: "Choose another account" });
  const accounts = await tx.accountingAccount.findMany({ where: { id: { in: [debitAccountId, creditAccountId] }, businessId: actor.businessId }, select: { id: true, isActive: true, children: { select: { id: true }, take: 1 } } });
  const errors: Record<string, string> = {};
  for (const [field, id] of [["debitAccountId", debitAccountId], ["creditAccountId", creditAccountId]] as const) {
    const account = accounts.find((a) => a.id === id);
    if (!account) errors[field] = "Choose an account of this business";
    else if (!account.isActive) errors[field] = "This account is not active";
    else if (account.children.length > 0) errors[field] = "Choose an account without sub-accounts";
  }
  if (Object.keys(errors).length) throw new ValidationError("These accounts cannot be used.", errors);
}

/** Checks the saved values and records who checked them. It switches nothing on. */
export async function validatePolicy(actor: StaffActor, key: string, version: number) {
  const definition = await assertMayEdit(actor, key);
  await db.$transaction(async (tx) => {
    const row = await loadPolicy(tx, actor, definition.key);
    await assertUsable(tx, actor, definition.key, row.config);
    const { effectiveFrom } = row.config as { effectiveFrom: string };
    const saved = await tx.businessPolicy.updateMany({ where: { id: row.id, version, enabled: false }, data: { validatedAt: new Date(), validatedById: actor.userId, effectiveFrom: dayToDate(effectiveFrom) } });
    if (saved.count !== 1) throw new ConflictError("This policy was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "policy.validated", entityType: "BusinessPolicy", entityId: definition.key, after: { version } });
  });
}

/** Owner only, and only for a validated policy whose module is on and whose calculation exists. Checked again here. */
export async function activatePolicy(actor: StaffActor, key: string, version: number) {
  const definition = await assertMayEdit(actor, key);
  if (!isOwner(actor)) throw new ForbiddenError("settings.manage");
  if (definition.pending) throw new DomainError(definition.pending, "POLICY_PENDING");
  if (!(await isModuleEnabled(actor.businessId, definition.module))) throw new DomainError("Its module is off.", "MODULE_OFF");
  await db.$transaction(async (tx) => {
    const row = await loadPolicy(tx, actor, definition.key);
    if (!row.validatedAt) throw new DomainError("Validate the policy first.", "NOT_VALIDATED");
    await assertUsable(tx, actor, definition.key, row.config);
    const saved = await tx.businessPolicy.updateMany({ where: { id: row.id, version, enabled: false, validatedAt: { not: null } }, data: { enabled: true, activatedAt: new Date(), activatedById: actor.userId } });
    if (saved.count !== 1) throw new ConflictError("This policy was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "policy.activated", entityType: "BusinessPolicy", entityId: definition.key, after: { version, config: row.config } });
  });
}

/** Switching off never needs validation. */
export async function disablePolicy(actor: StaffActor, key: string, version: number) {
  const definition = await assertMayEdit(actor, key);
  await db.$transaction(async (tx) => {
    const row = await loadPolicy(tx, actor, definition.key);
    const saved = await tx.businessPolicy.updateMany({ where: { id: row.id, version, enabled: true }, data: { enabled: false } });
    if (saved.count !== 1) throw new ConflictError("This policy is not active, or was just changed.");
    await recordAudit(tx, actor, { action: "policy.disabled", entityType: "BusinessPolicy", entityId: definition.key, before: { enabled: true }, after: { enabled: false } });
  });
}
