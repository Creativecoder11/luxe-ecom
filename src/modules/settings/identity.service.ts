import "server-only";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, type StaffActor } from "@/modules/identity/actor";

export interface StoreIdentity {
  storeName: string;
  supportEmail: string | null;
  supportPhone: string | null;
}

/** Printed on invoices, packing slips and messages. */
export async function getStoreIdentity(businessId: string): Promise<StoreIdentity> {
  return db.businessSettings.findUniqueOrThrow({ where: { businessId }, select: { storeName: true, supportEmail: true, supportPhone: true } });
}

/** Business identity and the customer return window (existing columns, existing tables). */
export async function getBusinessIdentity(actor: StaffActor) {
  assertCan(actor, "settings.view");
  return readIdentity(actor.businessId);
}

async function readIdentity(businessId: string) {
  const [settings, business] = await Promise.all([
    db.businessSettings.findUniqueOrThrow({ where: { businessId }, select: { storeName: true, supportEmail: true, supportPhone: true, returnWindowDays: true } }),
    db.business.findUniqueOrThrow({ where: { id: businessId }, select: { legalName: true } }),
  ]);
  return { ...settings, legalName: business.legalName };
}

export const businessIdentitySchema = z.object({
  storeName: z.string().trim().min(2, "Enter the store name").max(80),
  legalName: z.string().trim().max(160).optional().default(""),
  supportEmail: z.union([z.literal(""), z.email("Enter a valid email")]).optional().default(""),
  // Support lines may be landlines or short codes, so only the characters are checked.
  supportPhone: z.string().trim().max(30).regex(/^[+\d\s()-]*$/, "Enter a phone number").optional().default(""),
  // Not z.coerce: a cleared field must be an error, never 0 (which switches customer returns off).
  returnWindowDays: z.string().trim().regex(/^\d{1,3}$/, "Enter a whole number of days").transform(Number).pipe(z.number().max(365, "At most 365 days")),
});

export async function updateBusinessIdentity(actor: StaffActor, raw: unknown) {
  assertCan(actor, "settings.manage");
  const input = businessIdentitySchema.parse(raw);
  const before = await readIdentity(actor.businessId);
  await db.$transaction(async (tx) => {
    const after = { storeName: input.storeName, supportEmail: input.supportEmail || null, supportPhone: input.supportPhone || null, returnWindowDays: input.returnWindowDays };
    await tx.businessSettings.update({ where: { businessId: actor.businessId }, data: after });
    await tx.business.update({ where: { id: actor.businessId }, data: { legalName: input.legalName || null } });
    await recordAudit(tx, actor, { action: "settings.identity_updated", entityType: "BusinessSettings", entityId: actor.businessId, before, after: { ...after, legalName: input.legalName || null } });
  });
}
