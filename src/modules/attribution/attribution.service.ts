import "server-only";
import { db } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { logger } from "@/lib/logging/logger";
import type { Attribution } from "./rules";

/**
 * Stores where a website order came from. Called after the order is committed and outside any
 * transaction: every failure (including a table that does not exist yet) is logged and ignored.
 */
export async function recordOrderAttribution(orderId: string, attribution: Attribution): Promise<void> {
  try {
    await db.orderAttribution.createMany({ data: [{ orderId, ...attribution }], skipDuplicates: true });
  } catch (error) {
    logger.warn({ err: error, orderId }, "attribution.not_recorded");
  }
}

/** Where an order came from, or null when nothing was recorded. The caller has already checked access to the order. */
export async function getOrderAttribution(orderId: string) {
  return orIfTableMissing((client) => client.orderAttribution.findUnique({ where: { orderId }, select: { utmSource: true, utmMedium: true, utmCampaign: true, referrer: true } }), null);
}
