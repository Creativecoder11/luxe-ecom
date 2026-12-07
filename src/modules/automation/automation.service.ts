import "server-only";
import { Prisma, type AutomationRule } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { MAX_ACTIVE_RULES_PER_EVENT } from "./engine";
import { actionsSchema, automationRuleSchema, conditionsSchema, isAutomationEvent } from "./rules";

type Tx = Prisma.TransactionClient;

async function guard(actor: StaffActor) {
  assertCan(actor, "automation.manage");
  await assertModuleEnabled(actor.businessId, "automation");
}

async function owned(client: Tx | typeof db, actor: StaffActor, id: string) {
  const rule = await client.automationRule.findFirst({ where: { id, businessId: actor.businessId } });
  if (!rule) throw new NotFoundError("Rule");
  return rule;
}

/** The stored rule, validated; parts that no longer validate are null and shown as such. */
function view(rule: AutomationRule) {
  const conditions = conditionsSchema.safeParse(rule.conditions);
  const actions = actionsSchema.safeParse(rule.actions);
  return { ...rule, event: isAutomationEvent(rule.event) ? rule.event : null, conditions: conditions.success ? conditions.data : null, actions: actions.success ? actions.data : null };
}

export async function listAutomationRules(actor: StaffActor) {
  await guard(actor);
  const since = new Date(Date.now() - 30 * 86_400_000);
  const [rules, runs] = await Promise.all([
    db.automationRule.findMany({ where: { businessId: actor.businessId }, orderBy: [{ active: "desc" }, { name: "asc" }], take: 200 }),
    db.automationRun.groupBy({ by: ["ruleId", "succeeded"], where: { businessId: actor.businessId, createdAt: { gte: since } }, _count: { _all: true } }),
  ]);
  const count = (ruleId: string, succeeded: boolean) => runs.find((r) => r.ruleId === ruleId && r.succeeded === succeeded)?._count._all ?? 0;
  return rules.map((r) => ({ ...view(r), ran: count(r.id, true), failed: count(r.id, false) }));
}

export async function getAutomationRule(actor: StaffActor, id: string) {
  await guard(actor);
  const rule = await owned(db, actor, id);
  const runs = await db.automationRun.findMany({ where: { ruleId: rule.id }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, succeeded: true, detail: true, createdAt: true } });
  return {
    ...view(rule),
    runs: runs.map((r) => {
      const d = (r.detail && typeof r.detail === "object" && !Array.isArray(r.detail) ? r.detail : {}) as Record<string, unknown>;
      return { id: r.id, succeeded: r.succeeded, createdAt: r.createdAt, order: typeof d.order === "string" ? d.order : null, detail: Array.isArray(d.results) ? d.results.join(", ") : typeof d.error === "string" ? d.error : "" };
    }),
  };
}

/** Active staff a task can be given to. */
export async function automationAssignees(actor: StaffActor) {
  await guard(actor);
  const staff = await db.staffMember.findMany({ where: { businessId: actor.businessId, status: "ACTIVE", user: { status: "ACTIVE" } }, select: { userId: true, user: { select: { name: true } } }, orderBy: { user: { name: "asc" } } });
  return staff.map((s) => ({ id: s.userId, name: s.user.name }));
}

async function validate(actor: StaffActor, id: string | null, raw: unknown) {
  const input = automationRuleSchema.parse(raw);
  const errors: Record<string, string> = {};
  const duplicate = await db.automationRule.findFirst({ where: { businessId: actor.businessId, name: input.name, ...(id ? { id: { not: id } } : {}) }, select: { id: true } });
  if (duplicate) errors.name = "A rule with this name already exists";
  const assignees = new Set((await automationAssignees(actor)).map((s) => s.id));
  input.actions.forEach((a, i) => {
    if (a.type === "task" && !assignees.has(a.assigneeId)) errors[`actions.${i}.assigneeId`] = "Choose an active staff member";
  });
  if (Object.keys(errors).length) throw new ValidationError("Please correct the highlighted fields.", errors);
  return input;
}

/** Two saves with the same name at once both pass the check in `validate`; the database's unique key refuses the second. */
function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/** New rules start switched off. */
export async function saveAutomationRule(actor: StaffActor, id: string | null, raw: unknown) {
  await guard(actor);
  const input = await validate(actor, id, raw);
  try {
    return await db.$transaction(async (tx) => {
      if (!id) {
        const created = await tx.automationRule.create({ data: { ...input, businessId: actor.businessId, createdById: actor.userId } });
        await recordAudit(tx, actor, { action: "automation_rule.created", entityType: "AutomationRule", entityId: created.id, after: input });
        return created.id;
      }
      const before = await owned(tx, actor, id);
      // Moving a rule to another event must not pass that event's limit.
      if (before.active && before.event !== input.event) throw new ConflictError("Switch the rule off before changing its event.");
      await tx.automationRule.update({ where: { id: before.id }, data: input });
      await recordAudit(tx, actor, { action: "automation_rule.updated", entityType: "AutomationRule", entityId: id, before: { name: before.name, event: before.event, conditions: before.conditions, actions: before.actions }, after: input });
      return before.id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("Please correct the highlighted fields.", { name: "A rule with this name already exists" });
    throw error;
  }
}

/** Switches a rule on or off. It applies to events processed from then on. */
export async function setAutomationRuleActive(actor: StaffActor, id: string, active: boolean) {
  await guard(actor);
  await db.$transaction(async (tx) => {
    const rule = await owned(tx, actor, id);
    if (rule.active === active) return;
    if (active) {
      const current = view(rule);
      if (!current.event || !current.conditions || !current.actions) throw new DomainError("This rule is not valid any more. Edit and save it first.", "INVALID_RULE");
      // Serialise switch-ons for this event so two at once cannot both pass the limit.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`automation-event:${actor.businessId}:${rule.event}`}))`;
      const others = await tx.automationRule.count({ where: { businessId: actor.businessId, event: rule.event, active: true } });
      if (others >= MAX_ACTIVE_RULES_PER_EVENT) throw new DomainError(`Up to ${MAX_ACTIVE_RULES_PER_EVENT} rules per event can be on.`, "TOO_MANY_RULES");
    }
    const n = await tx.automationRule.updateMany({ where: { id: rule.id, active: rule.active }, data: { active } });
    if (n.count !== 1) throw new ConflictError("This rule was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: active ? "automation_rule.enabled" : "automation_rule.disabled", entityType: "AutomationRule", entityId: id, before: { active: rule.active }, after: { active } });
  });
}
