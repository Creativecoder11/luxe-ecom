import { logger } from "@/lib/logging/logger";
import { handleInboundSms, type InboundResult } from "@/modules/messaging/receipt.service";
import { readRawBody } from "@/modules/webhooks/raw-body";

const MAX_BYTES = 16_384;

const STATUS: Record<InboundResult, number> = { not_found: 404, unauthorized: 401, invalid: 400, duplicate: 200, ignored: 200, opted_out: 200 };

/** Texts customers send us (STOP). 404 while no gateway is configured; verified before the body is parsed. */
export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const headers = { "Cache-Control": "no-store" };
  try {
    const rawBody = await readRawBody(request, MAX_BYTES);
    if (rawBody === null) return new Response(null, { status: 413, headers });
    const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const token = bearer ?? request.headers.get("x-webhook-token") ?? new URL(request.url).searchParams.get("token");
    const result = await handleInboundSms(provider, rawBody, request.headers.get("content-type"), { signature: request.headers.get("x-webhook-signature"), token });
    return new Response(null, { status: STATUS[result], headers });
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.name : "unknown" }, "inbound sms failed");
    return new Response(null, { status: 500, headers });
  }
}
