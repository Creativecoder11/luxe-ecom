import "server-only";
import { z } from "zod";
import type { ConsentChannel } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { DomainError } from "@/lib/errors";
import { writeConsent } from "./customer-360";

/** Marketing channels a customer can opt in to from their account (opt-in, default off). */
export const SELF_SERVICE_CHANNELS: readonly ConsentChannel[] = ["SMS", "EMAIL"];

/** The account's own customer record, or null (registered but never ordered; D-033 forbids phone linking). */
async function ownCustomer(businessId: string, userId: string) {
  const c = await db.customer.findUnique({ where: { userId }, select: { id: true, businessId: true } });
  return c && c.businessId === businessId ? c : null;
}

export async function getMarketingPreferences(businessId: string, userId: string) {
  const c = await ownCustomer(businessId, userId);
  if (!c) return null;
  const rows = await db.customerConsent.findMany({ where: { customerId: c.id, purpose: "MARKETING" } });
  return Object.fromEntries(SELF_SERVICE_CHANNELS.map((ch) => [ch, rows.find((r) => r.channel === ch)?.granted ?? false])) as Record<ConsentChannel, boolean>;
}

const prefsSchema = z.object({ SMS: z.boolean(), EMAIL: z.boolean() });

/**
 * Saves marketing opt-ins with an append-only consent log entry (FR-MSG-02). Nothing is sent
 * yet: messaging and providers arrive in Gate 6.
 */
export async function saveMarketingPreferences(businessId: string, userId: string, raw: unknown) {
  const prefs = prefsSchema.parse(raw);
  const c = await ownCustomer(businessId, userId);
  if (!c) throw new DomainError("Preferences become available after your first order.", "NO_CUSTOMER_RECORD");
  await db.$transaction(async (tx) => {
    for (const channel of SELF_SERVICE_CHANNELS) {
      await writeConsent(tx, { customerId: c.id, channel, purpose: "MARKETING", granted: prefs[channel as "SMS" | "EMAIL"], source: "Account preferences", actor: { type: "CUSTOMER", id: userId } });
    }
  });
}
