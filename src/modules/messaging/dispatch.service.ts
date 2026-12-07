import "server-only";
import { createHash } from "node:crypto";
import { Prisma, type DispatchStatus, type MessageChannel } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { formatMoney } from "@/lib/money";
import { getEmailSender } from "@/integrations/email";
import { messagingProviderSwitchedOn } from "@/integrations/provider-gate";
import { getSmsSender } from "@/integrations/sms";
import { consentAllows, maskRecipient, recipientFor, type ConsentRow } from "./consent";
import { messageIntentFor, type MessageIntent } from "./events";
import { DEFAULT_TEMPLATES, renderTemplate, type TemplateContent } from "./templates";

const CHANNELS: readonly MessageChannel[] = ["SMS", "EMAIL"];

/**
 * One unified view of the two senders (both ports report NOT_SENT/UNCONFIGURED without a provider).
 * Configured means credentials, INTEGRATIONS_ENABLED and a SANDBOX/ACTIVE provider row (D-055).
 */
async function senderFor(channel: MessageChannel, businessId: string) {
  if (channel === "SMS") {
    const s = getSmsSender();
    const configured = s.isConfigured() && (await messagingProviderSwitchedOn(channel, s.provider, businessId));
    return { provider: s.provider, configured, send: (to: string, _subject: string | null, text: string) => s.send({ to, text }) };
  }
  const e = getEmailSender();
  const configured = e.isConfigured() && (await messagingProviderSwitchedOn(channel, e.provider, businessId));
  return { provider: e.provider, configured, send: (to: string, subject: string | null, text: string, idempotencyKey?: string) => e.send({ to, subject: subject ?? "", text, idempotencyKey }) };
}

export async function messagingProviderConfigured(channel: MessageChannel, businessId: string): Promise<boolean> {
  return (await senderFor(channel, businessId)).configured;
}

/** Set on a QUEUED marketing dispatch while it is handed to the provider, so it is never sent twice. */
export const SENDING_MARK = "Sending started; no outcome recorded yet.";

async function logStatus(dispatchId: string, status: DispatchStatus, detail: string | null) {
  await db.messageDispatchEvent.create({ data: { dispatchId, status, detail: detail?.slice(0, 500) ?? null } });
}

async function resolveTemplate(businessId: string, event: MessageIntent["event"], channel: MessageChannel, locale: string) {
  const rows = await db.notificationTemplate.findMany({ where: { businessId, event, channel, locale: { in: [...new Set([locale, "en"])] } } });
  const row = rows.find((r) => r.locale === locale) ?? rows.find((r) => r.locale === "en") ?? null;
  if (row) return { id: row.id, version: row.version, active: row.active, purpose: row.purpose, content: { subject: row.subject, body: row.body } as TemplateContent, locale: row.locale };
  return { id: null, version: null, active: true, purpose: "TRANSACTIONAL" as const, content: DEFAULT_TEMPLATES[event][channel], locale: "en" };
}

/** Contact and consents of the customer a dispatch without an order goes to. */
async function customerContact(businessId: string, customerId: string | null) {
  if (!customerId) return null;
  const c = await db.customer.findFirst({ where: { id: customerId, businessId }, select: { phoneE164: true, email: true, consents: { select: { channel: true, purpose: true, granted: true } } } });
  return c ? { phoneE164: c.phoneE164, email: c.email, consents: c.consents as ConsentRow[] } : null;
}

/**
 * Tries to deliver a QUEUED or FAILED dispatch. Without a configured provider the result is
 * UNCONFIGURED, never SENT (MVP 11; a database CHECK also refuses SENT without a provider id).
 * Throws on a provider failure so the outbox retries the event with backoff.
 */
export async function attemptDelivery(dispatchId: string): Promise<DispatchStatus> {
  const d = await db.messageDispatch.findUniqueOrThrow({ where: { id: dispatchId } });
  if (d.status !== "QUEUED" && d.status !== "FAILED") return d.status;
  const campaign = d.purpose === "MARKETING" && !d.orderId;
  const contact = d.orderId ? null : await customerContact(d.businessId, d.customerId);
  // Marketing consent is re-checked at the moment of sending (FR-MSG-02), also on a staff retry.
  if (campaign && !consentAllows(contact?.consents ?? [], d.channel, "MARKETING")) {
    await db.messageDispatch.update({ where: { id: d.id }, data: { status: "SKIPPED_NO_CONSENT" } });
    await logStatus(d.id, "SKIPPED_NO_CONSENT", "No marketing consent at delivery time.");
    return "SKIPPED_NO_CONSENT" as const;
  }
  const sender = await senderFor(d.channel, d.businessId);
  if (!sender.configured || !d.renderedBody) {
    await db.messageDispatch.update({ where: { id: d.id }, data: { status: "UNCONFIGURED", provider: sender.provider } });
    await logStatus(d.id, "UNCONFIGURED", `No ${d.channel === "SMS" ? "SMS" : "email"} provider is configured. Nothing was sent.`);
    return "UNCONFIGURED" as const;
  }
  const order = d.orderId ? await db.order.findUnique({ where: { id: d.orderId }, select: { contactPhoneE164: true, contactEmail: true } }) : null;
  const to = order ? recipientFor(d.channel, { phoneE164: order.contactPhoneE164, email: order.contactEmail }) : contact ? recipientFor(d.channel, contact) : null;
  if (!to) {
    await db.messageDispatch.update({ where: { id: d.id }, data: { status: "SKIPPED_NO_RECIPIENT" } });
    await logStatus(d.id, "SKIPPED_NO_RECIPIENT", "No valid recipient at delivery time.");
    return "SKIPPED_NO_RECIPIENT" as const;
  }
  if (campaign) {
    // At most one send: a concurrent run or a crash mid-send leaves the mark, which is never resent by itself.
    if (d.status === "QUEUED" && d.lastError === SENDING_MARK) return d.status;
    const claim = await db.messageDispatch.updateMany({ where: { id: d.id, status: d.status, updatedAt: d.updatedAt }, data: { status: "QUEUED", lastError: SENDING_MARK } });
    if (claim.count !== 1) return d.status;
  }
  const result = await sender.send(to, d.renderedSubject, d.renderedBody, campaign ? `${d.dedupKey}:${d.attempts}` : undefined);
  if (result.status === "SENT") {
    await db.messageDispatch.update({ where: { id: d.id }, data: { status: "SENT", provider: result.provider, providerMessageId: result.providerMessageId, sentAt: new Date(), attempts: { increment: 1 }, lastError: null } });
    await logStatus(d.id, "SENT", `Accepted by ${result.provider} (${result.providerMessageId}).`);
    return "SENT" as const;
  }
  if (result.reason === "UNCONFIGURED") {
    await db.messageDispatch.update({ where: { id: d.id }, data: { status: "UNCONFIGURED", provider: result.provider, attempts: { increment: 1 }, ...(campaign ? { lastError: null } : {}) } });
    await logStatus(d.id, "UNCONFIGURED", "The provider reported it is not configured. Nothing was sent.");
    return "UNCONFIGURED" as const;
  }
  await db.messageDispatch.update({ where: { id: d.id }, data: { status: "FAILED", provider: result.provider, failedAt: new Date(), attempts: { increment: 1 }, lastError: result.detail?.slice(0, 500) ?? "Provider error" } });
  await logStatus(d.id, "FAILED", result.detail ?? "Provider error");
  throw new Error(`${d.channel} delivery failed: ${result.detail ?? "provider error"}`);
}

interface OutboxEventLike {
  id: string;
  businessId: string;
  type: string;
  payload: unknown;
}

/**
 * Outbox handler: turns an order/shipment/return event into customer messages, one per channel.
 * Idempotent: a dispatch's dedupKey (outbox event + message event + channel) is unique, so a
 * re-processed event never creates a second message; a dispatch left QUEUED/FAILED is retried.
 */
export async function dispatchForOutboxEvent(event: OutboxEventLike): Promise<{ note: string }> {
  const intent = messageIntentFor(event.type, event.payload);
  if (!intent) return { note: "No customer message for this event." };
  const order = await db.order.findFirst({
    where: { id: intent.orderId, businessId: event.businessId },
    select: {
      id: true, number: true, contactName: true, contactPhoneE164: true, contactEmail: true, totalMinor: true, currency: true, courierName: true, trackingCode: true, customerId: true,
      customer: { select: { consents: { select: { channel: true, purpose: true, granted: true } } } },
      shipments: { where: { cancelledAt: null }, take: 1, select: { trackingCode: true, codAmountMinor: true, provider: { select: { name: true } } } },
    },
  });
  if (!order) return { note: "Order not found; nothing sent." };
  const settings = await db.businessSettings.findUnique({ where: { businessId: event.businessId }, select: { storeName: true, defaultLocale: true } });
  const shipment = order.shipments[0];
  const vars: Record<string, string> = {
    storeName: settings?.storeName ?? "",
    customerName: order.contactName,
    orderNumber: order.number,
    orderTotal: formatMoney(order.totalMinor, order.currency),
    courierName: shipment?.provider.name ?? order.courierName ?? "",
    trackingCode: shipment?.trackingCode ?? order.trackingCode ?? "",
    codAmount: formatMoney(shipment?.codAmountMinor ?? 0, order.currency),
    ...intent.extra,
  };
  const consents = order.customer.consents as ConsentRow[];
  const outcomes: string[] = [];
  for (const channel of CHANNELS) {
    const dedupKey = `${event.id}:${intent.event}:${channel}`;
    const existing = await db.messageDispatch.findUnique({ where: { dedupKey }, select: { id: true, status: true } });
    if (existing) {
      outcomes.push(`${channel}: ${existing.status === "QUEUED" || existing.status === "FAILED" ? await attemptDelivery(existing.id) : existing.status}`);
      continue;
    }
    const template = await resolveTemplate(event.businessId, intent.event, channel, settings?.defaultLocale ?? "en");
    if (!template.active) {
      outcomes.push(`${channel}: template turned off`);
      continue;
    }
    const recipient = recipientFor(channel, { phoneE164: order.contactPhoneE164, email: order.contactEmail });
    const status: DispatchStatus = !recipient ? "SKIPPED_NO_RECIPIENT" : !consentAllows(consents, channel, template.purpose) ? "SKIPPED_NO_CONSENT" : "QUEUED";
    let dispatchId: string;
    try {
      const created = await db.messageDispatch.create({
        data: {
          businessId: event.businessId,
          outboxEventId: event.id,
          templateId: template.id,
          templateVersion: template.version,
          event: intent.event,
          orderId: order.id,
          customerId: order.customerId,
          channel,
          purpose: template.purpose,
          locale: template.locale,
          recipientMasked: recipient ? maskRecipient(channel, recipient) : null,
          recipientHash: recipient ? createHash("sha256").update(recipient).digest("hex") : null,
          status,
          renderedSubject: template.content.subject ? renderTemplate(template.content.subject, vars) : null,
          renderedBody: renderTemplate(template.content.body, vars),
          dedupKey,
        },
      });
      dispatchId = created.id;
    } catch (error) {
      // A concurrent worker created it first: that worker delivers it.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        outcomes.push(`${channel}: already queued`);
        continue;
      }
      throw error;
    }
    const why = status === "SKIPPED_NO_RECIPIENT" ? `No valid ${channel === "SMS" ? "mobile number" : "email address"} on the order.` : status === "SKIPPED_NO_CONSENT" ? `The customer opted out of ${template.purpose.toLowerCase()} ${channel === "SMS" ? "SMS" : "email"}.` : "Queued.";
    await logStatus(dispatchId, status, why);
    outcomes.push(`${channel}: ${status === "QUEUED" ? await attemptDelivery(dispatchId) : status}`);
  }
  return { note: outcomes.join("; ") };
}

/** Staff retry of one FAILED/UNCONFIGURED dispatch (re-checks the provider; never fakes a send). */
export async function redeliverDispatch(dispatchId: string): Promise<DispatchStatus> {
  const d = await db.messageDispatch.findUniqueOrThrow({ where: { id: dispatchId }, select: { id: true, status: true, channel: true, businessId: true } });
  if (d.status === "UNCONFIGURED") {
    if (!(await messagingProviderConfigured(d.channel, d.businessId))) {
      await logStatus(d.id, "UNCONFIGURED", "Retried: still no provider configured. Nothing was sent.");
      return "UNCONFIGURED";
    }
    await db.messageDispatch.update({ where: { id: d.id }, data: { status: "QUEUED" } });
    await logStatus(d.id, "QUEUED", "Retried by staff.");
  }
  try {
    return await attemptDelivery(d.id);
  } catch {
    return "FAILED";
  }
}
