import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { MAX_REPLY_TEMPLATES, REPLY_TEMPLATE_PREFIX, replyTemplateEvent, unknownReplyPlaceholders } from "./reply-template.rules";

/** Kept in notification_templates (channel EMAIL, locale en). No message event has this prefix, so nothing sends them. */
const where = (businessId: string): Prisma.NotificationTemplateWhereInput => ({ businessId, event: { startsWith: REPLY_TEMPLATE_PREFIX } });

export async function listReplyTemplates(actor: StaffActor, options: { activeOnly?: boolean } = {}) {
  assertCan(actor, "support.view");
  const rows = await db.notificationTemplate.findMany({ where: { ...where(actor.businessId), ...(options.activeOnly ? { active: true } : {}) }, orderBy: [{ active: "desc" }, { subject: "asc" }], take: MAX_REPLY_TEMPLATES, select: { id: true, subject: true, body: true, active: true, version: true, updatedAt: true } });
  return rows.map(({ subject, ...r }) => ({ ...r, title: subject ?? "Template" }));
}

const schema = z.object({ title: z.string().trim().min(2, "Enter a name").max(80), body: z.string().trim().min(5, "Write the reply").max(2000), active: z.boolean().default(true) });

/** Creates a template, or changes an existing one (versioned, audited). */
export async function saveReplyTemplate(actor: StaffActor, id: string | null, raw: unknown): Promise<void> {
  assertCan(actor, "support.manage");
  const input = schema.parse(raw);
  const unknown = unknownReplyPlaceholders(input.body);
  if (unknown.length) throw new ValidationError("Please correct the template.", { body: `Unknown placeholder(s): ${unknown.map((p) => `{{${p}}}`).join(", ")}` });
  const event = replyTemplateEvent(input.title);
  if (!event) throw new ValidationError("Use letters or numbers in the name.", { title: "Use letters or numbers" });
  try {
    await db.$transaction(async (tx) => {
      const before = id ? await tx.notificationTemplate.findFirst({ where: { id, ...where(actor.businessId) } }) : null;
      if (id && !before) throw new NotFoundError("Reply template");
      if (!before && (await tx.notificationTemplate.count({ where: where(actor.businessId) })) >= MAX_REPLY_TEMPLATES) throw new ValidationError(`At most ${MAX_REPLY_TEMPLATES} reply templates.`);
      const saved = before
        ? await tx.notificationTemplate.update({ where: { id: before.id }, data: { subject: input.title, body: input.body, active: input.active, version: { increment: 1 }, updatedById: actor.userId } })
        : await tx.notificationTemplate.create({ data: { businessId: actor.businessId, event, channel: "EMAIL", locale: "en", purpose: "TRANSACTIONAL", subject: input.title, body: input.body, active: input.active, updatedById: actor.userId } });
      await recordAudit(tx, actor, { action: before ? "reply_template.updated" : "reply_template.created", entityType: "NotificationTemplate", entityId: saved.id, before: before ? { title: before.subject, body: before.body, active: before.active } : undefined, after: { title: saved.subject, body: saved.body, active: saved.active } });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new ConflictError("A template with a similar name already exists.");
    throw error;
  }
}
