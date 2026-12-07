import "server-only";
import { z } from "zod";
import type { Prisma, TicketPriority, TicketStatus } from "@/generated/prisma/client";
import { businessToday, dateToDay } from "@/lib/calendar-day";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { maskPhone, normalizeBdMobile } from "@/lib/phone";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";
import { recordAudit } from "@/modules/audit/service";
import { maskContactBlock, maskEmail, canMoveTicket, escalatedPriority, isTicketOpen, parseSlaHours, slaDueAt, ticketStatusAfterMessage, type SlaHours } from "@/modules/crm/rules";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { OWNER_ROLE_KEY } from "@/modules/identity/permissions";
import { supportSlaHours } from "@/modules/policies/rules";
import { assigneeScopeWhere, linkScope } from "@/modules/identity/scope";

type Tx = Prisma.TransactionClient;

export const TICKETS_PAGE_SIZE = 50;
export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = { OPEN: "Open", PENDING_CUSTOMER: "Waiting on customer", RESOLVED: "Resolved", CLOSED: "Closed" };
export const TICKET_PRIORITY_LABEL: Record<TicketPriority, string> = { LOW: "Low", NORMAL: "Normal", HIGH: "High", URGENT: "Urgent" };
export const TICKET_CATEGORY_LABEL = { ORDER: "Order", DELIVERY: "Delivery", RETURN: "Return / refund", PAYMENT: "Payment", PRODUCT: "Product question", ACCOUNT: "Account", OTHER: "Other" } as const;
export const TICKET_CHANNEL_LABEL = { WEB: "Website", PHONE: "Phone", FACEBOOK: "Facebook", EMAIL: "Email", IN_PERSON: "In person" } as const;

const CATEGORIES = ["ORDER", "DELIVERY", "RETURN", "PAYMENT", "PRODUCT", "ACCOUNT", "OTHER"] as const;

export type SlaSource = "policy" | "environment" | "default";

/**
 * First-response hours in force (P10.4, D-069): the owner's active "Ticket first-reply targets" policy from its
 * start day; otherwise SUPPORT_SLA_HOURS; otherwise D-044's defaults. `problem` explains an unusable
 * environment value. Read before a transaction, never inside one.
 */
export async function slaHours(businessId: string, now: Date = new Date()): Promise<{ hours: SlaHours; problem: string | null; source: SlaSource }> {
  const row = await orIfTableMissing(
    (client) => client.businessPolicy.findFirst({ where: { businessId, key: "support_sla", enabled: true }, select: { config: true, effectiveFrom: true } }),
    null,
  );
  const started = row !== null && (row.effectiveFrom === null || dateToDay(row.effectiveFrom) <= businessToday(now));
  const fromPolicy = started ? supportSlaHours(row.config) : null;
  if (fromPolicy) return { hours: fromPolicy, problem: null, source: "policy" };
  const env = parseSlaHours(process.env.SUPPORT_SLA_HOURS);
  return { ...env, source: process.env.SUPPORT_SLA_HOURS?.trim() && !env.problem ? "environment" : "default" };
}

async function nextTicketNumber(tx: Tx, businessId: string) {
  return formatDocumentNumber("TKT", await nextSequenceValue(tx, businessId, "TICKET"));
}

// ── Staff side ─────────────────────────────────────────────────────────────

export const staffTicketSchema = z.object({
  customerId: z.string().min(1, "Choose the customer"),
  subject: z.string().trim().min(3, "Enter a subject").max(160),
  category: z.enum(CATEGORIES),
  priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).optional().default("NORMAL"),
  channel: z.enum(["PHONE", "FACEBOOK", "EMAIL", "IN_PERSON", "WEB"]),
  orderId: z.string().optional().default(""),
  assigneeId: z.string().optional().default(""),
  body: z.string().trim().min(3, "Describe the issue").max(5000),
});

/** Staff open a ticket for a customer (MVP 9). */
export async function createTicketByStaff(actor: StaffActor, raw: unknown) {
  assertCan(actor, "support.manage");
  const input = staffTicketSchema.parse(raw);
  // Staff who only see assigned records keep the tickets they open.
  const scope = await linkScope(actor);
  if (!input.assigneeId && scope.limited) input.assigneeId = actor.userId;
  const { hours } = await slaHours(actor.businessId);
  return db.$transaction(async (tx) => {
    const customer = await tx.customer.findFirst({ where: { AND: [{ id: input.customerId, businessId: actor.businessId }, scope.customer] }, select: { id: true, userId: true } });
    if (!customer) throw new NotFoundError("Customer");
    const order = input.orderId ? await tx.order.findFirst({ where: { AND: [{ id: input.orderId, businessId: actor.businessId, customerId: customer.id }, scope.order] }, select: { id: true, placedByUserId: true } }) : null;
    if (input.orderId && !order) throw new ValidationError("That order does not belong to this customer.", { orderId: "Choose one of the customer's orders" });
    if (input.assigneeId && !(await tx.staffMember.findFirst({ where: { userId: input.assigneeId, businessId: actor.businessId, status: "ACTIVE" } }))) {
      throw new ValidationError("Choose an active staff member.", { assigneeId: "Choose an active staff member" });
    }
    const now = new Date();
    const ticket = await tx.supportTicket.create({
      data: {
        businessId: actor.businessId,
        number: await nextTicketNumber(tx, actor.businessId),
        subject: input.subject,
        category: input.category,
        priority: input.priority,
        channel: input.channel,
        customerId: customer.id,
        // The login on a customer record is not proof that this caller owns it; having placed the order is.
        requesterUserId: order && customer.userId && order.placedByUserId === customer.userId ? customer.userId : null,
        orderId: input.orderId || null,
        assigneeId: input.assigneeId || null,
        createdById: actor.userId,
        slaDueAt: slaDueAt(input.priority, now, hours),
        // The issue is written down by staff from a conversation: that conversation was the first response.
        firstResponseAt: now,
        messages: { create: { authorType: "STAFF", authorId: actor.userId, authorName: actor.name, body: input.body, internal: true } },
      },
    });
    await recordAudit(tx, actor, { action: "ticket.created", entityType: "SupportTicket", entityId: ticket.id, after: { number: ticket.number, category: ticket.category, priority: ticket.priority, channel: ticket.channel } });
    return ticket;
  });
}

const replySchema = z.object({
  body: z.string().trim().min(1, "Write a message").max(5000),
  internal: z.boolean().optional().default(false),
  /** After a public reply, set the ticket to "waiting on customer". */
  waitForCustomer: z.boolean().optional().default(false),
});

export async function replyAsStaff(actor: StaffActor, ticketId: string, raw: unknown) {
  assertCan(actor, "support.manage");
  const input = replySchema.parse(raw);
  const scope = await assigneeScopeWhere(actor);
  return db.$transaction(async (tx) => {
    const t = await tx.supportTicket.findFirst({ where: { id: ticketId, businessId: actor.businessId, ...scope } });
    if (!t) throw new NotFoundError("Ticket");
    if (t.status === "CLOSED") throw new DomainError("This ticket is closed. Open a new one if the customer needs more help.", "TICKET_CLOSED");
    await tx.supportMessage.create({ data: { ticketId, authorType: "STAFF", authorId: actor.userId, authorName: actor.name, body: input.body, internal: input.internal } });
    const status = ticketStatusAfterMessage(t.status, "STAFF", input.internal, input.waitForCustomer);
    await tx.supportTicket.update({
      where: { id: t.id },
      data: { status, ...(!input.internal && !t.firstResponseAt ? { firstResponseAt: new Date() } : {}), ...(!t.assigneeId ? { assigneeId: actor.userId } : {}) },
    });
    await recordAudit(tx, actor, { action: input.internal ? "ticket.internal_note" : "ticket.replied", entityType: "SupportTicket", entityId: t.id, after: { status } });
  });
}

const updateSchema = z.object({
  status: z.enum(["OPEN", "PENDING_CUSTOMER", "RESOLVED", "CLOSED"]).optional(),
  priority: z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]).optional(),
  assigneeId: z.string().optional(),
});

/** Status, priority (moves the SLA deadline while unanswered) and assignment. */
export async function updateTicket(actor: StaffActor, ticketId: string, raw: unknown) {
  assertCan(actor, "support.manage");
  const input = updateSchema.parse(raw);
  const [scope, { hours }] = await Promise.all([assigneeScopeWhere(actor), slaHours(actor.businessId)]);
  return db.$transaction(async (tx) => {
    const t = await tx.supportTicket.findFirst({ where: { id: ticketId, businessId: actor.businessId, ...scope } });
    if (!t) throw new NotFoundError("Ticket");
    const data: Prisma.SupportTicketUpdateManyMutationInput & { assigneeId?: string | null } = {};
    if (input.status && input.status !== t.status) {
      if (!canMoveTicket(t.status, input.status)) throw new DomainError(`A ticket that is "${TICKET_STATUS_LABEL[t.status]}" cannot become "${TICKET_STATUS_LABEL[input.status]}".`, "INVALID_TICKET_STATUS");
      data.status = input.status;
      if (input.status === "RESOLVED") data.resolvedAt = new Date();
      if (input.status === "CLOSED") data.closedAt = new Date();
      if (input.status === "OPEN") data.resolvedAt = null;
    }
    if (input.priority && input.priority !== t.priority) {
      data.priority = input.priority;
      if (!t.firstResponseAt) data.slaDueAt = slaDueAt(input.priority, t.createdAt, hours);
    }
    if (input.assigneeId !== undefined && (input.assigneeId || null) !== t.assigneeId) {
      if (input.assigneeId && !(await tx.staffMember.findFirst({ where: { userId: input.assigneeId, businessId: actor.businessId, status: "ACTIVE" } }))) {
        throw new ValidationError("Choose an active staff member.", { assigneeId: "Choose an active staff member" });
      }
      data.assigneeId = input.assigneeId || null;
    }
    if (Object.keys(data).length === 0) return;
    const updated = await tx.supportTicket.updateMany({ where: { id: t.id, status: t.status }, data });
    if (updated.count !== 1) throw new ConflictError("This ticket was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "ticket.updated", entityType: "SupportTicket", entityId: t.id, before: { status: t.status, priority: t.priority, assigneeId: t.assigneeId }, after: data });
  });
}

/** Staff a ticket can be escalated to: active, and allowed to handle tickets. */
export async function listEscalationTargets(actor: StaffActor) {
  assertCan(actor, "support.manage");
  const staff = await db.staffMember.findMany({
    where: { businessId: actor.businessId, status: "ACTIVE", user: { status: "ACTIVE" }, userId: { not: actor.userId } },
    orderBy: { user: { name: "asc" } },
    select: { userId: true, user: { select: { name: true } }, role: { select: { key: true, name: true, permissions: true } } },
  });
  return staff.filter((s) => s.role.key === OWNER_ROLE_KEY || s.role.permissions.includes("support.manage")).map((s) => ({ id: s.userId, label: `${s.user.name} (${s.role.name})` }));
}

const escalateSchema = z.object({ assigneeId: z.string().min(1, "Choose who takes over"), reason: z.string().trim().min(5, "Say why, so they can act on it").max(500) });

/**
 * Hands an open ticket to someone else with a reason: priority goes up, the reason is kept as an internal
 * note, and the new assignee gets a follow-up due within the urgent response time.
 */
export async function escalateTicket(actor: StaffActor, ticketId: string, raw: unknown): Promise<void> {
  assertCan(actor, "support.manage");
  const input = escalateSchema.parse(raw);
  const [scope, targets] = await Promise.all([assigneeScopeWhere(actor), listEscalationTargets(actor)]);
  const target = targets.find((t) => t.id === input.assigneeId);
  if (!target) throw new ValidationError("Choose someone who handles tickets.", { assigneeId: "Choose someone who handles tickets" });
  const { hours } = await slaHours(actor.businessId);
  await db.$transaction(async (tx) => {
    const t = await tx.supportTicket.findFirst({ where: { id: ticketId, businessId: actor.businessId, ...scope } });
    if (!t) throw new NotFoundError("Ticket");
    if (!isTicketOpen(t.status)) throw new DomainError("Only open tickets can be escalated.", "TICKET_CLOSED");
    if (t.assigneeId === target.id) throw new ValidationError("This person already has the ticket.", { assigneeId: "Already the assignee" });
    const priority = escalatedPriority(t.priority);
    const updated = await tx.supportTicket.updateMany({
      where: { id: t.id, status: t.status, assigneeId: t.assigneeId, priority: t.priority },
      data: { assigneeId: target.id, priority, ...(t.firstResponseAt ? {} : { slaDueAt: slaDueAt(priority, t.createdAt, hours) }) },
    });
    if (updated.count !== 1) throw new ConflictError("This ticket was just changed by someone else. Reload and try again.");
    await tx.supportMessage.create({ data: { ticketId: t.id, authorType: "STAFF", authorId: actor.userId, authorName: actor.name, body: `Escalated to ${target.label}: ${input.reason}`, internal: true } });
    await tx.followUpTask.create({
      data: { businessId: actor.businessId, title: `Escalated: ${t.number} ${t.subject}`.slice(0, 160), notes: input.reason, dueAt: new Date(Date.now() + hours.URGENT * 3_600_000), assigneeId: target.id, ticketId: t.id, customerId: t.customerId, createdById: actor.userId },
    });
    await recordAudit(tx, actor, { action: "ticket.escalated", entityType: "SupportTicket", entityId: t.id, before: { priority: t.priority, assigneeId: t.assigneeId }, after: { priority, assigneeId: target.id }, reason: input.reason });
  });
}

export interface TicketFilters {
  status?: string;
  mine?: boolean;
  q?: string;
  page?: number;
}

export async function listTickets(actor: StaffActor, filters: TicketFilters) {
  assertCan(actor, "support.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const q = filters.q?.trim();
  const statusFilter: Prisma.SupportTicketWhereInput =
    filters.status === "all" ? {} : (Object.keys(TICKET_STATUS_LABEL) as TicketStatus[]).includes(filters.status as TicketStatus) ? { status: filters.status as TicketStatus } : { status: { in: ["OPEN", "PENDING_CUSTOMER"] } };
  const scope = await assigneeScopeWhere(actor);
  const where: Prisma.SupportTicketWhereInput = {
    businessId: actor.businessId,
    ...statusFilter,
    ...(filters.mine ? { assigneeId: actor.userId } : scope),
    ...(q ? { OR: [{ number: { contains: q, mode: "insensitive" } }, { subject: { contains: q, mode: "insensitive" } }, { customer: { name: { contains: q, mode: "insensitive" } } }] } : {}),
  };
  const [rows, total, groups] = await Promise.all([
    db.supportTicket.findMany({
      where,
      orderBy: [{ slaDueAt: "asc" }],
      skip: (page - 1) * TICKETS_PAGE_SIZE,
      take: TICKETS_PAGE_SIZE,
      include: { customer: { select: { id: true, name: true } }, requester: { select: { name: true } }, assignee: { select: { name: true } }, order: { select: { id: true, number: true } }, _count: { select: { messages: true } } },
    }),
    db.supportTicket.count({ where }),
    db.supportTicket.groupBy({ by: ["status"], where: { businessId: actor.businessId, ...scope }, _count: { _all: true } }),
  ]);
  return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / TICKETS_PAGE_SIZE)), counts: Object.fromEntries(groups.map((g) => [g.status, g._count._all])) as Partial<Record<TicketStatus, number>> };
}

export async function getTicket(actor: StaffActor, ticketId: string) {
  assertCan(actor, "support.view");
  const t = await db.supportTicket.findFirst({
    where: { id: ticketId, businessId: actor.businessId, ...(await assigneeScopeWhere(actor)) },
    include: {
      messages: { orderBy: { createdAt: "asc" } },
      customer: { select: { id: true, name: true, phoneE164: true, email: true } },
      requester: { select: { name: true, email: true } },
      assignee: { select: { id: true, name: true } },
      order: { select: { id: true, number: true, status: true } },
      calls: { orderBy: { createdAt: "desc" } },
      tasks: { orderBy: { dueAt: "asc" }, include: { assignee: { select: { name: true } } } },
    },
  });
  if (!t) throw new NotFoundError("Ticket");
  const pii = can(actor, "customers.pii");
  const phone = t.customer?.phoneE164 ?? null;
  const email = t.customer?.email ?? t.requester?.email ?? null;
  const messages = pii ? t.messages : t.messages.map((m) => (m.authorType === "CUSTOMER" ? { ...m, body: maskContactBlock(m.body) } : m));
  return { ...t, messages, phoneDisplay: phone ? (pii ? phone : maskPhone(phone)) : null, emailDisplay: email ? (pii ? email : maskEmail(email)) : null };
}

// ── Customer side (/account/support) ───────────────────────────────────────

export const customerTicketSchema = z.object({
  subject: z.string().trim().min(3, "Enter a subject").max(160),
  category: z.enum(CATEGORIES),
  orderNumber: z.string().trim().max(40).optional().default(""),
  body: z.string().trim().min(10, "Tell us a little more (at least 10 characters)").max(5000),
});

/**
 * A signed-in customer raises a ticket. It links to their own customer record when one exists;
 * an account is never attached to someone else's customer record by phone (D-033). Orders are
 * looked up among the user's own orders only (IDOR-safe).
 */
export async function createTicketByCustomer(businessId: string, user: { id: string; name: string }, raw: unknown) {
  const input = customerTicketSchema.parse(raw);
  await consumeRateLimit(db, RATE_LIMITS.ticketByUser, user.id);
  const { hours } = await slaHours(businessId);
  return db.$transaction(async (tx) => {
    const own = await tx.customer.findUnique({ where: { userId: user.id }, select: { id: true, businessId: true } });
    const order = input.orderNumber
      ? await tx.order.findFirst({ where: { businessId, number: input.orderNumber, placedByUserId: user.id }, select: { id: true, customerId: true } })
      : null;
    if (input.orderNumber && !order) throw new ValidationError("We could not find that order in your account.", { orderNumber: "Choose one of your orders" });
    const now = new Date();
    const ticket = await tx.supportTicket.create({
      data: {
        businessId,
        number: await nextTicketNumber(tx, businessId),
        subject: input.subject,
        category: input.category,
        priority: "NORMAL",
        channel: "WEB",
        customerId: own && own.businessId === businessId ? own.id : null,
        requesterUserId: user.id,
        orderId: order?.id ?? null,
        slaDueAt: slaDueAt("NORMAL", now, hours),
        messages: { create: { authorType: "CUSTOMER", authorId: user.id, authorName: user.name, body: input.body } },
      },
    });
    await tx.auditLog.create({ data: { businessId, actorType: "CUSTOMER", actorId: user.id, action: "ticket.created", entityType: "SupportTicket", entityId: ticket.id, after: { number: ticket.number, category: ticket.category } } });
    return ticket;
  });
}

/**
 * Ownership (D-033): the account raised it, or staff opened it about an order the account placed. Never through
 * the customer record, and not for tickets staff opened earlier in the name of the login on that record.
 */
function ownTicketWhere(businessId: string, userId: string): Prisma.SupportTicketWhereInput {
  return { businessId, requesterUserId: userId, OR: [{ createdById: null }, { order: { placedByUserId: userId } }] };
}

export async function listTicketsForUser(businessId: string, userId: string) {
  return db.supportTicket.findMany({
    where: ownTicketWhere(businessId, userId),
    orderBy: { updatedAt: "desc" },
    take: 100,
    select: { id: true, number: true, subject: true, status: true, category: true, createdAt: true, updatedAt: true, order: { select: { number: true } } },
  });
}

/** Thread for the customer: internal staff notes are never included. */
export async function getTicketForUser(businessId: string, userId: string, number: string) {
  return db.supportTicket.findFirst({
    where: { ...ownTicketWhere(businessId, userId), number },
    select: {
      id: true, number: true, subject: true, status: true, category: true, createdAt: true,
      order: { select: { number: true } },
      messages: { where: { internal: false }, orderBy: { createdAt: "asc" }, select: { id: true, authorType: true, authorName: true, body: true, createdAt: true } },
    },
  });
}

const customerReplySchema = z.object({ body: z.string().trim().min(1, "Write a message").max(5000) });

export async function replyAsCustomer(businessId: string, user: { id: string; name: string }, number: string, raw: unknown) {
  const { body } = customerReplySchema.parse(raw);
  await consumeRateLimit(db, RATE_LIMITS.ticketByUser, user.id);
  return db.$transaction(async (tx) => {
    const t = await tx.supportTicket.findFirst({ where: { ...ownTicketWhere(businessId, user.id), number } });
    if (!t) throw new NotFoundError("Ticket");
    if (t.status === "CLOSED") throw new DomainError("This conversation is closed. Please open a new request.", "TICKET_CLOSED");
    await tx.supportMessage.create({ data: { ticketId: t.id, authorType: "CUSTOMER", authorId: user.id, authorName: user.name, body } });
    await tx.supportTicket.update({ where: { id: t.id }, data: { status: ticketStatusAfterMessage(t.status, "CUSTOMER", false, false), resolvedAt: null } });
  });
}

// ── Public contact form (/contact) ─────────────────────────────────────────

export const contactFormSchema = z
  .object({
    name: z.string().trim().min(2, "Enter your name").max(100),
    phone: z.string().trim().max(30).optional().default(""),
    email: z.union([z.literal(""), z.email("Enter a valid email address").max(254)]).optional().default(""),
    subject: z.string().trim().min(3, "Enter a subject").max(160),
    category: z.enum(CATEGORIES),
    orderNumber: z.string().trim().max(40).optional().default(""),
    body: z.string().trim().min(10, "Tell us a little more (at least 10 characters)").max(4000),
  })
  .superRefine((v, ctx) => {
    if (!v.phone && !v.email) ctx.addIssue({ code: "custom", path: ["phone"], message: "Enter a phone number or an email address" });
    if (v.phone && !normalizeBdMobile(v.phone).ok) ctx.addIssue({ code: "custom", path: ["phone"], message: "Enter a valid Bangladesh mobile number, e.g. 01712345678" });
  });

/** Single-line value for the contact block (no forged extra lines). */
const oneLine = (value: string) => value.replace(/\s+/g, " ");

/**
 * Anyone can write to the store. The ticket links to a customer record only for a signed-in account's own
 * record, never by the phone or email typed here (D-033); those are written in the first message for staff.
 * An order is linked only when it belongs to the signed-in account; otherwise its number is only text.
 */
export async function createTicketFromContactForm(businessId: string, user: { id: string; name: string } | null, raw: unknown, ip: string) {
  const input = contactFormSchema.parse(raw);
  await consumeRateLimit(db, RATE_LIMITS.contactByIp, ip);
  const phone = input.phone ? normalizeBdMobile(input.phone) : null;
  const { hours } = await slaHours(businessId);
  return db.$transaction(async (tx) => {
    const own = user ? await tx.customer.findUnique({ where: { userId: user.id }, select: { id: true, businessId: true } }) : null;
    const orderNumber = oneLine(input.orderNumber).toUpperCase();
    const order =
      user && orderNumber
        ? await tx.order.findFirst({ where: { businessId, number: orderNumber, placedByUserId: user.id }, select: { id: true } })
        : null;
    const contact = [
      `Name: ${oneLine(input.name)}`,
      ...(phone?.ok ? [`Phone: ${phone.national}`] : []),
      ...(input.email ? [`Email: ${input.email.toLowerCase()}`] : []),
      ...(orderNumber ? [`Order: ${orderNumber}${order ? "" : " (as typed, not verified)"}`] : []),
    ].join("\n");
    const now = new Date();
    const ticket = await tx.supportTicket.create({
      data: {
        businessId,
        number: await nextTicketNumber(tx, businessId),
        subject: input.subject,
        category: input.category,
        priority: "NORMAL",
        channel: "WEB",
        customerId: own && own.businessId === businessId ? own.id : null,
        requesterUserId: user?.id ?? null,
        orderId: order?.id ?? null,
        slaDueAt: slaDueAt("NORMAL", now, hours),
        messages: {
          create: [
            { authorType: "CUSTOMER", authorId: user?.id ?? null, authorName: user?.name ?? `${oneLine(input.name)} (guest)`, body: `${contact}\n\n${input.body}`, createdAt: now },
            // A guest has no account to read replies in, so staff are told to call or write instead.
            ...(user
              ? []
              : [{ authorType: "SYSTEM" as const, authorName: "Contact form", body: "Sent by a guest. Replies written here do not reach them: use the phone or email above.", internal: true, createdAt: new Date(now.getTime() + 1) }]),
          ],
        },
      },
    });
    await tx.auditLog.create({
      data: {
        businessId,
        actorType: "CUSTOMER",
        actorId: user?.id ?? null,
        action: "ticket.created",
        entityType: "SupportTicket",
        entityId: ticket.id,
        after: { number: ticket.number, category: ticket.category, source: "contact_form", guest: !user },
      },
    });
    return ticket;
  });
}

/** Customer wording for ticket states. */
export const CUSTOMER_TICKET_STATUS = { OPEN: { label: "We're on it", tone: "warning" }, PENDING_CUSTOMER: { label: "Waiting for your reply", tone: "info" }, RESOLVED: { label: "Resolved", tone: "success" }, CLOSED: { label: "Closed", tone: "neutral" } } as const;
