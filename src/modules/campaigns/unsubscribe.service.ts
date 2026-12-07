import "server-only";
import { db } from "@/lib/db/client";
import { env } from "@/lib/env";
import { DomainError } from "@/lib/errors";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { recordAudit } from "@/modules/audit/service";
import { getBusinessId } from "@/modules/business/context";
import { writeConsent } from "@/modules/crm/customer-360";
import { readUnsubscribeToken } from "./unsubscribe-token";

const UNSUBSCRIBE_LIMIT = { name: "unsubscribe:ip", limit: 30, windowSeconds: 10 * 60 };

/** The channel a valid link is about, and whether marketing is still allowed. No customer details. */
export async function readUnsubscribeLink(token: string) {
  const parsed = readUnsubscribeToken(token, env().AUTH_SECRET);
  if (!parsed) return null;
  const customer = await db.customer.findFirst({
    where: { id: parsed.customerId, businessId: await getBusinessId() },
    select: { consents: { where: { channel: parsed.channel, purpose: "MARKETING" }, select: { granted: true } } },
  });
  return customer ? { channel: parsed.channel, subscribed: customer.consents[0]?.granted === true } : null;
}

/** Withdraws marketing consent for the link's channel. Works without login and whatever modules are on. */
export async function confirmUnsubscribe(token: string, ip: string): Promise<void> {
  await consumeRateLimit(db, UNSUBSCRIBE_LIMIT, ip);
  const parsed = readUnsubscribeToken(token, env().AUTH_SECRET);
  const businessId = await getBusinessId();
  const customer = parsed ? await db.customer.findFirst({ where: { id: parsed.customerId, businessId }, select: { id: true } }) : null;
  if (!parsed || !customer) throw new DomainError("This link is not valid. Please contact us and we will stop these messages.", "INVALID_LINK");
  await db.$transaction(async (tx) => {
    const source = "unsubscribe link";
    const changed = await writeConsent(tx, { customerId: customer.id, channel: parsed.channel, purpose: "MARKETING", granted: false, source, actor: { type: "CUSTOMER", id: null } });
    if (changed) await recordAudit(tx, { kind: "system", businessId, label: source }, { action: "customer.consent_changed", entityType: "Customer", entityId: customer.id, after: { channel: parsed.channel, purpose: "MARKETING", granted: false, source } });
  });
}
