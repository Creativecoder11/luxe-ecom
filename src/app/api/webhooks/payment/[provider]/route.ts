import { after } from "next/server";
import { logger } from "@/lib/logging/logger";
import { getBusinessId } from "@/modules/business/context";
import { readRawBody } from "@/modules/webhooks/raw-body";
import { processWebhookEvent, receivePaymentWebhook } from "@/modules/webhooks/webhook.service";

const MAX_BYTES = 32_768;
const STATUS = { not_found: 404, unauthorized: 401, invalid: 400 } as const;

/**
 * Payment gateway notifications. 404 while the gateway is unknown, not connected or has no webhook.
 * The notification only starts a verification with the gateway; its amounts are never read.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/webhooks/payment/[provider]">) {
  const { provider } = await params;
  const headers = new Headers({ "Cache-Control": "no-store" });
  try {
    const rawBody = await readRawBody(request, MAX_BYTES);
    if (rawBody === null) return new Response(null, { status: 413, headers });
    const received = await receivePaymentWebhook(await getBusinessId(), provider, { headers: request.headers, rawBody });
    if (received.result !== "accepted") return new Response(null, { status: STATUS[received.result], headers });
    const { eventId } = received;
    if (eventId) after(() => processWebhookEvent(eventId));
    return new Response(null, { status: 200, headers });
  } catch (error) {
    logger.error({ provider: provider.slice(0, 40), err: error instanceof Error ? error.name : "unknown" }, "payment webhook failed");
    return new Response(null, { status: 500, headers });
  }
}
