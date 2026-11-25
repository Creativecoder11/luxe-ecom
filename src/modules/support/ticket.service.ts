import "server-only";
import { z } from "zod";
import type { Prisma, TicketPriority, TicketStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { formatDocumentNumber, nextSequenceValue } from "@/lib/db/sequence";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { maskPhone } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { maskEmail, canMoveTicket, slaDueAt, ticketStatusAfterMessage } from "@/modules/crm/rules";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";

type Tx = Prisma.TransactionClient;

export const TICKETS_PAGE_SIZE = 50;
export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = { OPEN: "Open", PENDING_CUSTOMER: "Waiting on customer", RESOLVED: "Resolved", CLOSED: "Closed" };
export const TICKET_PRIORITY_LABEL: Record<TicketPriority, string> = { LOW: "Low", NORMAL: "Normal", HIGH: "High", URGENT: "Urgent" };
export const TICKET_CATEGORY_LABEL = { ORDER: "Order", DELIVERY: "Delivery", RETURN: "Return / refund", PAYMENT: "Payment", PRODUCT: "Product question", ACCOUNT: "Account", OTHER: "Other" } as const;
export const TICKET_CHANNEL_LABEL = { WEB: "Website", PHONE: "Phone", FACEBOOK: "Facebook", EMAIL: "Email", IN_PERSON: "In person" } as const;

const CATEGORIES = ["ORDER", "DELIVERY", "RETURN", "PAYMENT", "PRODUCT", "ACCOUNT", "OTHER"] as const;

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
  return db.$transaction(async (tx) => {
    const customer = await tx.customer.findFirst({ where: { id: input.customerId, businessId: actor.businessId }, select: { id: true, userId: true } });
    if (!customer) throw new NotFoundError("Customer");
    if (input.orderId && !(await tx.order.findFirst({ where: { id: input.orderId, businessId: actor.businessId, customerId: customer.id }, select: { id: true } }))) {
      throw new ValidationError("That order does not belong to this customer.", { orderId: "Choose one of the customer's orders" });
    }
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
        requesterUserId: customer.userId,
        orderId: input.orderId || null,
        assigneeId: input.assigneeId || null,
        createdById: actor.userId,
        slaDueAt: slaDueAt(input.priority, now),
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
  return db.$transaction(async (tx) => {
    const t = await tx.supportTicket.findFirst({ where: { id: ticketId, businessId: actor.businessId } });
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
  return db.$transaction(async (tx) => {
    const t = await tx.supportTicket.findFirst({ where: { id: ticketId, businessId: actor.businessId } });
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
      if (!t.firstResponseAt) data.slaDueAt = slaDueAt(input.priority, t.createdAt);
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
  const where: Prisma.SupportTicketWhereInput = {
    businessId: actor.businessId,
    ...statusFilter,
    ...(filters.mine ? { assigneeId: actor.userId } : {}),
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
    db.supportTicket.groupBy({ by: ["status"], where: { businessId: actor.businessId }, _count: { _all: true } }),
  ]);
  return { rows, total, page, pageCount: Math.max(1, Math.ceil(total / TICKETS_PAGE_SIZE)), counts: Object.fromEntries(groups.map((g) => [g.status, g._count._all])) as Partial<Record<TicketStatus, number>> };
}

export async function getTicket(actor: StaffActor, ticketId: string) {
  assertCan(actor, "support.view");
  const t = await db.supportTicket.findFirst({
    where: { id: ticketId, businessId: actor.businessId },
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
  return { ...t, phoneDisplay: phone ? (pii ? phone : maskPhone(phone)) : null, emailDisplay: email ? (pii ? email : maskEmail(email)) : null };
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
  return db.$transaction(async (tx) => {
    const own = await tx.customer.findUnique({ where: { userId: user.id }, select: { id: true, businessId: true } });
    const order = input.orderNumber
      ? await tx.order.findFirst({ where: { businessId, number: input.orderNumber, OR: [{ placedByUserId: user.id }, { customer: { userId: user.id } }] }, select: { id: true, customerId: true } })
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
        slaDueAt: slaDueAt("NORMAL", now),
        messages: { create: { authorType: "CUSTOMER", authorId: user.id, authorName: user.name, body: input.body } },
      },
    });
    await tx.auditLog.create({ data: { businessId, actorType: "CUSTOMER", actorId: user.id, action: "ticket.created", entityType: "SupportTicket", entityId: ticket.id, after: { number: ticket.number, category: ticket.category } } });
    return ticket;
  });
}

/** Ownership: the account raised it, or it is on the account's own customer record. */
function ownTicketWhere(businessId: string, userId: string): Prisma.SupportTicketWhereInput {
  return { businessId, OR: [{ requesterUserId: userId }, { customer: { userId } }] };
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
  return db.$transaction(async (tx) => {
    const t = await tx.supportTicket.findFirst({ where: { ...ownTicketWhere(businessId, user.id), number } });
    if (!t) throw new NotFoundError("Ticket");
    if (t.status === "CLOSED") throw new DomainError("This conversation is closed. Please open a new request.", "TICKET_CLOSED");
    await tx.supportMessage.create({ data: { ticketId: t.id, authorType: "CUSTOMER", authorId: user.id, authorName: user.name, body } });
    await tx.supportTicket.update({ where: { id: t.id }, data: { status: ticketStatusAfterMessage(t.status, "CUSTOMER", false, false), resolvedAt: null } });
  });
}

/** Customer wording for ticket states. */
export const CUSTOMER_TICKET_STATUS = { OPEN: { label: "We're on it", tone: "warning" }, PENDING_CUSTOMER: { label: "Waiting for your reply", tone: "info" }, RESOLVED: { label: "Resolved", tone: "success" }, CLOSED: { label: "Closed", tone: "neutral" } } as const;
