import "server-only";
import { z } from "zod";
import type { DispatchStatus, MessageChannel, OutboxStatus, Prisma, ProviderStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { callableEnvironment } from "@/integrations/config";
import { checkEmailConnection, emailCredentialEnv, emailRequiredEnv, getEmailSender } from "@/integrations/email";
import { metaConfig, metaMessagingState } from "@/integrations/meta";
import { checkSmsConnection, getSmsSender, SMS_CREDENTIAL_ENV } from "@/integrations/sms";
import { HEARTBEAT_STALE_MS } from "@/jobs/backoff";
import { processOutboxBatch } from "@/jobs/outbox";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { scopedAssignees } from "@/modules/identity/scope";
import { assertBusinessWide } from "@/modules/finance/scope";
import { redeliverDispatch } from "./dispatch.service";
import { DEFAULT_TEMPLATES, isMessageLocale, MESSAGE_EVENTS, MESSAGE_LOCALES, smsSegments, unknownPlaceholders, type Channel, type MessageEventKey, type MessageLocale } from "./templates";

export const DISPATCHES_PAGE_SIZE = 50;
export const DISPATCH_STATUSES: readonly DispatchStatus[] = ["QUEUED", "SENT", "DELIVERED", "FAILED", "SKIPPED_NO_CONSENT", "SKIPPED_NO_RECIPIENT", "UNCONFIGURED"];

const RETRY_LIMIT = { name: "messaging:retry", limit: 30, windowSeconds: 10 * 60 };
const CHECK_LIMIT = { name: "messaging:check", limit: 10, windowSeconds: 10 * 60 };
const RUN_NOW_LIMIT ={ name: "messaging:run-now", limit: 10, windowSeconds: 10 * 60 };

/** Staff limited to assigned records see the messages of their own orders only. Campaign messages belong to no order. */
async function dispatchScope(actor: StaffActor): Promise<Prisma.MessageDispatchWhereInput> {
  const assignees = await scopedAssignees(actor);
  if (!assignees) return {};
  const assigned = await db.orderAssignment.findMany({ where: { assigneeId: { in: assignees } }, select: { orderId: true } });
  return { orderId: { in: assigned.map((a) => a.orderId) } };
}

export async function listDispatches(actor: StaffActor, filters: { status?: string; channel?: string; event?: string; page?: number }) {
  assertCan(actor, "messaging.view");
  const scope = await dispatchScope(actor);
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const status = DISPATCH_STATUSES.includes(filters.status as DispatchStatus) ? (filters.status as DispatchStatus) : undefined;
  const channel = filters.channel === "SMS" || filters.channel === "EMAIL" ? (filters.channel as MessageChannel) : undefined;
  const event = MESSAGE_EVENTS.some((e) => e.key === filters.event) ? filters.event : undefined;
  const where: Prisma.MessageDispatchWhereInput = { AND: [scope], businessId: actor.businessId, ...(status ? { status } : {}), ...(channel ? { channel } : {}), ...(event ? { event } : {}) };
  const [rows, total, byStatus] = await Promise.all([
    db.messageDispatch.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * DISPATCHES_PAGE_SIZE, take: DISPATCHES_PAGE_SIZE, select: { id: true, event: true, channel: true, status: true, recipientMasked: true, orderId: true, attempts: true, createdAt: true, provider: true } }),
    db.messageDispatch.count({ where }),
    db.messageDispatch.groupBy({ by: ["status"], where: { AND: [scope], businessId: actor.businessId }, _count: { _all: true } }),
  ]);
  const orderIds = [...new Set(rows.map((r) => r.orderId).filter((v): v is string => !!v))];
  const orders = orderIds.length ? await db.order.findMany({ where: { id: { in: orderIds }, businessId: actor.businessId }, select: { id: true, number: true } }) : [];
  const numbers = Object.fromEntries(orders.map((o) => [o.id, o.number]));
  return {
    rows: rows.map((r) => ({ ...r, orderNumber: r.orderId ? (numbers[r.orderId] ?? null) : null })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / DISPATCHES_PAGE_SIZE)),
    counts: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])) as Partial<Record<DispatchStatus, number>>,
  };
}

export async function getDispatch(actor: StaffActor, id: string) {
  assertCan(actor, "messaging.view");
  const d = await db.messageDispatch.findFirst({ where: { AND: [await dispatchScope(actor)], id, businessId: actor.businessId }, include: { events: { orderBy: { createdAt: "asc" } } } });
  if (!d) throw new NotFoundError("Message");
  const order = d.orderId ? await db.order.findFirst({ where: { id: d.orderId, businessId: actor.businessId }, select: { id: true, number: true } }) : null;
  // The rendered text contains the customer's name and order details: shown with customers.pii only.
  const pii = can(actor, "customers.pii");
  return { ...d, order, renderedBody: pii ? d.renderedBody : null, renderedSubject: pii ? d.renderedSubject : null, bodyHidden: !pii && !!d.renderedBody };
}

/** Retries one FAILED or UNCONFIGURED message. Without a provider it stays UNCONFIGURED (audited). */
export async function retryDispatch(actor: StaffActor, id: string) {
  assertCan(actor, "messaging.manage");
  await consumeRateLimit(db, RETRY_LIMIT, actor.userId);
  const d = await db.messageDispatch.findFirst({ where: { AND: [await dispatchScope(actor)], id, businessId: actor.businessId }, select: { id: true, status: true, purpose: true, orderId: true } });
  if (!d) throw new NotFoundError("Message");
  if (d.purpose === "MARKETING" && !d.orderId) {
    // A campaign message: needs the campaign permission, the module, and a campaign that was not cancelled.
    assertCan(actor, "campaigns.manage");
    await assertModuleEnabled(actor.businessId, "campaigns");
    const link = await db.campaignDispatch.findUnique({ where: { dispatchId: d.id }, select: { campaign: { select: { status: true } } } });
    if (!link || link.campaign.status === "CANCELLED") throw new DomainError("The campaign was cancelled, so this message cannot be sent.", "NOT_RETRYABLE");
  }
  if (d.status !== "FAILED" && d.status !== "UNCONFIGURED") throw new DomainError("Only failed or unconfigured messages can be retried.", "NOT_RETRYABLE");
  const status = await redeliverDispatch(d.id);
  await db.$transaction((tx) => recordAudit(tx, actor, { action: "message.retried", entityType: "MessageDispatch", entityId: d.id, before: { status: d.status }, after: { status } }));
  return status;
}

export async function outboxSummary(actor: StaffActor) {
  assertCan(actor, "messaging.view");
  const [byStatus, problems, oldestPending] = await Promise.all([
    db.outboxEvent.groupBy({ by: ["status"], where: { businessId: actor.businessId }, _count: { _all: true } }),
    db.outboxEvent.findMany({ where: { businessId: actor.businessId, status: { in: ["FAILED", "DEAD"] } }, orderBy: { updatedAt: "desc" }, take: 50, select: { id: true, type: true, status: true, attempts: true, maxAttempts: true, lastError: true, availableAt: true, updatedAt: true } }),
    db.outboxEvent.findFirst({ where: { businessId: actor.businessId, status: "PENDING" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
  ]);
  return { counts: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])) as Partial<Record<OutboxStatus, number>>, problems, oldestPendingAt: oldestPending?.createdAt ?? null };
}

/** Puts a FAILED or DEAD event back in the queue with fresh attempts (audited). */
export async function retryOutboxEvent(actor: StaffActor, id: string) {
  assertCan(actor, "messaging.manage");
  await assertBusinessWide(actor);
  await consumeRateLimit(db, RETRY_LIMIT, actor.userId);
  return db.$transaction(async (tx) => {
    const e = await tx.outboxEvent.findFirst({ where: { id, businessId: actor.businessId }, select: { id: true, status: true, attempts: true, type: true, lastError: true } });
    if (!e) throw new NotFoundError("Event");
    const n = await tx.outboxEvent.updateMany({ where: { id: e.id, status: { in: ["FAILED", "DEAD"] } }, data: { status: "PENDING", attempts: 0, availableAt: new Date(), note: `Retried by ${actor.name}` } });
    if (n.count !== 1) throw new ConflictError("Only failed or dead-lettered events can be retried.");
    await recordAudit(tx, actor, { action: "outbox.retried", entityType: "OutboxEvent", entityId: e.id, before: { status: e.status, attempts: e.attempts, lastError: e.lastError }, after: { status: "PENDING", type: e.type } });
  });
}

/** Processes one bounded batch now (for hosts without a running worker). Same code path as the worker. */
export async function runQueueNow(actor: StaffActor) {
  assertCan(actor, "messaging.manage");
  await assertBusinessWide(actor);
  await consumeRateLimit(db, RUN_NOW_LIMIT, actor.userId);
  const result = await processOutboxBatch(`admin:${actor.userId}`, 25);
  await db.$transaction((tx) => recordAudit(tx, actor, { action: "outbox.run_now", entityType: "Business", entityId: actor.businessId, after: { ...result } }));
  return result;
}

export async function workerHealth(actor: StaffActor) {
  assertCan(actor, "messaging.view");
  const [workers, jobs] = await Promise.all([
    db.workerHeartbeat.findMany({ orderBy: { lastBeatAt: "desc" }, take: 5 }),
    db.jobRun.findMany({ where: { OR: [{ businessId: actor.businessId }, { businessId: null }] }, orderBy: { startedAt: "desc" }, take: 10 }),
  ]);
  const now = Date.now();
  const online = workers.filter((w) => !w.stoppedAt && now - w.lastBeatAt.getTime() < HEARTBEAT_STALE_MS);
  return { online: online.length > 0, onlineCount: online.length, workers, jobs };
}

function envProvider(channel: MessageChannel) {
  if (channel === "SMS") {
    const s = getSmsSender();
    return { adapter: s.provider, ready: s.isConfigured(), credentialRef: SMS_CREDENTIAL_ENV, requiredEnv: s.requiredEnv, check: checkSmsConnection, setup: "Needs an SMS gateway contract, a BTRC-approved sender ID and API credentials." };
  }
  const e = getEmailSender();
  return { adapter: e.provider, ready: e.isConfigured(), credentialRef: emailCredentialEnv(), requiredEnv: emailRequiredEnv(), check: checkEmailConnection, setup: "Needs an email provider (Resend, or an SMTP server with TLS) and a verified sending domain." };
}

/**
 * State of each messaging provider. Connected only with credentials, INTEGRATIONS_ENABLED=true, a
 * successful check and staff switching it to Sandbox or Active (D-055, D-057).
 */
export async function messagingProviderStatus(actor: StaffActor) {
  assertCan(actor, "messaging.view");
  const rows = await db.messagingProvider.findMany({ where: { businessId: actor.businessId } });
  const channels = (["SMS", "EMAIL"] as const).map((channel) => {
    const p = envProvider(channel);
    const row = p.ready ? rows.find((r) => r.channel === channel && r.adapter === p.adapter) : undefined;
    return {
      channel,
      label: channel === "SMS" ? "SMS" : "Email",
      status: (p.ready ? (row?.status ?? "UNCONFIGURED") : "UNCONFIGURED") as ProviderStatus,
      ready: p.ready,
      connected: !!row && callableEnvironment(row.status) !== null,
      note: p.ready ? (row?.verifiedAt ? "Credentials are set and the connection was verified." : "Credentials are set. Check the connection, then switch it on.") : `${p.setup} Set ${p.requiredEnv.join(", ")} and INTEGRATIONS_ENABLED=true.`,
      verifiedAt: row?.verifiedAt ?? null,
      lastCheckAt: row?.lastCheckAt ?? null,
      lastCheckError: row?.lastCheckError ?? null,
    };
  });
  const meta = await orIfTableMissing((client) => client.integrationCredentialReference.findFirst({ where: { businessId: actor.businessId, kind: "META", adapter: "meta" } }), null);
  const metaReady = metaConfig() !== null;
  return { channels, meta: { status: (metaReady ? (meta?.status ?? "UNCONFIGURED") : "UNCONFIGURED") as ProviderStatus, note: metaReady && meta?.verifiedAt ? "Managed in the channel inbox." : metaMessagingState().reason } };
}

const channelSchema = z.enum(["SMS", "EMAIL"]);

/** Calls the provider once (nothing is sent). verifiedAt changes only when the provider really answered. */
export async function checkMessagingProvider(actor: StaffActor, rawChannel: unknown) {
  assertCan(actor, "messaging.manage");
  const channel = channelSchema.parse(rawChannel);
  const p = envProvider(channel);
  if (!p.ready) throw new DomainError(`Not configured. Set ${p.requiredEnv.join(", ")} and INTEGRATIONS_ENABLED=true first.`, "UNCONFIGURED");
  await consumeRateLimit(db, CHECK_LIMIT, actor.userId);
  const result = await p.check();
  const now = new Date();
  const data = { credentialRef: p.credentialRef, lastCheckAt: now, lastCheckError: result.ok ? null : result.detail.slice(0, 300), ...(result.ok ? { verifiedAt: now } : {}) };
  await db.$transaction(async (tx) => {
    const key = { businessId_channel_adapter: { businessId: actor.businessId, channel, adapter: p.adapter } };
    const row = await tx.messagingProvider.upsert({ where: key, create: { businessId: actor.businessId, channel, adapter: p.adapter, ...data }, update: data });
    await recordAudit(tx, actor, { action: "messaging_provider.checked", entityType: "MessagingProvider", entityId: row.id, after: { channel, adapter: p.adapter, succeeded: result.ok, error: result.ok ? null : result.detail } });
  });
  if (!result.ok) throw new DomainError(`The check failed: ${result.detail}`, "CHECK_FAILED");
}

const providerStatusSchema = z.object({ channel: channelSchema, status: z.enum(["SANDBOX", "ACTIVE", "DISABLED"]) });

/** Switches a verified provider on (Sandbox or Active) or off, like any other integration: needs settings.manage. Never possible before a successful check. */
export async function setMessagingProviderStatus(actor: StaffActor, raw: unknown) {
  assertCan(actor, "messaging.manage");
  assertCan(actor, "settings.manage");
  const input = providerStatusSchema.parse(raw);
  const p = envProvider(input.channel);
  await db.$transaction(async (tx) => {
    const row = await tx.messagingProvider.findFirst({ where: { businessId: actor.businessId, channel: input.channel, adapter: p.adapter } });
    if (!row) throw new DomainError("Check the connection first.", "UNCONFIGURED");
    if (input.status !== "DISABLED" && (!p.ready || !row.verifiedAt || row.lastCheckError)) throw new DomainError("Check the connection successfully before switching it on.", "NOT_VERIFIED");
    const n = await tx.messagingProvider.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data: { status: input.status } });
    if (n.count !== 1) throw new ConflictError("This provider was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "messaging_provider.status_changed", entityType: "MessagingProvider", entityId: row.id, before: { status: row.status }, after: { status: input.status } });
  });
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/** Language of customer messages. A message without a template in it uses the English one. */
export async function getMessageLocale(actor: StaffActor): Promise<MessageLocale> {
  assertCan(actor, "messaging.view");
  const settings = await db.businessSettings.findUnique({ where: { businessId: actor.businessId }, select: { defaultLocale: true } });
  return isMessageLocale(settings?.defaultLocale) ? settings.defaultLocale : "en";
}

const localeSchema = z.object({ locale: z.enum(MESSAGE_LOCALES, "Choose a language") });

export async function setMessageLocale(actor: StaffActor, raw: unknown): Promise<void> {
  assertCan(actor, "messaging.manage");
  const { locale } = localeSchema.parse(raw);
  await db.$transaction(async (tx) => {
    const before = await tx.businessSettings.findUniqueOrThrow({ where: { businessId: actor.businessId }, select: { defaultLocale: true } });
    if (before.defaultLocale === locale) return;
    await tx.businessSettings.update({ where: { businessId: actor.businessId }, data: { defaultLocale: locale } });
    await recordAudit(tx, actor, { action: "messaging.language_changed", entityType: "BusinessSettings", entityId: actor.businessId, before: { locale: before.defaultLocale }, after: { locale } });
  });
}

/** Templates of one language. One without its own text shows the English text that is sent instead. */
export async function listTemplates(actor: StaffActor, locale: MessageLocale = "en") {
  assertCan(actor, "messaging.view");
  const found = await db.notificationTemplate.findMany({ where: { businessId: actor.businessId, locale: { in: [...new Set([locale, "en"])] }, event: { in: MESSAGE_EVENTS.map((e) => e.key) } } });
  const rows = found.filter((r) => r.locale === locale);
  return MESSAGE_EVENTS.flatMap((e) =>
    (["SMS", "EMAIL"] as const).map((channel) => {
      const row = rows.find((r) => r.event === e.key && r.channel === channel);
      const english = found.find((r) => r.locale === "en" && r.event === e.key && r.channel === channel);
      const def = english ? { subject: english.subject, body: english.body } : DEFAULT_TEMPLATES[e.key][channel];
      return { locale, event: e.key, label: e.label, channel, placeholders: e.placeholders, isCustom: !!row, active: row?.active ?? true, version: row?.version ?? 0, subject: row ? row.subject : def.subject, body: row?.body ?? def.body, updatedAt: row?.updatedAt ?? null };
    }),
  );
}

const templateSchema = z.object({
  event: z.string().refine((v) => MESSAGE_EVENTS.some((e) => e.key === v), "Choose an event"),
  channel: z.enum(["SMS", "EMAIL"]),
  locale: z.enum(MESSAGE_LOCALES).default("en"),
  subject: z.string().trim().max(150).optional().default(""),
  body: z.string().trim().min(5, "Write the message").max(2000),
  active: z.boolean().default(true),
  restoreDefault: z.boolean().default(false),
});

/** Saves (or restores the built-in English text of) one template in one language. Versioned and audited. */
export async function saveTemplate(actor: StaffActor, raw: unknown) {
  assertCan(actor, "messaging.manage");
  const input = templateSchema.parse(raw);
  const event = input.event as MessageEventKey;
  const channel = input.channel as Channel;
  const content = input.restoreDefault ? DEFAULT_TEMPLATES[event][channel] : { subject: input.subject || null, body: input.body };
  const errors: Record<string, string> = {};
  if (channel === "EMAIL" && !content.subject) errors.subject = "Enter a subject";
  if (channel === "SMS" && smsSegments(content.body) > 3) errors.body = "Keep SMS to 3 segments: 480 characters, or 210 with Bangla or other special letters";
  const unknown = unknownPlaceholders(event, content);
  if (unknown.length) errors.body = `Unknown placeholder(s): ${unknown.map((p) => `{{${p}}}`).join(", ")}`;
  if (Object.keys(errors).length) throw new ValidationError("Please correct the template.", errors);
  return db.$transaction(async (tx) => {
    const key = { businessId_event_channel_locale: { businessId: actor.businessId, event, channel, locale: input.locale } };
    const before = await tx.notificationTemplate.findUnique({ where: key });
    const saved = before
      ? await tx.notificationTemplate.update({ where: { id: before.id }, data: { subject: channel === "SMS" ? null : content.subject, body: content.body, active: input.active, version: { increment: 1 }, updatedById: actor.userId } })
      : await tx.notificationTemplate.create({ data: { businessId: actor.businessId, event, channel, locale: input.locale, purpose: "TRANSACTIONAL", subject: channel === "SMS" ? null : content.subject, body: content.body, active: input.active, updatedById: actor.userId } });
    await recordAudit(tx, actor, {
      action: input.restoreDefault ? "template.restored_default" : "template.updated",
      entityType: "NotificationTemplate",
      entityId: saved.id,
      before: before ? { subject: before.subject, body: before.body, active: before.active, version: before.version } : null,
      after: { event, channel, locale: input.locale, subject: saved.subject, body: saved.body, active: saved.active, version: saved.version },
    });
    return saved;
  });
}
