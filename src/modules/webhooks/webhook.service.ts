import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { integrationsEnabled, textField } from "@/integrations/config";
import { getCourierAdapter } from "@/integrations/courier";
import { getPaymentGateway } from "@/integrations/payment";
import { allowedSubscribeUrl, BKASH_SNS_TOPIC_ENV, readBkashNotification, verifySnsRequest } from "@/integrations/payment/bkash-webhook";
import { appendTransaction, connectedGateway, verifyOnlinePayment } from "@/modules/payments/gateway.service";
import { applyCourierUpdate } from "@/modules/shipments/courier-updates.service";
import { courierCall } from "@/modules/shipments/provider-connection.service";

/**
 * Provider webhooks. Order of work: provider known and connected (else not_found) → signature or token
 * over the raw body (else unauthorized) → parse → one WebhookEvent per (provider, externalId) → process
 * after the response. Only the few fields needed are stored: no customer details and no amounts, so
 * nothing here can trust a payload amount. Payments are always verified with the gateway.
 */
export type WebhookResult = { result: "not_found" | "unauthorized" | "invalid" } | { result: "accepted"; eventId: string | null };

/** Kept for staff (bkash-notifications.service.ts); never processed. */
export const BKASH_SUBSCRIPTION_KIND = "SNS_SUBSCRIPTION";
export const BKASH_UNSUBSCRIBE_KIND = "SNS_UNSUBSCRIBE";

const MAX_ATTEMPTS = 5;
/**
 * A claim holds an event this long. Within it, no second processor (a repeated delivery's after(), the retry
 * job) may start on an event that has already been attempted, so a slow first run is never doubled. It also
 * is how long the retry job waits before trying a failed or abandoned event again.
 */
export const WEBHOOK_CLAIM_LEASE_MS = 5 * 60_000;
const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

interface StoredEvent {
  businessId: string;
  provider: string;
  kind: string;
  externalId: string;
  payload: Prisma.InputJsonObject;
  /** Set together for events that are only kept for staff and never processed. */
  status?: "IGNORED";
  error?: string;
  processedAt?: Date;
}

/** Stores the event once. A repeat returns the same id, so an event that failed earlier is tried again. */
async function storeEvent(e: StoredEvent): Promise<string | null> {
  await db.webhookEvent.createMany({ data: [e], skipDuplicates: true });
  const row = await db.webhookEvent.findUniqueOrThrow({ where: { provider_externalId: { provider: e.provider, externalId: e.externalId } }, select: { id: true, status: true, attempts: true, businessId: true } });
  if (row.businessId !== e.businessId) return null;
  return (row.status === "RECEIVED" || row.status === "FAILED") && row.attempts < MAX_ATTEMPTS ? row.id : null;
}

export async function receiveCourierWebhook(businessId: string, code: string, request: { headers: Headers; url: URL; rawBody: string }): Promise<WebhookResult> {
  const adapter = getCourierAdapter(code);
  if (!adapter || !integrationsEnabled() || !process.env[adapter.webhookEnv]) return { result: "not_found" };
  const provider = await db.courierProvider.findFirst({ where: { businessId, adapter: code, apiStatus: { in: ["SANDBOX", "ACTIVE"] } }, select: { adapter: true, apiStatus: true } });
  if (!provider || !courierCall(provider)) return { result: "not_found" };
  if (!adapter.verifyWebhook(request.headers, request.url)) return { result: "unauthorized" };

  let body: unknown;
  try {
    body = JSON.parse(request.rawBody);
  } catch {
    return { result: "invalid" };
  }
  const receivedAt = new Date();
  const parsed = adapter.parseWebhook(body, receivedAt);
  if (!parsed) return { result: "invalid" };
  // Subscription tests and text-only notices: nothing to do.
  if (!parsed.update) return { result: "accepted", eventId: null };
  const u = parsed.update;
  // Couriers send no event id. The update's own id (parcel, status, courier time) survives a retry; without
  // a courier time the body hash is used, which a retry repeats too.
  const externalId = u.externalId.endsWith(":") ? `${u.externalId}${hash(request.rawBody).slice(0, 32)}` : u.externalId;
  const eventId = await storeEvent({
    businessId,
    provider: code,
    kind: "COURIER_STATUS",
    externalId: externalId.length > 180 ? hash(externalId) : externalId,
    payload: { trackingCode: parsed.trackingCode, consignmentId: parsed.consignmentId, status: u.providerStatusRaw.slice(0, 200), mapped: u.status, exceptionKind: u.exceptionKind ?? null, occurredAt: u.occurredAt.toISOString(), updateId: externalId },
  });
  return { result: "accepted", eventId };
}

/**
 * bKash notifications (Amazon SNS). 404 unless bKash is connected and its topic is set. A subscription
 * confirmation is kept for staff and its link is never opened from here. A notification only starts a
 * verification with bKash, like every other payment callback.
 */
async function receiveBkashWebhook(businessId: string, rawBody: string): Promise<WebhookResult> {
  const topicArn = process.env[BKASH_SNS_TOPIC_ENV];
  if (!topicArn || !(await connectedGateway(businessId, "bkash"))) return { result: "not_found" };
  const verified = await verifySnsRequest(rawBody, topicArn);
  if (!verified.ok) {
    // SNS repeats a delivery after a server error, so a certificate that could not be fetched is not final.
    if (verified.reason === "unavailable") throw new Error("The SNS signing certificate could not be fetched");
    return { result: verified.reason };
  }
  const m = verified.message;
  if (m.type !== "Notification") {
    const subscribing = m.type === "SubscriptionConfirmation";
    await storeEvent({
      businessId,
      provider: "bkash",
      kind: subscribing ? BKASH_SUBSCRIPTION_KIND : BKASH_UNSUBSCRIBE_KIND,
      externalId: m.messageId,
      payload: { topicArn: m.topicArn, timestamp: m.timestamp.slice(0, 40), ...(subscribing ? { subscribeUrl: allowedSubscribeUrl(m.subscribeUrl, m.topicArn) } : {}) },
      status: "IGNORED",
      error: subscribing ? "Waiting for staff to open the confirmation link" : "bKash notifications were unsubscribed",
      processedAt: new Date(),
    });
    return { result: "accepted", eventId: null };
  }
  const n = readBkashNotification(m.message);
  const eventId = await storeEvent({
    businessId,
    provider: "bkash",
    kind: "PAYMENT_CALLBACK",
    externalId: m.messageId,
    // The same wallet also receives payments made outside this store; those have no reference of ours.
    payload: { merchantRef: n.merchantRef?.slice(0, 64) ?? null, status: n.status.slice(0, 60) },
  });
  return { result: "accepted", eventId };
}

export async function receivePaymentWebhook(businessId: string, code: string, request: { headers: Headers; rawBody: string }): Promise<WebhookResult> {
  if (code === "bkash") return receiveBkashWebhook(businessId, request.rawBody);
  const gateway = getPaymentGateway(code);
  if (!gateway?.supportsCallback || !(await connectedGateway(businessId, code))) return { result: "not_found" };
  const callback = gateway.verifyCallback(request.rawBody, request.headers);
  if (!callback) return { result: "unauthorized" };
  const eventId = await storeEvent({
    businessId,
    provider: code,
    kind: "PAYMENT_CALLBACK",
    externalId: callback.externalId.length > 180 ? hash(callback.externalId) : callback.externalId,
    payload: { merchantRef: callback.merchantRef.slice(0, 64), status: callback.status.slice(0, 60) },
  });
  return { result: "accepted", eventId };
}

type Processed = { status: "PROCESSED" | "IGNORED"; note?: string };

async function processCourier(e: { businessId: string; provider: string; payload: Prisma.JsonValue }): Promise<Processed> {
  const trackingCode = textField(e.payload, "trackingCode");
  const consignmentId = textField(e.payload, "consignmentId");
  const raw = textField(e.payload, "status") ?? "";
  const adapter = getCourierAdapter(e.provider);
  if (!adapter) return { status: "IGNORED", note: "Unknown courier" };
  const matches: Prisma.ShipmentWhereInput[] = [...(trackingCode ? [{ trackingCode }] : []), ...(consignmentId ? [{ consignmentId }, { trackingCode: consignmentId }] : [])];
  if (matches.length === 0) return { status: "IGNORED", note: "No parcel reference" };
  const shipments = await db.shipment.findMany({ where: { businessId: e.businessId, cancelledAt: null, backfilled: false, provider: { adapter: e.provider }, OR: matches }, select: { id: true }, take: 2 });
  if (shipments.length !== 1) return { status: "IGNORED", note: shipments.length ? "More than one parcel matches" : "No parcel matches" };
  const p = e.payload as { mapped?: string | null; exceptionKind?: string | null; occurredAt?: string; updateId?: string };
  const occurredAt = p.occurredAt ? new Date(p.occurredAt) : new Date();
  const outcome = await applyCourierUpdate(
    e.businessId,
    shipments[0]!.id,
    e.provider,
    {
      providerStatusRaw: raw,
      // Written by the adapter's own mapping when the event was received.
      status: (p.mapped ?? null) as Parameters<typeof applyCourierUpdate>[3]["status"],
      exceptionKind: (p.exceptionKind ?? undefined) as Parameters<typeof applyCourierUpdate>[3]["exceptionKind"],
      occurredAt,
      externalId: p.updateId ?? `${trackingCode ?? consignmentId}:${raw}`,
      snapshot: false,
    },
    "WEBHOOK",
  );
  return outcome === "recorded" || outcome === "duplicate" ? { status: "PROCESSED", note: outcome } : { status: "IGNORED", note: outcome };
}

async function processPayment(e: { id: string; businessId: string; provider: string; payload: Prisma.JsonValue }): Promise<Processed> {
  const paymentId = textField(e.payload, "merchantRef");
  if (!paymentId) return { status: "IGNORED", note: "No payment reference" };
  const result = await verifyOnlinePayment(e.businessId, e.provider, paymentId, "WEBHOOK", { capture: true });
  if (result.outcome === "not_found") return { status: "IGNORED", note: "Unknown payment" };
  const payment = await db.payment.findUnique({ where: { id: paymentId }, select: { amountMinor: true, order: { select: { currency: true } } } });
  if (payment) {
    // Our own amount: the notification's amount is never read.
    await appendTransaction(db, { businessId: e.businessId, paymentId, provider: e.provider, kind: "CALLBACK", status: "PENDING", amountMinor: payment.amountMinor, currency: payment.order.currency, signatureVerified: true, detail: { status: textField(e.payload, "status"), webhookEventId: e.id }, idempotencyKey: `callback:${e.id}` });
  }
  if (result.outcome === "unreachable") throw new Error("The gateway could not be asked");
  return { status: "PROCESSED", note: result.outcome };
}

/** Processes one stored event. Idempotent: every effect has its own key, so running twice changes nothing. */
export async function processWebhookEvent(eventId: string): Promise<"PROCESSED" | "IGNORED" | "FAILED" | "SKIPPED"> {
  // Exclusive claim: compare-and-set on the attempt number just read, so of two processors (the request's after()
  // and the retry job) exactly one goes on; the other cannot mark an event IGNORED that the winner applies.
  // An event already attempted is claimable again only after the lease, so a repeated delivery arriving while
  // the first run is still working (status stays RECEIVED until it finishes) does not start a second run.
  const current = await db.webhookEvent.findUnique({ where: { id: eventId }, select: { status: true, attempts: true } });
  if (!current || (current.status !== "RECEIVED" && current.status !== "FAILED") || current.attempts >= MAX_ATTEMPTS) return "SKIPPED";
  const leaseEnded = new Date(Date.now() - WEBHOOK_CLAIM_LEASE_MS);
  const claimed = await db.webhookEvent.updateMany({
    where: { id: eventId, status: { in: ["RECEIVED", "FAILED"] }, attempts: current.attempts, ...(current.attempts > 0 ? { updatedAt: { lt: leaseEnded } } : {}) },
    data: { attempts: { increment: 1 } },
  });
  if (claimed.count !== 1) return "SKIPPED";
  // Only the holder of this attempt may close the event: a run that outlived its lease cannot overwrite a newer one.
  const mine = { id: eventId, status: { in: ["RECEIVED", "FAILED"] as ("RECEIVED" | "FAILED")[] }, attempts: current.attempts + 1 };
  const event = await db.webhookEvent.findUniqueOrThrow({ where: { id: eventId } });
  try {
    const done = event.kind === "COURIER_STATUS" ? await processCourier(event) : event.kind === "PAYMENT_CALLBACK" ? await processPayment(event) : null;
    if (!done) return "SKIPPED";
    const closed = await db.webhookEvent.updateMany({ where: mine, data: { status: done.status, error: done.status === "IGNORED" ? (done.note ?? null) : null, processedAt: new Date() } });
    return closed.count === 1 ? done.status : "SKIPPED";
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : "Unexpected error";
    logger.error({ eventId, provider: event.provider, kind: event.kind, err: error instanceof Error ? error.name : "unknown" }, "webhook.process_failed");
    const closed = await db.webhookEvent.updateMany({ where: mine, data: { status: "FAILED", error: message } });
    return closed.count === 1 ? "FAILED" : "SKIPPED";
  }
}

/** Job: events left unprocessed by a crash or a failed verification. Makes no call when nothing waits. */
export async function processPendingWebhooks(businessId: string): Promise<{ skipped: boolean; processed: number; ignored: number; failed: number }> {
  const result = { skipped: true, processed: 0, ignored: 0, failed: 0 };
  if (!integrationsEnabled()) return result;
  const waiting = await db.webhookEvent.findMany({
    where: { businessId, kind: { in: ["COURIER_STATUS", "PAYMENT_CALLBACK"] }, status: { in: ["RECEIVED", "FAILED"] }, attempts: { lt: MAX_ATTEMPTS }, updatedAt: { lt: new Date(Date.now() - WEBHOOK_CLAIM_LEASE_MS) } },
    orderBy: { createdAt: "asc" },
    take: 50,
    select: { id: true },
  });
  for (const { id } of waiting) {
    result.skipped = false;
    const outcome = await processWebhookEvent(id);
    if (outcome === "PROCESSED") result.processed++;
    if (outcome === "IGNORED") result.ignored++;
    if (outcome === "FAILED") result.failed++;
  }
  return result;
}
