import { connection } from "next/server";
import { metaChallenge } from "@/integrations/meta";
import { logger } from "@/lib/logging/logger";
import { getBusinessId } from "@/modules/business/context";
import { handleMetaWebhook, metaVerifyToken, type MetaWebhookResult } from "@/modules/channels/inbox.service";
import { readRawBody } from "@/modules/webhooks/raw-body";

const MAX_BYTES = 1_048_576;
const STATUS: Record<MetaWebhookResult, number> = { not_found: 404, unauthorized: 401, invalid: 400, ok: 200 };
const empty = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

/** Meta's subscription check. 404 while Meta is not configured or the inbox module is off. */
export async function GET(request: Request) {
  await connection();
  try {
    const verifyToken = await metaVerifyToken(await getBusinessId());
    if (!verifyToken) return empty(404);
    const challenge = metaChallenge(new URL(request.url).searchParams, verifyToken);
    return challenge === null ? empty(403) : new Response(challenge, { headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
  } catch (error) {
    logger.error({ err: error }, "meta webhook verification failed");
    return empty(500);
  }
}

/** Inbound messages: the signature over the raw body is verified before anything is parsed. */
export async function POST(request: Request) {
  // Stops reading at the limit, also for a chunked body without a length. UTF-8 JSON round-trips to the same bytes.
  const text = await readRawBody(request, MAX_BYTES);
  if (text === null) return empty(413);
  const rawBody = new TextEncoder().encode(text);
  try {
    return empty(STATUS[await handleMetaWebhook(await getBusinessId(), rawBody, request.headers.get("x-hub-signature-256"))]);
  } catch (error) {
    // A 5xx makes Meta deliver again; stored messages are recognized and skipped.
    logger.error({ err: error instanceof Error ? error.name : "unknown" }, "meta webhook failed");
    return empty(500);
  }
}
