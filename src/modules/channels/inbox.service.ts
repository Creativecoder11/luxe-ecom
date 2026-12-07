import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma, type ProviderStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logging/logger";
import { maskPhone, normalizeBdMobile } from "@/lib/phone";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { callableEnvironment } from "@/integrations/config";
import { checkMetaConnection, META_CREDENTIAL_ENV, metaChannelConfigured, metaConfig, metaMessagingState, parseMetaMessages, sendMetaText, sendWhatsAppTemplate, verifyMetaSignature, type InboundMetaMessage, type MetaConfig, type MetaSendResult } from "@/integrations/meta";
import { recordAudit } from "@/modules/audit/service";
import { findCustomerByPhone } from "@/modules/crm/customer-360";
import { createLead } from "@/modules/crm/work.service";
import { assertModuleEnabled, isModuleEnabled } from "@/modules/features/flags";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { assigneeScopeWhere, linkableCustomerId, linkScope } from "@/modules/identity/scope";
import { canReplyNow, isInboxChannel, parseWhatsAppTemplates, phoneFromSender, REPLY_MAX, replyWindowEndsAt, TEMPLATE_PARAM_MAX, templateKey, templateParams } from "./rules";

type Tx = Prisma.TransactionClient;

export const INBOX_PAGE_SIZE = 50;
const MESSAGES_SHOWN = 200;
const REPLY_LIMIT = { name: "inbox:reply", limit: 60, windowSeconds: 10 * 60 };
const SAME_REPLY_LIMIT = { name: "inbox:same-reply", limit: 1, windowSeconds: 30 };
const CHECK_LIMIT = { name: "inbox:check", limit: 10, windowSeconds: 10 * 60 };
const META_ADAPTER = "meta";

async function guard(actor: StaffActor) {
  assertCan(actor, "channels.manage");
  await assertModuleEnabled(actor.businessId, "inbox");
}

// ── Connection ─────────────────────────────────────────────────────────────

const metaRow = (businessId: string) => db.integrationCredentialReference.findUnique({ where: { businessId_kind_adapter: { businessId, kind: "META", adapter: META_ADAPTER } } });

/** Credentials, INTEGRATIONS_ENABLED and a SANDBOX/ACTIVE row (D-055, D-057); null means not connected. */
async function connectedConfig(businessId: string): Promise<MetaConfig | null> {
  const config = metaConfig();
  if (!config) return null;
  const row = await metaRow(businessId);
  return row && callableEnvironment(row.status) ? config : null;
}

export async function inboxConnection(actor: StaffActor) {
  await guard(actor);
  const ready = metaConfig() !== null;
  const row = await metaRow(actor.businessId);
  const state = metaMessagingState();
  return {
    ready,
    status: (ready ? (row?.status ?? "UNCONFIGURED") : "UNCONFIGURED") as ProviderStatus,
    reason: state.missingEnv.length ? `${state.reason} Missing: ${state.missingEnv.join(", ")}.` : ready ? state.reason : "Credentials are set, but integrations are off (INTEGRATIONS_ENABLED).",
    verifiedAt: row?.verifiedAt ?? null,
    lastCheckAt: row?.lastCheckAt ?? null,
    lastCheckError: row?.lastCheckError ?? null,
  };
}

/** Reads our own account from Meta once (nothing is sent). verifiedAt changes only on a real success. */
export async function checkMeta(actor: StaffActor) {
  await guard(actor);
  if (!metaConfig()) throw new DomainError("Meta is not configured.", "UNCONFIGURED");
  await consumeRateLimit(db, CHECK_LIMIT, actor.userId);
  const result = await checkMetaConnection();
  const now = new Date();
  const data = { credentialRef: META_CREDENTIAL_ENV, lastCheckAt: now, lastCheckError: result.ok ? null : result.detail.slice(0, 300), ...(result.ok ? { verifiedAt: now } : {}) };
  await db.$transaction(async (tx) => {
    const row = await tx.integrationCredentialReference.upsert({
      where: { businessId_kind_adapter: { businessId: actor.businessId, kind: "META", adapter: META_ADAPTER } },
      create: { businessId: actor.businessId, kind: "META", adapter: META_ADAPTER, ...data },
      update: data,
    });
    await recordAudit(tx, actor, { action: "integration.checked", entityType: "IntegrationCredentialReference", entityId: row.id, after: { kind: "META", succeeded: result.ok, error: result.ok ? null : result.detail } });
  });
  if (!result.ok) throw new DomainError(`The check failed: ${result.detail}`, "CHECK_FAILED");
}

const statusSchema = z.object({ status: z.enum(["SANDBOX", "ACTIVE", "DISABLED"]) });

export async function setMetaStatus(actor: StaffActor, raw: unknown) {
  await guard(actor);
  assertCan(actor, "settings.manage");
  const { status } = statusSchema.parse(raw);
  await db.$transaction(async (tx) => {
    const row = await tx.integrationCredentialReference.findFirst({ where: { businessId: actor.businessId, kind: "META", adapter: META_ADAPTER } });
    if (!row) throw new DomainError("Check the connection first.", "UNCONFIGURED");
    if (status !== "DISABLED" && (!metaConfig() || !row.verifiedAt || row.lastCheckError)) throw new DomainError("Check the connection successfully before switching it on.", "NOT_VERIFIED");
    const n = await tx.integrationCredentialReference.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data: { status } });
    if (n.count !== 1) throw new ConflictError("This connection was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: "integration.status_changed", entityType: "IntegrationCredentialReference", entityId: row.id, before: { status: row.status }, after: { status } });
  });
}

// ── Webhook ────────────────────────────────────────────────────────────────

/** Verify token for Meta's subscription request; null (404) unless credentials are set and the module is on. */
export async function metaVerifyToken(businessId: string): Promise<string | null> {
  const config = metaConfig();
  return config && (await isModuleEnabled(businessId, "inbox")) ? config.verifyToken : null;
}

/** One customer message: webhook record, conversation and message commit together; a repeat is a no-op. */
async function storeInbound(businessId: string, m: InboundMetaMessage): Promise<boolean> {
  try {
    await db.$transaction(async (tx) => {
      const now = new Date();
      // The text lives in channel_messages only; the webhook record keeps no customer data.
      await tx.webhookEvent.create({ data: { businessId, provider: META_ADAPTER, kind: `${m.channel}.message`, externalId: `${m.channel}:${m.messageId}`.slice(0, 400), payload: { channel: m.channel, messageId: m.messageId }, status: "PROCESSED", attempts: 1, processedAt: now } });
      const key = { businessId_provider_externalId: { businessId, provider: m.channel, externalId: m.senderId } };
      const existing = await tx.channelConversation.findUnique({ where: key, select: { id: true, lastMessageAt: true, displayName: true } });
      const phone = phoneFromSender(m.channel, m.senderId);
      const known = !existing && phone ? await findCustomerByPhone(tx, businessId, phone) : null;
      const conversation = existing
        ? await tx.channelConversation.update({
            where: { id: existing.id },
            // A new message reopens the conversation.
            data: { closedAt: null, lastMessageAt: m.sentAt > existing.lastMessageAt ? m.sentAt : existing.lastMessageAt, displayName: m.displayName ?? existing.displayName },
            select: { id: true },
          })
        : await tx.channelConversation.create({ data: { businessId, provider: m.channel, externalId: m.senderId, displayName: m.displayName, customerId: known?.id ?? null, lastMessageAt: m.sentAt }, select: { id: true } });
      await tx.channelMessage.create({ data: { businessId, conversationId: conversation.id, direction: "INBOUND", externalId: m.messageId, body: m.body, sentAt: m.sentAt } });
    });
    return true;
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    const seen = await db.webhookEvent.findUnique({ where: { provider_externalId: { provider: META_ADAPTER, externalId: `${m.channel}:${m.messageId}`.slice(0, 400) } }, select: { id: true } });
    // Two first messages of one sender at the same time: not a repeat, so Meta must deliver it again.
    if (!seen) throw error;
    return false;
  }
}

export type MetaWebhookResult = "not_found" | "unauthorized" | "invalid" | "ok";

/** Verifies the signature over the raw body, then stores customer messages. Orders are never created. */
export async function handleMetaWebhook(businessId: string, rawBody: Uint8Array, signature: string | null): Promise<MetaWebhookResult> {
  if (!metaConfig() || !(await isModuleEnabled(businessId, "inbox"))) return "not_found";
  const config = await connectedConfig(businessId);
  if (!config) return "not_found";
  if (!verifyMetaSignature(rawBody, signature, config.appSecret)) return "unauthorized";
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    return "invalid";
  }
  for (const message of parseMetaMessages(payload, config.accounts)) await storeInbound(businessId, message);
  return "ok";
}

// ── Inbox ──────────────────────────────────────────────────────────────────

function senderView(actor: StaffActor, c: { provider: string; externalId: string; displayName: string | null }) {
  const phone = phoneFromSender(c.provider, c.externalId);
  const pii = can(actor, "customers.pii");
  const contact = c.provider === "whatsapp" ? (pii ? (phone ?? `+${c.externalId}`) : maskPhone(phone ?? c.externalId)) : null;
  return { name: c.displayName ?? (c.provider === "messenger" ? `Messenger user …${c.externalId.slice(-4)}` : "WhatsApp user"), contact };
}

async function staffNames(ids: (string | null)[]): Promise<Record<string, string>> {
  const unique = [...new Set(ids.filter((v): v is string => !!v))];
  const users = unique.length ? await db.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } }) : [];
  return Object.fromEntries(users.map((u) => [u.id, u.name]));
}

export async function listConversations(actor: StaffActor, filters: { view?: string; page?: number }) {
  await guard(actor);
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const where: Prisma.ChannelConversationWhereInput = {
    AND: [await assigneeScopeWhere(actor)],
    businessId: actor.businessId,
    ...(filters.view === "closed" ? { closedAt: { not: null } } : { closedAt: null }),
    ...(filters.view === "mine" ? { assigneeId: actor.userId } : {}),
    ...(filters.view === "unassigned" ? { assigneeId: null } : {}),
  };
  const [rows, total] = await Promise.all([
    db.channelConversation.findMany({
      where,
      orderBy: { lastMessageAt: "desc" },
      skip: (page - 1) * INBOX_PAGE_SIZE,
      take: INBOX_PAGE_SIZE,
      include: { customer: { select: { id: true, name: true } }, lead: { select: { id: true, number: true } }, channelMessages: { orderBy: { sentAt: "desc" }, take: 1, select: { body: true, direction: true } } },
    }),
    db.channelConversation.count({ where }),
  ]);
  const names = await staffNames(rows.map((r) => r.assigneeId));
  return {
    rows: rows.map((r) => ({ id: r.id, provider: r.provider, lastMessageAt: r.lastMessageAt, closed: r.closedAt !== null, customer: r.customer, lead: r.lead, assignee: r.assigneeId ? (names[r.assigneeId] ?? "Former staff") : null, last: r.channelMessages[0] ?? null, ...senderView(actor, r) })),
    page,
    pageCount: Math.max(1, Math.ceil(total / INBOX_PAGE_SIZE)),
  };
}

/** Limited staff reach only conversations assigned to them (or their team). `scope` is built before a transaction. */
async function owned(client: Tx | typeof db, actor: StaffActor, id: string, scope: Awaited<ReturnType<typeof assigneeScopeWhere>>) {
  const c = await client.channelConversation.findFirst({ where: { AND: [scope], id, businessId: actor.businessId } });
  if (!c) throw new NotFoundError("Conversation");
  return c;
}

async function lastInboundAt(conversationId: string): Promise<Date | null> {
  const m = await db.channelMessage.findFirst({ where: { conversationId, direction: "INBOUND" }, orderBy: { sentAt: "desc" }, select: { sentAt: true } });
  return m?.sentAt ?? null;
}

export async function getConversation(actor: StaffActor, id: string) {
  await guard(actor);
  const c = await db.channelConversation.findFirst({
    where: { AND: [await assigneeScopeWhere(actor)], id, businessId: actor.businessId },
    include: { customer: { select: { id: true, name: true } }, lead: { select: { id: true, number: true, name: true } }, channelMessages: { orderBy: { sentAt: "desc" }, take: MESSAGES_SHOWN } },
  });
  if (!c) throw new NotFoundError("Conversation");
  const [config, inboundAt, names, staff] = await Promise.all([
    connectedConfig(actor.businessId),
    lastInboundAt(c.id),
    staffNames([c.assigneeId, ...c.channelMessages.map((m) => m.authorId)]),
    db.staffMember.findMany({ where: { businessId: actor.businessId, status: "ACTIVE", user: { status: "ACTIVE" } }, select: { userId: true, user: { select: { name: true } } }, orderBy: { user: { name: "asc" } } }),
  ]);
  const channel = isInboxChannel(c.provider) ? c.provider : null;
  const connected = !!config && !!channel && metaChannelConfigured(config, channel);
  const pii = can(actor, "customers.pii");
  return {
    id: c.id,
    provider: c.provider,
    closed: c.closedAt !== null,
    assigneeId: c.assigneeId,
    customer: c.customer,
    lead: c.lead,
    ...senderView(actor, c),
    /** Prefills the lead form: shown to staff who may see contact details. */
    phone: pii ? phoneFromSender(c.provider, c.externalId) : null,
    messages: c.channelMessages.map((m) => ({ id: m.id, direction: m.direction, body: m.body, sentAt: m.sentAt, author: m.authorId ? (names[m.authorId] ?? "Former staff") : null })).reverse(),
    truncated: c.channelMessages.length === MESSAGES_SHOWN,
    staff: staff.map((s) => ({ id: s.userId, name: s.user.name })),
    reply: { connected, open: canReplyNow(inboundAt), endsAt: replyWindowEndsAt(inboundAt), max: channel ? REPLY_MAX[channel] : 0, templates: connected && channel === "whatsapp" ? parseWhatsAppTemplates(process.env.META_WHATSAPP_TEMPLATES) : [] },
  };
}

export async function assignConversation(actor: StaffActor, id: string, assigneeId: string) {
  await guard(actor);
  const scope = await assigneeScopeWhere(actor);
  await db.$transaction(async (tx) => {
    const c = await owned(tx, actor, id, scope);
    if (assigneeId) {
      const staff = await tx.staffMember.findFirst({ where: { userId: assigneeId, businessId: actor.businessId, status: "ACTIVE", user: { status: "ACTIVE" } }, select: { userId: true } });
      if (!staff) throw new ValidationError("Choose an active staff member.", { assigneeId: "Choose an active staff member" });
    }
    await tx.channelConversation.update({ where: { id: c.id }, data: { assigneeId: assigneeId || null } });
    await recordAudit(tx, actor, { action: "conversation.assigned", entityType: "ChannelConversation", entityId: c.id, before: { assigneeId: c.assigneeId }, after: { assigneeId: assigneeId || null } });
  });
}

export async function setConversationClosed(actor: StaffActor, id: string, closed: boolean) {
  await guard(actor);
  const scope = await assigneeScopeWhere(actor);
  await db.$transaction(async (tx) => {
    const c = await owned(tx, actor, id, scope);
    const n = await tx.channelConversation.updateMany({ where: { id: c.id, closedAt: closed ? null : { not: null } }, data: { closedAt: closed ? new Date() : null } });
    if (n.count !== 1) throw new ConflictError("This conversation was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: closed ? "conversation.closed" : "conversation.reopened", entityType: "ChannelConversation", entityId: c.id });
  });
}

const linkCustomerSchema = z.object({ phone: z.string().trim().max(30) });

/** Links by the customer's phone number; an empty number removes the link. */
export async function linkConversationCustomer(actor: StaffActor, id: string, raw: unknown) {
  await guard(actor);
  assertCan(actor, "customers.manage");
  const { phone } = linkCustomerSchema.parse(raw);
  const scope = await linkScope(actor);
  await db.$transaction(async (tx) => {
    const c = await owned(tx, actor, id, scope.assigned);
    let customerId: string | null = null;
    if (phone) {
      const p = normalizeBdMobile(phone);
      if (!p.ok) throw new ValidationError("Enter a valid Bangladesh mobile number.", { phone: "Enter a valid Bangladesh mobile number" });
      customerId = await linkableCustomerId(tx, actor, scope, await findCustomerByPhone(tx, actor.businessId, p.e164));
      if (!customerId) throw new ValidationError("No customer has this number. Create a lead instead.", { phone: "No customer has this number" });
    }
    await tx.channelConversation.update({ where: { id: c.id }, data: { customerId } });
    await recordAudit(tx, actor, { action: "conversation.customer_linked", entityType: "ChannelConversation", entityId: c.id, before: { customerId: c.customerId }, after: { customerId } });
  });
}

const linkLeadSchema = z.object({ number: z.string().trim().max(30) });

/** Links by lead number (LEAD-000001); an empty number removes the link. */
export async function linkConversationLead(actor: StaffActor, id: string, raw: unknown) {
  await guard(actor);
  assertCan(actor, "customers.manage");
  const number = linkLeadSchema.parse(raw).number.toUpperCase();
  const scope = await assigneeScopeWhere(actor);
  await db.$transaction(async (tx) => {
    const c = await owned(tx, actor, id, scope);
    const lead = number ? await tx.lead.findFirst({ where: { businessId: actor.businessId, number, ...scope }, select: { id: true, customerId: true } }) : null;
    if (number && !lead) throw new ValidationError("No lead has this number.", { number: "No lead has this number" });
    // A lead that already belongs to a customer also tells us who is writing.
    const customerId = c.customerId ?? lead?.customerId ?? null;
    await tx.channelConversation.update({ where: { id: c.id }, data: { leadId: lead?.id ?? null, customerId } });
    await recordAudit(tx, actor, { action: "conversation.lead_linked", entityType: "ChannelConversation", entityId: c.id, before: { leadId: c.leadId, customerId: c.customerId }, after: { leadId: lead?.id ?? null, customerId } });
  });
}

/** Creates a lead through the CRM service (its own checks and audit), then links it. */
export async function createLeadFromConversation(actor: StaffActor, id: string, raw: unknown) {
  await guard(actor);
  const conversation = await owned(db, actor, id, await assigneeScopeWhere(actor));
  if (conversation.leadId) throw new ConflictError("This conversation already has a lead.");
  const input = z.object({ name: z.string().optional(), phone: z.string().optional(), email: z.string().optional(), interest: z.string().optional() }).parse(raw);
  const lead = await createLead(actor, { ...input, source: conversation.provider === "messenger" ? "FACEBOOK" : "OTHER", assigneeId: conversation.assigneeId ?? actor.userId });
  await db.$transaction(async (tx) => {
    const n = await tx.channelConversation.updateMany({ where: { id, businessId: actor.businessId, leadId: null }, data: { leadId: lead.id, ...(conversation.customerId ? {} : { customerId: lead.customerId }) } });
    if (n.count !== 1) throw new ConflictError(`Lead ${lead.number} was created, but this conversation was linked to another lead meanwhile.`);
    await recordAudit(tx, actor, { action: "conversation.lead_linked", entityType: "ChannelConversation", entityId: id, after: { leadId: lead.id } });
  });
  return lead.number;
}

const replySchema = z.object({ body: z.string().trim().min(1, "Write a reply").max(4096) });

/**
 * Sends a reply. Refused unless the channel is connected and the customer wrote in the last 24 hours.
 * The message is stored only after Meta accepted it and returned its own message id.
 */
export async function replyToConversation(actor: StaffActor, id: string, raw: unknown) {
  await guard(actor);
  const { body } = replySchema.parse(raw);
  const c = await owned(db, actor, id, await assigneeScopeWhere(actor));
  if (!isInboxChannel(c.provider)) throw new DomainError("This channel cannot be replied to.", "UNCONFIGURED");
  if (body.length > REPLY_MAX[c.provider]) throw new ValidationError("The reply is too long.", { body: `Up to ${REPLY_MAX[c.provider]} characters` });
  const config = await connectedConfig(actor.businessId);
  if (!config || !metaChannelConfigured(config, c.provider)) throw new DomainError("This channel is not connected. Nothing was sent.", "UNCONFIGURED");
  if (!canReplyNow(await lastInboundAt(c.id))) throw new DomainError("The 24-hour reply window has passed. Call the customer instead.", "WINDOW_CLOSED");
  const { provider } = c;
  await sendAndRecord(actor, c, body, () => sendMetaText(config, provider, c.externalId, body));
}

const templateReplySchema = z.object({ template: z.string().min(1, "Choose a template"), values: z.string().max(2000).default("") });

/** Sends an approved WhatsApp template (the owner lists them in META_WHATSAPP_TEMPLATES), also after the 24-hour window. */
export async function sendTemplateReply(actor: StaffActor, id: string, raw: unknown) {
  await guard(actor);
  const input = templateReplySchema.parse(raw);
  const c = await owned(db, actor, id, await assigneeScopeWhere(actor));
  if (c.provider !== "whatsapp") throw new DomainError("Templates exist for WhatsApp only.", "UNCONFIGURED");
  const template = parseWhatsAppTemplates(process.env.META_WHATSAPP_TEMPLATES).find((t) => templateKey(t) === input.template);
  if (!template) throw new ValidationError("Choose a template.", { template: "Choose a template" });
  const params = templateParams(template, input.values);
  if (!params) throw new ValidationError("Please correct the values.", { values: template.params ? `Enter ${template.params} value(s), one per line, up to ${TEMPLATE_PARAM_MAX} characters each` : "This template has no values" });
  const config = await connectedConfig(actor.businessId);
  if (!config || !metaChannelConfigured(config, "whatsapp")) throw new DomainError("This channel is not connected. Nothing was sent.", "UNCONFIGURED");
  const body = [`Template ${template.name} (${template.language})`, ...params].join("\n");
  await sendAndRecord(actor, c, body, () => sendWhatsAppTemplate(config, c.externalId, { name: template.name, language: template.language, params }));
}

async function sendAndRecord(actor: StaffActor, c: { id: string }, body: string, send: () => Promise<MetaSendResult>) {
  await consumeRateLimit(db, REPLY_LIMIT, actor.userId);
  const repeated = await db.channelMessage.findFirst({ where: { conversationId: c.id, direction: "OUTBOUND", body, sentAt: { gt: new Date(Date.now() - 30_000) } }, select: { id: true } });
  if (repeated) throw new ConflictError("This exact reply was just sent.");
  // Atomic, unlike the check above: two clicks at the same moment send once.
  await consumeRateLimit(db, SAME_REPLY_LIMIT, `${c.id}:${createHash("sha256").update(body).digest("hex")}`);
  const result = await send();
  if (!result.ok) throw new DomainError(`Not sent: ${result.detail}`, "SEND_FAILED");
  const now = new Date();
  try {
    await db.$transaction(async (tx) => {
      await tx.channelMessage.createMany({ data: [{ businessId: actor.businessId, conversationId: c.id, direction: "OUTBOUND", externalId: result.messageId, body, authorId: actor.userId, sentAt: now }], skipDuplicates: true });
      await tx.channelConversation.updateMany({ where: { id: c.id, lastMessageAt: { lt: now } }, data: { lastMessageAt: now } });
      await recordAudit(tx, actor, { action: "conversation.replied", entityType: "ChannelConversation", entityId: c.id, after: { messageId: result.messageId } });
    });
  } catch (error) {
    logger.error({ conversationId: c.id, messageId: result.messageId, err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "inbox.reply_not_recorded");
    throw new DomainError("The reply was sent, but saving it here failed. Do not send it again.", "NOT_RECORDED");
  }
}
