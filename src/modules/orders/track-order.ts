import "server-only";
import { z } from "zod";
import { db } from "@/lib/db/client";
import { DomainError } from "@/lib/errors";
import { normalizeBdMobile, toLatinDigits } from "@/lib/phone";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/security/rate-limit";

export const trackOrderSchema = z.object({
  orderNumber: z.string().trim().min(1, "Enter the order number").max(40),
  phone: z.string().trim().min(1, "Enter the phone number used for the order").max(30),
});

/** One message for every failure, so the form never reveals whether an order number or a phone exists. */
const notMatched = () => new DomainError("We could not find an order with that number and phone. Check both and try again.", "ORDER_NOT_MATCHED");

export interface TrackedOrder {
  number: string;
  status: string;
  timeline: { status: string; at: Date }[];
}

/**
 * Public lookup: the order number and the order's phone must both match. Returns the status timeline only;
 * no name, address, item, amount, note or courier detail ever leaves this function.
 */
export async function trackOrder(businessId: string, raw: unknown, ip: string): Promise<TrackedOrder> {
  const input = trackOrderSchema.parse(raw);
  await consumeRateLimit(db, RATE_LIMITS.trackOrderByIp, ip);
  const phone = normalizeBdMobile(input.phone);
  if (!phone.ok) throw notMatched();
  const order = await db.order.findFirst({
    where: {
      businessId,
      number: toLatinDigits(input.orderNumber).replace(/\s+/g, "").toUpperCase(),
      contactPhoneE164: phone.e164,
      status: { not: "DRAFT" },
    },
    select: { number: true, status: true, history: { orderBy: { createdAt: "asc" }, select: { toStatus: true, createdAt: true } } },
  });
  if (!order) throw notMatched();
  return { number: order.number, status: order.status, timeline: order.history.map((h) => ({ status: h.toStatus, at: h.createdAt })) };
}
