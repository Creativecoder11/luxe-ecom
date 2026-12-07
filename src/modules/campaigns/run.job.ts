import "server-only";
import { createHash } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { env } from "@/lib/env";
import { logger } from "@/lib/logging/logger";
import { recordAudit } from "@/modules/audit/service";
import { isModuleEnabled } from "@/modules/features/flags";
import type { SystemActor } from "@/modules/identity/actor";
import { maskRecipient, recipientFor } from "@/modules/messaging/consent";
import { attemptDelivery, messagingProviderConfigured, SENDING_MARK } from "@/modules/messaging/dispatch.service";
import { nextRecipients } from "./audience";
import { CAMPAIGN_EVENT, campaignDedupKey, canMoveCampaign, parseSegment, renderCampaign } from "./rules";
import { createUnsubscribeToken } from "./unsubscribe-token";

/** One run stays short: order messages share the worker. The next run continues where this one stopped. */
const MAX_MESSAGES = 100;
const MAX_MS = 40_000;
const PAGE = 25;
/** A message still marked as sending after this long belongs to a worker that stopped. */
const STUCK_MS = 10 * 60_000;

/** A type, not an interface, so it is assignable to a JSON job result. */
export type CampaignRunResult = { campaigns: number; sent: number; failed: number; notSent: number; waitingForProvider: number; completed: number };

const dueWhere = (businessId: string, now: Date): Prisma.CampaignWhereInput => ({ businessId, OR: [{ status: "RUNNING" }, { status: "SCHEDULED", scheduledAt: { lte: now } }] });
const stuckWhere = (businessId: string, now: Date): Prisma.MessageDispatchWhereInput => ({ businessId, event: CAMPAIGN_EVENT, status: "QUEUED", lastError: SENDING_MARK, updatedAt: { lt: new Date(now.getTime() - STUCK_MS) } });

/** False while the module is off (which includes "tables do not exist yet") or there is nothing to do. */
export async function hasCampaignWork(businessId: string): Promise<boolean> {
  if (!(await isModuleEnabled(businessId, "campaigns"))) return false;
  const now = new Date();
  return (await db.campaign.count({ where: dueWhere(businessId, now) })) > 0 || (await db.messageDispatch.count({ where: stuckWhere(businessId, now) })) > 0;
}

/** Messages with an unknown outcome are marked failed and never resent automatically (no double marketing). */
async function closeStuck(businessId: string, now: Date) {
  const stuck = await db.messageDispatch.findMany({ where: stuckWhere(businessId, now), select: { id: true }, take: 200 });
  for (const { id } of stuck) {
    const detail = "The worker stopped while sending. The outcome is unknown, so it was not sent again.";
    await db.$transaction(async (tx) => {
      const n = await tx.messageDispatch.updateMany({ where: { id, status: "QUEUED", lastError: SENDING_MARK }, data: { status: "FAILED", failedAt: now, lastError: detail } });
      if (n.count === 1) await tx.messageDispatchEvent.create({ data: { dispatchId: id, status: "FAILED", detail } });
    });
  }
}

/** Creates the recipient's dispatch and its campaign link. Null when another run already did. */
async function createDispatch(businessId: string, campaign: { id: string; channel: "SMS" | "EMAIL"; subject: string | null; body: string }, customerId: string, storeName: string): Promise<{ id: string; queued: boolean } | null> {
  const customer = await db.customer.findFirst({ where: { id: customerId, businessId }, select: { name: true, phoneE164: true, email: true } });
  if (!customer) return null;
  const recipient = recipientFor(campaign.channel, customer);
  const optOutUrl = `${env().APP_URL.replace(/\/+$/, "")}/unsubscribe/${createUnsubscribeToken(customerId, campaign.channel, env().AUTH_SECRET)}`;
  const message = renderCampaign(campaign, { customerName: customer.name, storeName }, optOutUrl);
  const status = recipient ? ("QUEUED" as const) : ("SKIPPED_NO_RECIPIENT" as const);
  try {
    return await db.$transaction(async (tx) => {
      const d = await tx.messageDispatch.create({
        data: {
          businessId,
          event: CAMPAIGN_EVENT,
          customerId,
          channel: campaign.channel,
          purpose: "MARKETING",
          recipientMasked: recipient ? maskRecipient(campaign.channel, recipient) : null,
          recipientHash: recipient ? createHash("sha256").update(recipient).digest("hex") : null,
          status,
          renderedSubject: message.subject,
          renderedBody: message.body,
          dedupKey: campaignDedupKey(campaign.id, customerId, campaign.channel),
          campaignDispatch: { create: { campaignId: campaign.id } },
          events: { create: { status, detail: recipient ? "Queued by a campaign." : "No valid contact for this channel." } },
        },
        select: { id: true },
      });
      return { id: d.id, queued: recipient !== null };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
    throw error;
  }
}

async function moveBySystem(actor: SystemActor, id: string, from: "SCHEDULED" | "RUNNING", to: "RUNNING" | "COMPLETED", now: Date): Promise<boolean> {
  if (!canMoveCampaign(from, to)) return false;
  return db.$transaction(async (tx) => {
    const n = await tx.campaign.updateMany({ where: { id, status: from }, data: to === "RUNNING" ? { status: to, startedAt: now } : { status: to, completedAt: now } });
    if (n.count !== 1) return false;
    await recordAudit(tx, actor, { action: "campaign.status_changed", entityType: "Campaign", entityId: id, before: { status: from }, after: { status: to }, reason: actor.label });
    return true;
  });
}

/**
 * Sends the next batch of every due campaign. One provider failure is recorded on its message and does
 * not stop the others. While the provider is not connected nothing is created and the campaign waits.
 */
export async function runCampaigns(businessId: string): Promise<CampaignRunResult> {
  const result: CampaignRunResult = { campaigns: 0, sent: 0, failed: 0, notSent: 0, waitingForProvider: 0, completed: 0 };
  if (!(await isModuleEnabled(businessId, "campaigns"))) return result;
  const actor: SystemActor = { kind: "system", businessId, label: "worker: campaigns" };
  const deadline = Date.now() + MAX_MS;
  await closeStuck(businessId, new Date());
  const [due, settings] = await Promise.all([
    db.campaign.findMany({ where: dueWhere(businessId, new Date()), orderBy: [{ scheduledAt: "asc" }, { id: "asc" }], take: 20 }),
    db.businessSettings.findUnique({ where: { businessId }, select: { storeName: true } }),
  ]);
  let budget = MAX_MESSAGES;
  for (const campaign of due) {
    if (budget <= 0 || Date.now() > deadline) break;
    result.campaigns++;
    const segment = parseSegment(campaign.segment);
    if (!segment || !(await messagingProviderConfigured(campaign.channel, businessId))) {
      result.waitingForProvider++;
      continue;
    }
    const startedAt = campaign.startedAt ?? new Date();
    if (campaign.status === "SCHEDULED" && !(await moveBySystem(actor, campaign.id, "SCHEDULED", "RUNNING", startedAt))) continue;
    let more = true;
    // Messages created by a run that stopped before handing them over.
    const pending = await db.messageDispatch.findMany({ where: { businessId, status: "QUEUED", lastError: null, campaignDispatch: { is: { campaignId: campaign.id } } }, select: { id: true }, take: budget });
    const queue: string[] = pending.map((p) => p.id);
    while (budget > 0 && Date.now() < deadline) {
      // A cancellation (or switching the module off) stops the campaign between two messages.
      const live = await db.campaign.count({ where: { id: campaign.id, status: "RUNNING" } });
      if (live !== 1 || !(await isModuleEnabled(businessId, "campaigns"))) break;
      let dispatchId = queue.shift();
      if (!dispatchId) {
        const ids = await nextRecipients(businessId, { id: campaign.id, channel: campaign.channel, startedAt }, segment, PAGE);
        if (ids.length === 0) {
          more = false;
          break;
        }
        for (const customerId of ids) {
          const created = await createDispatch(businessId, campaign, customerId, settings?.storeName ?? "");
          if (created?.queued) queue.push(created.id);
          else result.notSent++;
        }
        dispatchId = queue.shift();
        if (!dispatchId) continue;
      }
      budget--;
      try {
        const status = await attemptDelivery(dispatchId);
        if (status === "SENT" || status === "DELIVERED") result.sent++;
        else result.notSent++;
        // The provider was switched off meanwhile: wait instead of using up the audience.
        if (status === "UNCONFIGURED") break;
      } catch (error) {
        result.failed++;
        logger.warn({ campaignId: campaign.id, dispatchId, err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "campaign.message_failed");
      }
    }
    // Complete only when nobody is left and nothing is still queued or in flight.
    if (!more && queue.length === 0) {
      const open = await db.messageDispatch.count({ where: { status: "QUEUED", campaignDispatch: { is: { campaignId: campaign.id } } } });
      if (open === 0 && (await moveBySystem(actor, campaign.id, "RUNNING", "COMPLETED", new Date()))) result.completed++;
    }
  }
  return result;
}
