import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { messagingProviderSwitchedOn } from "@/integrations/provider-gate";
import { getSmsSender } from "@/integrations/sms";
import { getBusinessId } from "@/modules/business/context";
import { recordAudit } from "@/modules/audit/service";
import { writeConsent } from "@/modules/crm/customer-360";
import { isOptOut, parseInboundSms } from "./inbound-rules";
import { parseReceipt, receiptAuthentic, receiptOutcome, type ReceiptCredentials } from "./receipt-rules";

export type ReceiptResult = "not_found" | "unauthorized" | "invalid" | "unknown_message" | "duplicate" | "ignored" | "updated";

/** Whether receipts for this provider are accepted at all (credentials, switch, secret, provider row). */
async function receiptSecret(provider: string, businessId: string): Promise<string | null> {
  const sender = getSmsSender();
  const secret = process.env.SMS_WEBHOOK_SECRET;
  if (!sender.isConfigured() || sender.provider !== provider || !secret || secret.length < 16) return null;
  return (await messagingProviderSwitchedOn("SMS", provider, businessId)) ? secret : null;
}

export type InboundResult = "not_found" | "unauthorized" | "invalid" | "duplicate" | "ignored" | "opted_out";

/**
 * A text a customer sent to our number. STOP withdraws SMS marketing consent of the customer with that number;
 * anything else is ignored. The text is never stored. Order updates are not affected (a separate consent).
 */
export async function handleInboundSms(provider: string, rawBody: string, contentType: string | null, credentials: ReceiptCredentials): Promise<InboundResult> {
  const businessId = await getBusinessId();
  const secret = await receiptSecret(provider, businessId);
  if (!secret) return "not_found";
  if (!receiptAuthentic(rawBody, credentials, secret)) return "unauthorized";
  const sms = parseInboundSms(rawBody, contentType, { id: process.env.SMS_MO_ID_FIELD || "message_id", from: process.env.SMS_MO_FROM_FIELD || "from", text: process.env.SMS_MO_TEXT_FIELD || "message" });
  if (!sms) return "invalid";
  const optOut = isOptOut(sms.text);
  try {
    return await db.$transaction(async (tx) => {
      const source = "SMS reply STOP";
      const customers = optOut
        ? await tx.customer.findMany({ where: { businessId, OR: [{ phoneE164: sms.phoneE164 }, { identities: { some: { type: "PHONE", value: sms.phoneE164 } } }] }, select: { id: true }, take: 20 })
        : [];
      for (const c of customers) {
        const changed = await writeConsent(tx, { customerId: c.id, channel: "SMS", purpose: "MARKETING", granted: false, source, actor: { type: "CUSTOMER", id: null } });
        if (changed) await recordAudit(tx, { kind: "system", businessId, label: source }, { action: "customer.consent_changed", entityType: "Customer", entityId: c.id, after: { channel: "SMS", purpose: "MARKETING", granted: false, source } });
      }
      await tx.webhookEvent.create({
        data: {
          businessId, provider: `sms:${provider}`, kind: "inbound_message", externalId: `mo:${sms.messageId}`.slice(0, 400), payload: { optOut, matchedCustomers: customers.length },
          status: customers.length ? "PROCESSED" : "IGNORED", attempts: 1, processedAt: new Date(), error: customers.length ? null : optOut ? "No customer has this number." : "Not an opt-out.",
        },
      });
      return customers.length ? ("opted_out" as const) : ("ignored" as const);
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return "duplicate";
    throw error;
  }
}

/**
 * One SMS delivery receipt: SENT → DELIVERED or FAILED, with a delivery-history row. Verified before
 * parsing; (provider, message id + status) makes a repeated receipt a no-op.
 */
export async function handleSmsReceipt(provider: string, rawBody: string, contentType: string | null, credentials: ReceiptCredentials): Promise<ReceiptResult> {
  const businessId = await getBusinessId();
  const secret = await receiptSecret(provider, businessId);
  if (!secret) return "not_found";
  if (!receiptAuthentic(rawBody, credentials, secret)) return "unauthorized";
  const receipt = parseReceipt(rawBody, contentType, { id: process.env.SMS_DLR_ID_FIELD || "message_id", status: process.env.SMS_DLR_STATUS_FIELD || "status" });
  if (!receipt) return "invalid";
  const dispatch = await db.messageDispatch.findFirst({ where: { businessId, channel: "SMS", provider, providerMessageId: receipt.messageId }, select: { id: true } });
  // Not recorded, so a receipt that overtakes our own SENT update is accepted when the gateway retries.
  if (!dispatch) return "unknown_message";
  const outcome = receiptOutcome(receipt.status);
  try {
    return await db.$transaction(async (tx) => {
      const now = new Date();
      const event = await tx.webhookEvent.create({
        data: { businessId, provider: `sms:${provider}`, kind: "delivery_receipt", externalId: `${receipt.messageId}:${receipt.status}`.slice(0, 400), payload: { messageId: receipt.messageId, status: receipt.status, dispatchId: dispatch.id } },
      });
      const updated = outcome
        ? await tx.messageDispatch.updateMany({
            where: { id: dispatch.id, status: "SENT" },
            data: outcome === "DELIVERED" ? { status: "DELIVERED", deliveredAt: now } : { status: "FAILED", failedAt: now, lastError: `Gateway reported: ${receipt.status}` },
          })
        : { count: 0 };
      const applied = outcome !== null && updated.count === 1;
      if (applied) await tx.messageDispatchEvent.create({ data: { dispatchId: dispatch.id, status: outcome, detail: `Delivery receipt: ${receipt.status}` } });
      await tx.webhookEvent.update({ where: { id: event.id }, data: { status: applied ? "PROCESSED" : "IGNORED", attempts: 1, processedAt: now, error: applied ? null : outcome ? "The message was no longer in status Sent." : "Unknown delivery status." } });
      return applied ? ("updated" as const) : ("ignored" as const);
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return "duplicate";
    throw error;
  }
}
