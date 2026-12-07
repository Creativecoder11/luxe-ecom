import "server-only";
import { z } from "zod";
import { Prisma, type DispatchStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { parseDhakaDateTime } from "@/modules/crm/work.service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { messagingProviderConfigured } from "@/modules/messaging/dispatch.service";
import { countAudience } from "./audience";
import { campaignSchema, canMoveCampaign, parseSegment, type CampaignChannel, type CampaignState } from "./rules";

type Tx = Prisma.TransactionClient;

export const CAMPAIGNS_PAGE_SIZE = 50;

async function guard(actor: StaffActor) {
  assertCan(actor, "campaigns.manage");
  await assertModuleEnabled(actor.businessId, "campaigns");
}

async function owned(client: Tx | typeof db, actor: StaffActor, id: string) {
  const campaign = await client.campaign.findFirst({ where: { id, businessId: actor.businessId } });
  if (!campaign) throw new NotFoundError("Campaign");
  return campaign;
}

/** Messages per delivery status, per campaign. */
async function dispatchCounts(campaignIds: string[]) {
  const rows = campaignIds.length
    ? await db.campaignDispatch.findMany({ where: { campaignId: { in: campaignIds } }, distinct: ["campaignId"], select: { campaignId: true } })
    : [];
  const out = new Map<string, Partial<Record<DispatchStatus, number>>>();
  for (const { campaignId } of rows) {
    const groups = await db.messageDispatch.groupBy({ by: ["status"], where: { campaignDispatch: { is: { campaignId } } }, _count: { _all: true } });
    out.set(campaignId, Object.fromEntries(groups.map((g) => [g.status, g._count._all])));
  }
  return out;
}

export async function listCampaigns(actor: StaffActor, page = 1) {
  await guard(actor);
  const current = Math.max(1, Math.floor(page));
  const where = { businessId: actor.businessId };
  const [rows, total] = await Promise.all([
    db.campaign.findMany({ where, orderBy: { createdAt: "desc" }, skip: (current - 1) * CAMPAIGNS_PAGE_SIZE, take: CAMPAIGNS_PAGE_SIZE }),
    db.campaign.count({ where }),
  ]);
  const counts = await dispatchCounts(rows.filter((r) => r.startedAt).map((r) => r.id));
  return {
    rows: rows.map((c) => {
      const k = counts.get(c.id) ?? {};
      return { ...c, sent: (k.SENT ?? 0) + (k.DELIVERED ?? 0), failed: k.FAILED ?? 0 };
    }),
    total,
    page: current,
    pageCount: Math.max(1, Math.ceil(total / CAMPAIGNS_PAGE_SIZE)),
  };
}

export async function getCampaign(actor: StaffActor, id: string) {
  await guard(actor);
  const campaign = await owned(db, actor, id);
  const segment = parseSegment(campaign.segment);
  const open = campaign.status === "DRAFT" || campaign.status === "SCHEDULED";
  const [counts, audience, providerReady] = await Promise.all([
    dispatchCounts([campaign.id]),
    open && segment ? countAudience(actor.businessId, segment, campaign.channel) : null,
    messagingProviderConfigured(campaign.channel, actor.businessId),
  ]);
  return { ...campaign, segment, counts: counts.get(campaign.id) ?? {}, audience, providerReady };
}

/** Choices for the audience form. */
export async function campaignFormOptions(actor: StaffActor) {
  await guard(actor);
  const [tags, settings, sms, email] = await Promise.all([
    db.customerTag.findMany({ where: { businessId: actor.businessId }, orderBy: { name: "asc" }, select: { name: true } }),
    db.businessSettings.findUnique({ where: { businessId: actor.businessId }, select: { storeName: true } }),
    messagingProviderConfigured("SMS", actor.businessId),
    messagingProviderConfigured("EMAIL", actor.businessId),
  ]);
  return { tags: tags.map((t) => t.name), storeName: settings?.storeName ?? "", providers: { SMS: sms, EMAIL: email } as Record<CampaignChannel, boolean> };
}

/** Two saves with the same name at once both pass the check above; the database's unique key refuses the second. */
function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/** Creates a campaign, or edits one that is still a draft. Saving never sends anything. */
export async function saveCampaign(actor: StaffActor, id: string | null, raw: unknown) {
  await guard(actor);
  const input = campaignSchema.parse(raw);
  const data = { name: input.name, channel: input.channel, subject: input.channel === "EMAIL" ? input.subject : null, body: input.body, segment: input.segment };
  const duplicate = await db.campaign.findFirst({ where: { businessId: actor.businessId, name: input.name, ...(id ? { id: { not: id } } : {}) }, select: { id: true } });
  if (duplicate) throw new ValidationError("A campaign with this name already exists.", { name: "Already used" });
  try {
    return await db.$transaction(async (tx) => {
      if (!id) {
        const created = await tx.campaign.create({ data: { ...data, businessId: actor.businessId, createdById: actor.userId } });
        await recordAudit(tx, actor, { action: "campaign.created", entityType: "Campaign", entityId: created.id, after: data });
        return created.id;
      }
      const before = await owned(tx, actor, id);
      const n = await tx.campaign.updateMany({ where: { id: before.id, status: "DRAFT" }, data });
      if (n.count !== 1) throw new ConflictError("Only a draft can be edited. Move the campaign back to draft first.");
      await recordAudit(tx, actor, { action: "campaign.updated", entityType: "Campaign", entityId: id, before: { name: before.name, channel: before.channel, subject: before.subject, body: before.body, segment: before.segment }, after: data });
      return before.id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError("A campaign with this name already exists.", { name: "Already used" });
    throw error;
  }
}

async function move(tx: Tx, actor: StaffActor, id: string, to: CampaignState, data: Prisma.CampaignUpdateManyMutationInput, reason?: string) {
  const before = await owned(tx, actor, id);
  if (!canMoveCampaign(before.status, to)) throw new ConflictError("This campaign can no longer be changed that way.");
  const n = await tx.campaign.updateMany({ where: { id: before.id, status: before.status }, data: { ...data, status: to } });
  if (n.count !== 1) throw new ConflictError("This campaign was just changed by someone else. Reload and try again.");
  await recordAudit(tx, actor, { action: "campaign.status_changed", entityType: "Campaign", entityId: id, before: { status: before.status }, after: { status: to, scheduledAt: data.scheduledAt ?? null }, reason: reason ?? null });
}

const scheduleSchema = z.object({ scheduledAt: z.string().trim().optional().default("") });

/**
 * Confirms the campaign for sending now (empty time) or later; the worker sends it. Without a connected
 * provider it is refused and stays a draft: nothing is queued that could not really be sent.
 */
export async function scheduleCampaign(actor: StaffActor, id: string, raw: unknown) {
  await guard(actor);
  const { scheduledAt } = scheduleSchema.parse(raw);
  const at = scheduledAt ? parseDhakaDateTime(scheduledAt, "scheduledAt") : new Date();
  if (scheduledAt && at.getTime() < Date.now() - 60_000) throw new ValidationError("Choose a time in the future.", { scheduledAt: "Choose a time in the future" });
  const campaign = await owned(db, actor, id);
  const segment = parseSegment(campaign.segment);
  if (!segment) throw new DomainError("The audience is not valid any more. Edit the campaign and save it again.", "INVALID_SEGMENT");
  if (!(await messagingProviderConfigured(campaign.channel, actor.businessId))) {
    throw new DomainError(`No ${campaign.channel === "SMS" ? "SMS" : "email"} provider is connected, so this campaign cannot be sent. It stays a draft. Connect a provider in Messages first.`, "UNCONFIGURED");
  }
  const audience = await countAudience(actor.businessId, segment, campaign.channel);
  if (audience.ready === 0) throw new DomainError("Nobody in this audience has given marketing consent for this channel.", "EMPTY_AUDIENCE");
  await db.$transaction((tx) => move(tx, actor, id, "SCHEDULED", { scheduledAt: at }));
}

export async function unscheduleCampaign(actor: StaffActor, id: string) {
  await guard(actor);
  await db.$transaction((tx) => move(tx, actor, id, "DRAFT", { scheduledAt: null }));
}

const cancelSchema = z.object({ reason: z.string().trim().min(3, "Say why").max(300) });

/** Final. Messages already handed to the provider cannot be recalled; no further ones are sent. */
export async function cancelCampaign(actor: StaffActor, id: string, raw: unknown) {
  await guard(actor);
  const { reason } = cancelSchema.parse(raw);
  await db.$transaction((tx) => move(tx, actor, id, "CANCELLED", { cancelReason: reason }, reason));
}
