import { connection } from "next/server";
import { env } from "@/lib/env";
import { DomainError } from "@/lib/errors";
import { logger } from "@/lib/logging/logger";
import { getRequestMeta } from "@/lib/request";
import { getBusinessId } from "@/modules/business/context";
import { handlePaymentReturn, type VerifyOutcome } from "@/modules/payments/gateway.service";
import { readRawBody } from "@/modules/webhooks/raw-body";

const MAX_BYTES = 32_768;

/** What the order page says. It shows "paid" from the order itself, never from this parameter. */
const NOTICE: Record<VerifyOutcome, string> = {
  paid: "done",
  already_paid: "done",
  refund_needed: "review",
  mismatch: "review",
  failed: "failed",
  pending: "pending",
  unreachable: "pending",
  not_found: "",
};

function seeOther(path: string) {
  return new Response(null, { status: 303, headers: { Location: new URL(path, env().APP_URL).toString(), "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}

/**
 * Where the gateway sends the customer's browser back (GET or a cross-site form POST, so no cookies are
 * used). The parameters are only a hint: the gateway is asked before anything changes.
 */
async function handle(request: Request, params: Promise<{ provider: string; ref: string }>) {
  await connection();
  const { provider, ref } = await params;
  try {
    const url = new URL(request.url);
    const query = new URLSearchParams(url.search);
    if (request.method === "POST") {
      // Read and dropped: nothing in a browser-delivered body is used.
      if ((await readRawBody(request, MAX_BYTES)) === null) return new Response(null, { status: 413 });
    }
    const { ip } = await getRequestMeta();
    const result = await handlePaymentReturn(await getBusinessId(), provider, ref, query, ip);
    if (result.outcome === "not_found" || !result.publicToken) return new Response("Not found", { status: 404 });
    return seeOther(`/checkout/success/${result.publicToken}?payment=${NOTICE[result.outcome]}`);
  } catch (error) {
    if (error instanceof DomainError && error.code === "RATE_LIMITED") return new Response("Too many requests. Please wait a moment and reload.", { status: 429 });
    logger.error({ provider: provider.slice(0, 40), err: error instanceof Error ? error.name : "unknown" }, "payment return failed");
    return new Response("We could not check the payment yet. Please reload this page in a minute.", { status: 503 });
  }
}

export async function GET(request: Request, { params }: RouteContext<"/payment/[provider]/return/[ref]">) {
  return handle(request, params);
}

export async function POST(request: Request, { params }: RouteContext<"/payment/[provider]/return/[ref]">) {
  return handle(request, params);
}
