import "server-only";
import { z } from "zod";
import type { CallDisposition, Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { maskPhone, normalizeBdMobile } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { findCustomerByPhone } from "@/modules/crm/customer-360";
import { callOutcomePlan, sortQueue, UNREACHED } from "@/modules/crm/rules";
import { createTaskTx, parseDhakaDateTime } from "@/modules/crm/work.service";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope, linkableCustomerId, linkScope, orderScopeWhere, scopedAssignees } from "@/modules/identity/scope";
import { applyOrderTransition } from "@/modules/orders/order-workflow";

export const DISPOSITION_LABEL: Record<CallDisposition, string> = {
  CONFIRMED: "Confirmed the order",
  NO_ANSWER: "No answer",
  BUSY: "Busy",
  SWITCHED_OFF: "Phone switched off",
  WRONG_NUMBER: "Wrong number",
  CALL_BACK: "Asked to call back",
  CANCEL_REQUESTED: "Wants to cancel",
  RESOLVED: "Issue resolved",
  INFO_GIVEN: "Information given",
  OTHER: "Other",
};

export const callSchema = z.object({
  phone: z.string().trim().max(30).optional().default(""),
  direction: z.enum(["INBOUND", "OUTBOUND"]),
  disposition: z.enum(["CONFIRMED", "NO_ANSWER", "BUSY", "SWITCHED_OFF", "WRONG_NUMBER", "CALL_BACK", "CANCEL_REQUESTED", "RESOLVED", "INFO_GIVEN", "OTHER"]),
  summary: z.string().trim().max(1000).optional().default(""),
  durationMinutes: z.string().trim().max(5).optional().default(""),
  /** datetime-local (Asia/Dhaka); required for CALL_BACK. */
  callbackAt: z.string().optional().default(""),
  customerId: z.string().optional().default(""),
  orderId: z.string().optional().default(""),
  ticketId: z.string().optional().default(""),
  leadId: z.string().optional().default(""),
});

/**
 * Logs a call (MVP 9). Manual only: no dialer. The phone defaults to the linked order/customer/lead,
 * and the customer is found by phone when not given, so calls land on the one customer timeline.
 * A CONFIRMED call on a pending order also confirms the order (needs orders.update); CALL_BACK
 * creates a follow-up task for the agent. Cancelling is never automatic.
 */
export async function logCall(actor: StaffActor, raw: unknown) {
  assertCan(actor, "support.manage");
  const input = callSchema.parse(raw);
  const b = actor.businessId;
  if (input.orderId) await assertOrderInScope(actor, input.orderId);
  const scope = await linkScope(actor);
  return db.$transaction(async (tx) => {
    const [order, ticket, lead, customerById] = await Promise.all([
      input.orderId ? tx.order.findFirst({ where: { AND: [{ id: input.orderId, businessId: b }, scope.order] }, select: { id: true, number: true, status: true, customerId: true, contactPhoneE164: true } }) : null,
      input.ticketId ? tx.supportTicket.findFirst({ where: { id: input.ticketId, businessId: b, ...scope.assigned }, select: { id: true, number: true, customerId: true, firstResponseAt: true } }) : null,
      input.leadId ? tx.lead.findFirst({ where: { id: input.leadId, businessId: b, ...scope.assigned }, select: { id: true, number: true, customerId: true, phoneE164: true, stage: true } }) : null,
      input.customerId ? tx.customer.findFirst({ where: { AND: [{ id: input.customerId, businessId: b }, scope.customer] }, select: { id: true, phoneE164: true } }) : null,
    ]);
    if ((input.orderId && !order) || (input.ticketId && !ticket) || (input.leadId && !lead) || (input.customerId && !customerById)) throw new NotFoundError("Linked record");

    let phoneE164 = order?.contactPhoneE164 ?? lead?.phoneE164 ?? customerById?.phoneE164 ?? null;
    if (input.phone) {
      const p = normalizeBdMobile(input.phone);
      if (!p.ok) throw new ValidationError("Enter a valid Bangladesh mobile number.", { phone: "Enter a valid Bangladesh mobile number" });
      phoneE164 = p.e164;
    }
    if (!phoneE164) throw new ValidationError("Enter the phone number you called or that called you.", { phone: "Enter a phone number" });
    const customerId = customerById?.id ?? order?.customerId ?? ticket?.customerId ?? lead?.customerId ?? (await linkableCustomerId(tx, actor, scope, await findCustomerByPhone(tx, b, phoneE164)));

    const plan = callOutcomePlan(input.disposition, order?.status === "PENDING_CONFIRMATION");
    let callbackAt: Date | null = null;
    if (plan.needsCallbackTime) {
      if (!input.callbackAt) throw new ValidationError("Choose when to call back.", { callbackAt: "Choose a time" });
      callbackAt = parseDhakaDateTime(input.callbackAt, "callbackAt");
      if (callbackAt.getTime() <= Date.now()) throw new ValidationError("The callback time must be in the future.", { callbackAt: "Choose a future time" });
    }
    if (plan.confirmOrder && !can(actor, "orders.update")) throw new ForbiddenError("orders.update");
    const minutes = input.durationMinutes ? Number(input.durationMinutes) : null;
    if (minutes !== null && (!Number.isFinite(minutes) || minutes < 0 || minutes > 600)) throw new ValidationError("Enter the call length in minutes.", { durationMinutes: "Enter 0–600 minutes" });

    const call = await tx.callLog.create({
      data: {
        businessId: b,
        phoneE164,
        direction: input.direction,
        disposition: input.disposition,
        summary: input.summary || null,
        durationSeconds: minutes === null ? null : Math.round(minutes * 60),
        callbackAt,
        customerId,
        orderId: order?.id ?? null,
        ticketId: ticket?.id ?? null,
        leadId: lead?.id ?? null,
        agentId: actor.userId,
        agentName: actor.name,
      },
    });

    if (plan.confirmOrder && order) {
      await applyOrderTransition(tx, { kind: "staff", actor }, order.id, { to: "CONFIRMED", note: `Confirmed by phone (${actor.name})${input.summary ? ` · ${input.summary}` : ""}` });
    }
    if (callbackAt) {
      await createTaskTx(tx, actor, scope, {
        title: `Call back${order ? ` about ${order.number}` : ticket ? ` about ${ticket.number}` : lead ? ` (${lead.number})` : ""}`,
        notes: input.summary || undefined,
        dueAt: callbackAt,
        assigneeId: actor.userId,
        customerId: customerId ?? undefined,
        orderId: order?.id,
        ticketId: ticket?.id,
        leadId: lead?.id,
      });
    }
    // Reaching a NEW lead by phone moves it to CONTACTED.
    if (lead && lead.stage === "NEW" && !UNREACHED.has(input.disposition) && input.disposition !== "WRONG_NUMBER") {
      await tx.lead.update({ where: { id: lead.id }, data: { stage: "CONTACTED" } });
    }
    if (ticket && !ticket.firstResponseAt && input.direction === "OUTBOUND" && !UNREACHED.has(input.disposition)) {
      await tx.supportTicket.update({ where: { id: ticket.id }, data: { firstResponseAt: new Date() } });
    }
    await recordAudit(tx, actor, {
      action: "call.logged",
      entityType: "CallLog",
      entityId: call.id,
      after: { disposition: input.disposition, direction: input.direction, order: order?.number ?? null, ticket: ticket?.number ?? null, lead: lead?.number ?? null, confirmedOrder: plan.confirmOrder, callbackAt },
    });
    return { call, confirmedOrder: plan.confirmOrder, suggestCancel: plan.suggestCancel, callbackTask: !!callbackAt };
  }, HEAVY_TRANSACTION);
}

export const CALLS_PAGE_SIZE = 50;

export async function listCalls(actor: StaffActor, filters: { mine?: boolean; disposition?: string; q?: string; page?: number }) {
  assertCan(actor, "support.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const disposition = (Object.keys(DISPOSITION_LABEL) as CallDisposition[]).includes(filters.disposition as CallDisposition) ? (filters.disposition as CallDisposition) : undefined;
  const pii = can(actor, "customers.pii");
  const q = filters.q?.trim();
  const phone = q ? normalizeBdMobile(q) : null;
  const contains = { contains: q, mode: "insensitive" as const };
  const assignees = filters.mine ? [actor.userId] : await scopedAssignees(actor);
  const where: Prisma.CallLogWhereInput = {
    businessId: actor.businessId,
    ...(assignees ? { agentId: { in: assignees } } : {}),
    ...(disposition ? { disposition } : {}),
    // A phone matches only in full, so a masked number cannot be guessed digit by digit.
    ...(q ? { OR: [{ customer: { name: contains } }, { order: { number: contains } }, { ticket: { number: contains } }, { lead: { number: contains } }, ...(phone?.ok ? [{ phoneE164: phone.e164 }] : [])] } : {}),
  };
  const [rows, total] = await Promise.all([
    db.callLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * CALLS_PAGE_SIZE,
      take: CALLS_PAGE_SIZE,
      include: { customer: { select: { id: true, name: true } }, order: { select: { id: true, number: true } }, ticket: { select: { id: true, number: true } }, lead: { select: { id: true, number: true } } },
    }),
    db.callLog.count({ where }),
  ]);
  return { rows: rows.map((c) => ({ ...c, phoneDisplay: pii ? c.phoneE164 : maskPhone(c.phoneE164) })), total, page, pageCount: Math.max(1, Math.ceil(total / CALLS_PAGE_SIZE)) };
}

/**
 * Confirmation-call queue (WP5.3, Gate 4 integration): every order awaiting confirmation with its
 * call attempts, in work order (needs a decision → due → scheduled callback → waiting to retry).
 */
export async function getConfirmationQueue(actor: StaffActor, now = new Date()) {
  assertCan(actor, "support.view");
  assertCan(actor, "orders.view");
  const orders = await db.order.findMany({
    where: { AND: [{ businessId: actor.businessId, status: "PENDING_CONFIRMATION" }, await orderScopeWhere(actor)] },
    orderBy: { placedAt: "asc" },
    take: 300,
    select: {
      id: true, number: true, source: true, placedAt: true, totalMinor: true, currency: true, contactName: true, contactPhoneE164: true, customerNote: true, customerId: true,
      calls: { orderBy: { createdAt: "desc" }, select: { disposition: true, createdAt: true, callbackAt: true, agentName: true, summary: true } },
    },
  });
  const pii = can(actor, "customers.pii");
  const entries = orders.map((o) => {
    const last = o.calls[0];
    return {
      ...o,
      orderId: o.id,
      attempts: o.calls.length,
      unreached: o.calls.filter((c) => UNREACHED.has(c.disposition)).length,
      lastCallAt: last?.createdAt ?? null,
      lastDisposition: last?.disposition ?? null,
      callbackAt: last?.callbackAt ?? null,
      lastSummary: last ? `${DISPOSITION_LABEL[last.disposition]} · ${last.agentName} · ${formatDateTime(last.createdAt)}${last.summary ? ` · ${last.summary}` : ""}` : null,
      phoneDisplay: pii ? o.contactPhoneE164 : maskPhone(o.contactPhoneE164),
    };
  });
  return sortQueue(entries, now);
}

