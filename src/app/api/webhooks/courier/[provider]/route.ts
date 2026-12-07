import { after } from "next/server";
import { logger } from "@/lib/logging/logger";
import { getBusinessId } from "@/modules/business/context";
import { readRawBody } from "@/modules/webhooks/raw-body";
import { processWebhookEvent, receiveCourierWebhook } from "@/modules/webhooks/webhook.service";

const MAX_BYTES = 32_768;
const STATUS = { not_found: 404, unauthorized: 401, invalid: 400 } as const;

/** Courier status webhooks. 404 while the courier is unknown or not connected; verified before parsing. */
export async function POST(request: Request, { params }: RouteContext<"/api/webhooks/courier/[provider]">) {
  const { provider } = await params;
  const headers = new Headers({ "Cache-Control": "no-store" });
  try {
    const rawBody = await readRawBody(request, MAX_BYTES);
    if (rawBody === null) return new Response(null, { status: 413, headers });
    const received = await receiveCourierWebhook(await getBusinessId(), provider, { headers: request.headers, url: new URL(request.url), rawBody });
    if (received.result !== "accepted") return new Response(null, { status: STATUS[received.result], headers });
    const { eventId } = received;
    if (eventId) after(() => processWebhookEvent(eventId));
    // Pathao confirms a webhook by this header; only sent after the signature was verified.
    const pathaoSecret = provider === "pathao" ? process.env.PATHAO_WEBHOOK_INTEGRATION_SECRET : undefined;
    if (pathaoSecret) headers.set("X-Pathao-Merchant-Webhook-Integration-Secret", pathaoSecret);
    return new Response(null, { status: 202, headers });
  } catch (error) {
    logger.error({ provider: provider.slice(0, 40), err: error instanceof Error ? error.name : "unknown" }, "courier webhook failed");
    return new Response(null, { status: 500, headers });
  }
}
