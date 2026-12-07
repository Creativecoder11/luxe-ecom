import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { recordAudit } from "@/modules/audit/service";
import { isModuleEnabled } from "@/modules/features/flags";
import type { SystemActor } from "@/modules/identity/actor";
import { actionsSchema, conditionsMatch, conditionsSchema, isAutomationEvent, type AutomationAction, type AutomationFacts } from "./rules";

type Tx = Prisma.TransactionClient;

/** Rules considered per event; the service refuses to switch on more than this per event. */
export const MAX_ACTIVE_RULES_PER_EVENT = 25;

interface EventLike {
  id: string;
  businessId: string;
  type: string;
  payload: unknown;
}

interface RuleLike {
  id: string;
  name: string;
  conditions: Prisma.JsonValue;
  actions: Prisma.JsonValue;
}

interface Target {
  orderId: string;
  orderNumber: string;
  customerId: string;
}

async function loadFacts(event: EventLike): Promise<{ facts: AutomationFacts; target: Target } | null> {
  const p = (event.payload && typeof event.payload === "object" ? event.payload : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? v : null);
  const orderId = text(p.orderId);
  if (!orderId) return null;
  const order = await db.order.findFirst({
    where: { id: orderId, businessId: event.businessId },
    select: { id: true, number: true, status: true, source: true, paymentMethod: true, totalMinor: true, shippingAddress: true, customerId: true, customer: { select: { type: true } } },
  });
  if (!order) return null;
  const orders = await db.order.count({ where: { customerId: order.customerId, businessId: event.businessId, status: { notIn: ["DRAFT", "CANCELLED"] } } });
  const address = (order.shippingAddress && typeof order.shippingAddress === "object" ? order.shippingAddress : {}) as Record<string, unknown>;
  return {
    facts: {
      "event.from": text(p.from),
      "event.to": text(p.to),
      "order.status": order.status,
      "order.source": order.source,
      "order.paymentMethod": order.paymentMethod,
      "order.district": text(address.district),
      "customer.type": order.customer.type,
      "order.total": order.totalMinor,
      "customer.orders": orders,
    },
    target: { orderId: order.id, orderNumber: order.number, customerId: order.customerId },
  };
}

async function runAction(tx: Tx, actor: SystemActor, rule: RuleLike, action: AutomationAction, target: Target): Promise<string> {
  const reason = `Automation rule "${rule.name}"`;
  switch (action.type) {
    case "task": {
      const staff = await tx.staffMember.findFirst({ where: { userId: action.assigneeId, businessId: actor.businessId, status: "ACTIVE", user: { status: "ACTIVE" } }, select: { userId: true } });
      if (!staff) throw new Error("The staff member for the task is not active any more.");
      const task = await tx.followUpTask.create({
        data: { businessId: actor.businessId, title: action.title, notes: `${reason} · order ${target.orderNumber}`, dueAt: new Date(Date.now() + action.dueInHours * 3_600_000), assigneeId: staff.userId, customerId: target.customerId, orderId: target.orderId, createdById: null },
      });
      await recordAudit(tx, actor, { action: "task.created", entityType: "FollowUpTask", entityId: task.id, after: { title: task.title, assigneeId: task.assigneeId, dueAt: task.dueAt }, reason });
      return "task created";
    }
    case "order_note": {
      const note = await tx.orderNote.create({ data: { orderId: target.orderId, authorId: null, authorName: `Automation: ${rule.name}`, body: action.body } });
      await recordAudit(tx, actor, { action: "order.note_added", entityType: "Order", entityId: target.orderId, after: { noteId: note.id }, reason });
      return "order note added";
    }
    case "risk_flag": {
      // A flag staff already cleared or confirmed stays decided.
      const n = await tx.orderRiskFlag.createMany({ data: [{ businessId: actor.businessId, orderId: target.orderId, kind: action.kind, note: action.note || reason }], skipDuplicates: true });
      if (n.count === 0) return "order already had this flag";
      await recordAudit(tx, actor, { action: "order.risk_flagged", entityType: "Order", entityId: target.orderId, after: { kind: action.kind, note: action.note }, reason });
      return "order flagged";
    }
    case "customer_tag": {
      const tag = await tx.customerTag.upsert({ where: { businessId_name: { businessId: actor.businessId, name: action.tag } }, create: { businessId: actor.businessId, name: action.tag }, update: {} });
      const n = await tx.customerTagAssignment.createMany({ data: [{ customerId: target.customerId, tagId: tag.id }], skipDuplicates: true });
      if (n.count === 0) return "customer already had this tag";
      await recordAudit(tx, actor, { action: "customer.tag_added", entityType: "Customer", entityId: target.customerId, after: { tag: action.tag }, reason });
      return "customer tagged";
    }
  }
}

const isDuplicate = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

/** Runs one rule once for one event: its actions, audit and AutomationRun row commit together or not at all. */
async function runRule(event: EventLike, rule: RuleLike, facts: AutomationFacts, target: Target): Promise<"ran" | "skipped" | "failed"> {
  const key = { ruleId_outboxEventId: { ruleId: rule.id, outboxEventId: event.id } };
  const actor: SystemActor = { kind: "system", businessId: event.businessId, label: `automation: ${rule.name}` };
  try {
    if (await db.automationRun.findUnique({ where: key, select: { id: true } })) return "skipped";
    const conditions = conditionsSchema.parse(rule.conditions);
    const actions = actionsSchema.parse(rule.actions);
    if (!conditionsMatch(conditions, facts)) return "skipped";
    await db.$transaction(async (tx) => {
      const results: string[] = [];
      for (const action of actions) results.push(await runAction(tx, actor, rule, action, target));
      // Last: a concurrent run of the same rule and event fails here and rolls its actions back.
      await tx.automationRun.create({ data: { businessId: event.businessId, ruleId: rule.id, outboxEventId: event.id, succeeded: true, detail: { order: target.orderNumber, results } } });
    }, HEAVY_TRANSACTION);
    return "ran";
  } catch (error) {
    if (isDuplicate(error) && (await db.automationRun.findUnique({ where: key, select: { id: true } }))) return "skipped";
    const message = error instanceof Error ? `${error.name}: ${error.message}`.replace(/\s+/g, " ").slice(-300) : "Unknown error";
    logger.warn({ ruleId: rule.id, eventId: event.id, err: message }, "automation.rule_failed");
    await db.automationRun.createMany({ data: [{ businessId: event.businessId, ruleId: rule.id, outboxEventId: event.id, succeeded: false, detail: { order: target.orderNumber, error: message } }], skipDuplicates: true });
    return "failed";
  }
}

/**
 * Runs the active rules of an outbox event, after its customer messages. Never throws: automation cannot
 * fail or delay-retry an event. Off (including "tables do not exist yet") it does nothing.
 */
export async function runAutomations(event: EventLike): Promise<void> {
  try {
    if (!isAutomationEvent(event.type) || !(await isModuleEnabled(event.businessId, "automation"))) return;
    const rules = await db.automationRule.findMany({ where: { businessId: event.businessId, event: event.type, active: true }, orderBy: { createdAt: "asc" }, take: MAX_ACTIVE_RULES_PER_EVENT, select: { id: true, name: true, conditions: true, actions: true } });
    if (rules.length === 0) return;
    const loaded = await loadFacts(event);
    if (!loaded) return;
    for (const rule of rules) {
      try {
        await runRule(event, rule, loaded.facts, loaded.target);
      } catch (error) {
        logger.error({ ruleId: rule.id, eventId: event.id, err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "automation.rule_not_recorded");
      }
    }
  } catch (error) {
    logger.error({ eventId: event.id, type: event.type, err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "automation.failed");
  }
}
