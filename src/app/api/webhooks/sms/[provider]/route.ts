import { logger } from "@/lib/logging/logger";
import { handleSmsReceipt, type ReceiptResult } from "@/modules/messaging/receipt.service";
import { readRawBody } from "@/modules/webhooks/raw-body";

const MAX_BYTES = 16_384;

const STATUS: Record<ReceiptResult, number> = { not_found: 404, unauthorized: 401, invalid: 400, unknown_message: 404, duplicate: 200, ignored: 200, updated: 200 };

/** SMS delivery receipts. 404 while no gateway is configured; verified before the body is parsed. */
export async function POST(request: Request, { params }: RouteContext<"/api/webhooks/sms/[provider]">) {
  const { provider } = await params;
  const rawBody = await readRawBody(request, MAX_BYTES);
  if (rawBody === null) return new Response(null, { status: 413 });
  const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  const token = bearer ?? request.headers.get("x-webhook-token") ?? new URL(request.url).searchParams.get("token");
  try {
    const result = await handleSmsReceipt(provider, rawBody, request.headers.get("content-type"), { signature: request.headers.get("x-webhook-signature"), token });
    return new Response(null, { status: STATUS[result], headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logger.error({ err: error }, "sms receipt failed");
    return new Response(null, { status: 500 });
  }
}
