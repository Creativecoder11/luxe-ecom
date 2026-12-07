import "server-only";
import { z } from "zod";
import type { LeadStage, Prisma, TaskStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { maskPhone, normalizeBdMobile } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { resolveOrderCustomer } from "@/modules/customers/customer.service";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { assigneeScopeWhere, linkableCustomerId, linkScope, type LinkScope } from "@/modules/identity/scope";
import { findCustomerByPhone } from "./customer-360";
import { canMoveLead, canMoveTask, isLeadOpen } from "./rules";

type Tx = Prisma.TransactionClient;

export const LEAD_STAGE_LABEL: Record<LeadStage, string> = { NEW: "New", CONTACTED: "Contacted", QUALIFIED: "Qualified", WON: "Won", LOST: "Lost" };
export const LEAD_SOURCE_LABEL = { FACEBOOK: "Facebook", PHONE: "Phone", WEBSITE: "Website", WALK_IN: "Walk-in", REFERRAL: "Referral", OTHER: "Other" } as const;
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = { OPEN: "Open", IN_PROGRESS: "In progress", COMPLETED: "Completed", CANCELLED: "Cancelled" };

async function assertAssignable(tx: Tx, actor: StaffActor, userId: string) {
  const staff = await tx.staffMember.findFirst({ where: { userId, businessId: actor.businessId, status: "ACTIVE", user: { status: "ACTIVE" } }, select: { userId: true } });
  if (!staff) throw new ValidationError("Choose an active staff member.", { assigneeId: "Choose an active staff member" });
}

/** "2026-11-25T18:00" (Asia/Dhaka) → Date. */
export function parseDhakaDateTime(value: string, field: string): Date {
  const date = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? new Date(`${value}:00+06:00`) : new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) throw new ValidationError("Enter a valid date and time.", { [field]: "Enter a valid date and time" });
  return date;
}

// ── Leads (WP5.2) ──────────────────────────────────────────────────────────

export const leadSchema = z.object({
  name: z.string().trim().min(2, "Enter a name").max(120),
  phone: z.string().trim().max(30).optional().default(""),
  email: z.union([z.literal(""), z.email("Enter a valid email")]).optional().default(""),
  source: z.enum(["FACEBOOK", "PHONE", "WEBSITE", "WALK_IN", "REFERRAL", "OTHER"]),
  interest: z.string().trim().min(2, "What are they asking about?").max(300),
  assigneeId: z.string().optional().default(""),
});

/**
 * Records an inquiry. A phone that already belongs to a customer links the lead to that customer
 * (no duplicate customer), unless that customer is outside the actor's scope; an open lead with the
 * same phone is refused so two agents do not chase the same person.
 */
export async function createLead(actor: StaffActor, raw: unknown) {
  assertCan(actor, "customers.manage");
  const input = leadSchema.parse(raw);
  let phoneE164: string | null = null;
  if (input.phone) {
    const p = normalizeBdMobile(input.phone);
    if (!p.ok) throw new ValidationError("Enter a valid Bangladesh mobile number.", { phone: "Enter a valid Bangladesh mobile number" });
    phoneE164 = p.e164;
  }
  if (!phoneE164 && !input.email) throw new ValidationError("Enter a phone number or an email.", { phone: "Enter a phone or email" });
  // Staff who only see assigned records keep the leads they enter.
  const scope = await linkScope(actor);
  if (!input.assigneeId && scope.limited) input.assigneeId = actor.userId;
  return db.$transaction(async (tx) => {
    if (input.assigneeId) await assertAssignable(tx, actor, input.assigneeId);
    if (phoneE164) {
      const open = await tx.lead.findFirst({ where: { businessId: actor.businessId, phoneE164, stage: { in: ["NEW", "CONTACTED", "QUALIFIED"] } }, select: { number: true } });
      if (open) throw new ConflictError(`This number already has an open lead (${open.number}).`);
    }
    const customerId = phoneE164 ? await linkableCustomerId(tx, actor, scope, await findCustomerByPhone(tx, actor.businessId, phoneE164)) : null;
    const number = formatDocumentNumber("LEAD", await nextSequenceValue(tx, actor.businessId, "LEAD"));
    const lead = await tx.lead.create({
      data: { businessId: actor.businessId, number, name: input.name, phoneE164, email: input.email || null, source: input.source, interest: input.interest, assigneeId: input.assigneeId || null, customerId, createdById: actor.userId },
    });
    await recordAudit(tx, actor, { action: "lead.created", entityType: "Lead", entityId: lead.id, after: { number, source: input.source, linkedCustomer: !!customerId, assigneeId: lead.assigneeId } });
    return lead;
  });
}

const moveLeadSchema = z.object({ stage: z.enum(["NEW", "CONTACTED", "QUALIFIED", "WON", "LOST"]), lostReason: z.string().trim().max(300).optional().default("") });

/** Moves a lead along its lifecycle. WON makes sure the person exists as one customer (dedup by phone). */
export async function moveLead(actor: StaffActor, leadId: string, raw: unknown) {
  assertCan(actor, "customers.manage");
  const input = moveLeadSchema.parse(raw);
  const scope = await linkScope(actor);
  return db.$transaction(async (tx) => {
    const lead = await tx.lead.findFirst({ where: { id: leadId, businessId: actor.businessId, ...scope.assigned } });
    if (!lead) throw new NotFoundError("Lead");
    if (!canMoveLead(lead.stage, input.stage)) throw new DomainError(`A lead that is "${LEAD_STAGE_LABEL[lead.stage]}" cannot move to "${LEAD_STAGE_LABEL[input.stage]}".`, "INVALID_LEAD_STAGE");
    if (input.stage === "LOST" && !input.lostReason) throw new ValidationError("Say why the lead was lost.", { lostReason: "Enter a reason" });
    let customerId = lead.customerId;
    if (input.stage === "WON" && !customerId) {
      if (!lead.phoneE164) throw new ValidationError("Add a phone number before marking the lead as won, so a customer record can be created.", { phone: "Phone required" });
      // The lead keeps its assignee, so attaching an existing customer would put that customer in their scope.
      const existing = await tx.customer.findUnique({ where: { businessId_phoneE164: { businessId: actor.businessId, phoneE164: lead.phoneE164 } }, select: { id: true } });
      if (existing && !(await linkableCustomerId(tx, actor, scope, existing))) throw new DomainError("This number belongs to a customer outside your assigned records. Ask someone who can see all customers to mark this lead as won.", "OUT_OF_SCOPE");
      customerId = (await resolveOrderCustomer(tx, actor.businessId, { name: lead.name, phoneE164: lead.phoneE164, email: lead.email, userId: null })).id;
    }
    const updated = await tx.lead.updateMany({
      where: { id: lead.id, stage: lead.stage },
      data: { stage: input.stage, customerId, lostReason: input.stage === "LOST" ? input.lostReason : null, closedAt: isLeadOpen(input.stage) ? null : new Date() },
    });
    if (updated.count !== 1) throw new ConflictError("This lead was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "lead.stage_changed", entityType: "Lead", entityId: lead.id, before: { stage: lead.stage }, after: { stage: input.stage, customerId, lostReason: input.lostReason || null } });
  });
}

export async function assignLead(actor: StaffActor, leadId: string, assigneeId: string) {
  assertCan(actor, "customers.manage");
  const scope = await assigneeScopeWhere(actor);
  return db.$transaction(async (tx) => {
    const lead = await tx.lead.findFirst({ where: { id: leadId, businessId: actor.businessId, ...scope } });
    if (!lead) throw new NotFoundError("Lead");
    if (assigneeId) await assertAssignable(tx, actor, assigneeId);
    await tx.lead.update({ where: { id: lead.id }, data: { assigneeId: assigneeId || null } });
    await recordAudit(tx, actor, { action: "lead.assigned", entityType: "Lead", entityId: lead.id, before: { assigneeId: lead.assigneeId }, after: { assigneeId: assigneeId || null } });
  });
}

export const LEADS_PAGE_SIZE = 25;
export const TASKS_PAGE_SIZE = 50;

/** `stage` is one stage, "all", or nothing for the open ones. */
export async function listLeads(actor: StaffActor, filters: { stage?: string; mine?: boolean; q?: string; page?: number }) {
  assertCan(actor, "customers.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const stage = (["NEW", "CONTACTED", "QUALIFIED", "WON", "LOST"] as LeadStage[]).includes(filters.stage as LeadStage) ? (filters.stage as LeadStage) : undefined;
  const q = filters.q?.trim();
  const scope = await assigneeScopeWhere(actor);
  const where: Prisma.LeadWhereInput = {
    businessId: actor.businessId,
    ...(stage ? { stage } : filters.stage === "all" ? {} : { stage: { in: ["NEW", "CONTACTED", "QUALIFIED"] } }),
    ...(filters.mine ? { assigneeId: actor.userId } : scope),
    ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { number: { contains: q, mode: "insensitive" } }, { interest: { contains: q, mode: "insensitive" } }] } : {}),
  };
  const [rows, total, counts] = await Promise.all([
    db.lead.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * LEADS_PAGE_SIZE,
      take: LEADS_PAGE_SIZE,
      include: { assignee: { select: { name: true } }, customer: { select: { id: true, name: true } }, _count: { select: { calls: true, tasks: true } } },
    }),
    db.lead.count({ where }),
    db.lead.groupBy({ by: ["stage"], where: { businessId: actor.businessId, ...scope }, _count: { _all: true } }),
  ]);
  const pii = can(actor, "customers.pii");
  return {
    rows: rows.map((l) => ({ ...l, phoneDisplay: l.phoneE164 ? (pii ? l.phoneE164 : maskPhone(l.phoneE164)) : null, emailDisplay: l.email ? (pii ? l.email : "•••") : null })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / LEADS_PAGE_SIZE)),
    counts: Object.fromEntries(counts.map((c) => [c.stage, c._count._all])) as Partial<Record<LeadStage, number>>,
  };
}

// ── Follow-up tasks (WP5.2) ────────────────────────────────────────────────

export const taskSchema = z.object({
  title: z.string().trim().min(3, "What needs doing?").max(200),
  notes: z.string().trim().max(1000).optional().default(""),
  /** datetime-local in Asia/Dhaka */
  dueAt: z.string().min(1, "Choose when it is due"),
  assigneeId: z.string().min(1, "Choose who will do it"),
  customerId: z.string().optional().default(""),
  leadId: z.string().optional().default(""),
  orderId: z.string().optional().default(""),
  ticketId: z.string().optional().default(""),
});

/** Assigns a follow-up (MVP 9). Linked records must belong to the same business and be in the actor's scope. */
export async function createTask(actor: StaffActor, raw: unknown) {
  assertCan(actor, "customers.manage");
  const input = taskSchema.parse(raw);
  const dueAt = parseDhakaDateTime(input.dueAt, "dueAt");
  const scope = await linkScope(actor);
  return db.$transaction((tx) => createTaskTx(tx, actor, scope, { ...input, dueAt }));
}

export async function createTaskTx(tx: Tx, actor: StaffActor, scope: LinkScope, input: { title: string; notes?: string; dueAt: Date; assigneeId: string; customerId?: string; leadId?: string; orderId?: string; ticketId?: string }) {
  await assertAssignable(tx, actor, input.assigneeId);
  const b = actor.businessId;
  const [customer, lead, order, ticket] = await Promise.all([
    input.customerId ? tx.customer.findFirst({ where: { AND: [{ id: input.customerId, businessId: b }, scope.customer] }, select: { id: true } }) : null,
    input.leadId ? tx.lead.findFirst({ where: { id: input.leadId, businessId: b, ...scope.assigned }, select: { id: true, customerId: true } }) : null,
    input.orderId ? tx.order.findFirst({ where: { AND: [{ id: input.orderId, businessId: b }, scope.order] }, select: { id: true, customerId: true } }) : null,
    input.ticketId ? tx.supportTicket.findFirst({ where: { id: input.ticketId, businessId: b, ...scope.assigned }, select: { id: true, customerId: true } }) : null,
  ]);
  if ((input.customerId && !customer) || (input.leadId && !lead) || (input.orderId && !order) || (input.ticketId && !ticket)) throw new NotFoundError("Linked record");
  const task = await tx.followUpTask.create({
    data: {
      businessId: b,
      title: input.title,
      notes: input.notes || null,
      dueAt: input.dueAt,
      assigneeId: input.assigneeId,
      // A task about an order, ticket or lead also shows on that customer's timeline.
      customerId: customer?.id ?? order?.customerId ?? ticket?.customerId ?? lead?.customerId ?? null,
      leadId: lead?.id ?? null,
      orderId: order?.id ?? null,
      ticketId: ticket?.id ?? null,
      createdById: actor.userId,
    },
  });
  await recordAudit(tx, actor, { action: "task.created", entityType: "FollowUpTask", entityId: task.id, after: { title: task.title, assigneeId: task.assigneeId, dueAt: task.dueAt } });
  return task;
}

const moveTaskSchema = z.object({ status: z.enum(["OPEN", "IN_PROGRESS", "COMPLETED", "CANCELLED"]) });

export async function moveTask(actor: StaffActor, taskId: string, raw: unknown) {
  assertCan(actor, "customers.manage");
  const { status } = moveTaskSchema.parse(raw);
  const scope = await assigneeScopeWhere(actor);
  return db.$transaction(async (tx) => {
    const task = await tx.followUpTask.findFirst({ where: { id: taskId, businessId: actor.businessId, ...scope } });
    if (!task) throw new NotFoundError("Task");
    if (!canMoveTask(task.status, status)) throw new DomainError(`A task that is "${TASK_STATUS_LABEL[task.status]}" cannot become "${TASK_STATUS_LABEL[status]}".`, "INVALID_TASK_STATUS");
    const updated = await tx.followUpTask.updateMany({ where: { id: task.id, status: task.status }, data: { status, completedAt: status === "COMPLETED" ? new Date() : null } });
    if (updated.count !== 1) throw new ConflictError("This task was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "task.status_changed", entityType: "FollowUpTask", entityId: task.id, before: { status: task.status }, after: { status } });
  });
}

export async function listTasks(actor: StaffActor, filters: { scope?: string; status?: string; q?: string; page?: number }) {
  assertCan(actor, "customers.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const open = filters.status !== "done";
  const assigned = filters.scope === "all" ? await assigneeScopeWhere(actor) : { assigneeId: actor.userId };
  const q = filters.q?.trim();
  const contains = { contains: q, mode: "insensitive" as const };
  const where: Prisma.FollowUpTaskWhereInput = {
    businessId: actor.businessId,
    status: open ? { in: ["OPEN", "IN_PROGRESS"] } : { in: ["COMPLETED", "CANCELLED"] },
    ...assigned,
    ...(q ? { OR: [{ title: contains }, { customer: { name: contains } }, { order: { number: contains } }, { ticket: { number: contains } }, { lead: { number: contains } }] } : {}),
  };
  const [rows, total, overdue] = await Promise.all([
    db.followUpTask.findMany({
      where,
      orderBy: open ? [{ dueAt: "asc" }, { id: "asc" }] : [{ updatedAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * TASKS_PAGE_SIZE,
      take: TASKS_PAGE_SIZE,
      include: {
        assignee: { select: { name: true } },
        customer: { select: { id: true, name: true } },
        lead: { select: { id: true, number: true } },
        order: { select: { id: true, number: true } },
        ticket: { select: { id: true, number: true } },
      },
    }),
    db.followUpTask.count({ where }),
    open ? db.followUpTask.count({ where: { AND: [where, { dueAt: { lt: new Date() } }] } }) : 0,
  ]);
  return { rows, total, overdue, page, pageCount: Math.max(1, Math.ceil(total / TASKS_PAGE_SIZE)) };
}

/** Open tasks assigned to the actor that are due by the end of today (Dhaka) or overdue: the reminder badge. */
export async function countMyDueTasks(actor: StaffActor) {
  if (!can(actor, "customers.view")) return 0;
  const endOfDay = new Date(`${new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10)}T23:59:59+06:00`);
  return db.followUpTask.count({ where: { businessId: actor.businessId, assigneeId: actor.userId, status: { in: ["OPEN", "IN_PROGRESS"] }, dueAt: { lte: endOfDay } } });
}
