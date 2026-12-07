/**
 * Automation rules (PRD §11): event → conditions → actions. Pure and client-safe.
 * Events are the existing outbox events. Actions are internal (task, note, flag, tag): automation never
 * messages a customer and never changes an order's status, money or stock.
 */
import { z } from "zod";
import { isDistrictCode } from "@/lib/bd-geo";
import { parseMajorToMinor } from "@/lib/money";
import { ORDER_STATUS_LABEL, PAYMENT_METHOD_LABEL, SOURCE_LABEL } from "@/modules/orders/labels";
import { RETURN_STATUS_CUSTOMER_LABEL } from "@/modules/messaging/events";
import { SHIPMENT_STATUS_LABEL } from "@/modules/shipments/labels";

export const AUTOMATION_EVENTS = [
  { key: "order.placed", label: "Order placed" },
  { key: "order.status_changed", label: "Order status changed" },
  { key: "shipment.status_changed", label: "Shipment status changed" },
  { key: "return.status_changed", label: "Return status changed" },
  { key: "payment.received", label: "Payment received" },
  { key: "payment.refunded", label: "Refund paid" },
] as const;

export type AutomationEvent = (typeof AUTOMATION_EVENTS)[number]["key"];

export function isAutomationEvent(value: string): value is AutomationEvent {
  return AUTOMATION_EVENTS.some((e) => e.key === value);
}

// ── Conditions ─────────────────────────────────────────────────────────────

/** What a rule may look at: the event's own change, and facts of its order at the time the rule runs. */
export interface AutomationFacts {
  "event.from": string | null;
  "event.to": string | null;
  "order.status": string;
  "order.source": string;
  "order.paymentMethod": string;
  "order.district": string | null;
  "customer.type": string;
  /** Minor units. */
  "order.total": number;
  /** The customer's orders, this one included (drafts and cancelled orders are not counted). */
  "customer.orders": number;
}

export type FactKey = keyof AutomationFacts;
type FactKind = "choice" | "money" | "count";

const RETURN_STATUSES = ["REQUESTED", ...Object.keys(RETURN_STATUS_CUSTOMER_LABEL)];

/** Allowed values of a choice fact, for one event (event.from/to depend on the event). Empty = fact not available. */
export function factChoices(fact: FactKey, event: AutomationEvent): { value: string; label: string }[] {
  const of = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));
  switch (fact) {
    case "event.from":
    case "event.to":
      if (event === "order.status_changed") return of(ORDER_STATUS_LABEL);
      if (event === "shipment.status_changed") return of(SHIPMENT_STATUS_LABEL);
      if (event === "return.status_changed") return RETURN_STATUSES.map((s) => ({ value: s, label: s.charAt(0) + s.slice(1).toLowerCase() }));
      return [];
    case "order.status":
      return of(ORDER_STATUS_LABEL);
    case "order.source":
      return of(SOURCE_LABEL);
    case "order.paymentMethod":
      return of(PAYMENT_METHOD_LABEL);
    case "customer.type":
      return of({ RETAIL: "Retail", WHOLESALE: "Wholesale" });
    default:
      return [];
  }
}

export const FACTS: readonly { key: FactKey; label: string; kind: FactKind }[] = [
  { key: "event.to", label: "New status", kind: "choice" },
  { key: "event.from", label: "Previous status", kind: "choice" },
  { key: "order.status", label: "Order status now", kind: "choice" },
  { key: "order.source", label: "Order source", kind: "choice" },
  { key: "order.paymentMethod", label: "Payment method", kind: "choice" },
  { key: "order.district", label: "Delivery district", kind: "choice" },
  { key: "customer.type", label: "Customer type", kind: "choice" },
  { key: "order.total", label: "Order total (Tk)", kind: "money" },
  { key: "customer.orders", label: "Customer's number of orders", kind: "count" },
];

export const OPERATORS = { eq: "is", neq: "is not", gte: "is at least", lte: "is at most" } as const;
export type Operator = keyof typeof OPERATORS;

export function operatorsFor(kind: FactKind): Operator[] {
  return kind === "choice" ? ["eq", "neq"] : ["gte", "lte", "eq"];
}

const conditionSchema = z.strictObject({
  fact: z.enum(FACTS.map((f) => f.key) as [FactKey, ...FactKey[]]),
  op: z.enum(["eq", "neq", "gte", "lte"]),
  value: z.string().trim().min(1, "Enter a value").max(60),
});
export type AutomationCondition = z.infer<typeof conditionSchema>;

/** Minor units or a whole number; null when the text is neither. */
function numericValue(kind: FactKind, value: string): number | null {
  if (kind === "money") {
    const minor = parseMajorToMinor(value);
    return minor !== null && minor >= 0 ? minor : null;
  }
  return /^\d{1,6}$/.test(value) ? Number(value) : null;
}

function conditionProblem(c: AutomationCondition, event: AutomationEvent): string | null {
  const fact = FACTS.find((f) => f.key === c.fact)!;
  if (!operatorsFor(fact.kind).includes(c.op)) return "Choose a comparison that fits the field";
  if (fact.kind !== "choice") return numericValue(fact.kind, c.value) === null ? "Enter a number" : null;
  if (c.fact === "order.district") return isDistrictCode(c.value) ? null : "Choose a district";
  return factChoices(c.fact, event).some((o) => o.value === c.value) ? null : "Choose a value";
}

/** All conditions must hold. A missing fact never matches "is", and always matches "is not". */
export function conditionsMatch(conditions: readonly AutomationCondition[], facts: AutomationFacts): boolean {
  return conditions.every((c) => {
    const kind = FACTS.find((f) => f.key === c.fact)?.kind;
    if (!kind) return false;
    const actual = facts[c.fact];
    if (kind === "choice") return c.op === "eq" ? actual === c.value : c.op === "neq" ? actual !== c.value : false;
    const expected = numericValue(kind, c.value);
    if (expected === null || typeof actual !== "number") return false;
    if (c.op === "gte") return actual >= expected;
    if (c.op === "lte") return actual <= expected;
    return c.op === "eq" && actual === expected;
  });
}

// ── Actions ────────────────────────────────────────────────────────────────

const actionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("task"), title: z.string().trim().min(3, "What needs doing?").max(200), assigneeId: z.string().min(1, "Choose who will do it").max(60), dueInHours: z.coerce.number().int("Whole hours").min(1, "At least 1 hour").max(24 * 60) }),
  z.strictObject({ type: z.literal("order_note"), body: z.string().trim().min(3, "Write the note").max(500) }),
  z.strictObject({ type: z.literal("risk_flag"), kind: z.string().trim().min(3, "Name the flag").max(60), note: z.string().trim().max(300).optional().default("") }),
  z.strictObject({ type: z.literal("customer_tag"), tag: z.string().trim().min(1, "Enter a tag").max(40) }),
]);
export type AutomationAction = z.infer<typeof actionSchema>;
export type ActionType = AutomationAction["type"];

export const ACTION_LABEL: Record<ActionType, string> = { task: "Create a follow-up task", order_note: "Add an order note", risk_flag: "Flag the order", customer_tag: "Tag the customer" };

export const conditionsSchema = z.array(conditionSchema).max(10, "Up to 10 conditions");
export const actionsSchema = z.array(actionSchema).min(1, "Add at least one action").max(5, "Up to 5 actions");

export const automationRuleSchema = z
  .object({
    name: z.string().trim().min(3, "Name the rule").max(80),
    event: z.enum(AUTOMATION_EVENTS.map((e) => e.key) as [AutomationEvent, ...AutomationEvent[]]),
    conditions: conditionsSchema,
    actions: actionsSchema,
  })
  .superRefine((rule, ctx) => {
    rule.conditions.forEach((c, i) => {
      const problem = conditionProblem(c, rule.event);
      if (problem) ctx.addIssue({ code: "custom", path: ["conditions", i, "value"], message: problem });
    });
  });

/** "Order total (Tk) is at least 5000" */
export function describeCondition(c: AutomationCondition, event: AutomationEvent, districtName: (code: string) => string): string {
  const fact = FACTS.find((f) => f.key === c.fact);
  const value = c.fact === "order.district" ? districtName(c.value) : (factChoices(c.fact, event).find((o) => o.value === c.value)?.label ?? c.value);
  return `${fact?.label ?? c.fact} ${OPERATORS[c.op]} ${value}`;
}

export function describeAction(a: AutomationAction, staffName: (id: string) => string): string {
  if (a.type === "task") return `Create task "${a.title}" for ${staffName(a.assigneeId)}, due in ${a.dueInHours} hour(s)`;
  if (a.type === "order_note") return `Add order note "${a.body}"`;
  if (a.type === "risk_flag") return `Flag the order "${a.kind}"`;
  return `Tag the customer "${a.tag}"`;
}
