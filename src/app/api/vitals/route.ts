import { env } from "@/lib/env";
import { logger } from "@/lib/logging/logger";
import { isSameOrigin } from "@/lib/security/same-origin";
import { minuteLimiter, VITALS_MAX_BYTES, vitalRoute, vitalSchema } from "@/modules/vitals/rules";
import { readRawBody } from "@/modules/webhooks/raw-body";

const allow = minuteLimiter(300);

/** Core Web Vitals of our own pages, written to the log only (no database, no visitor data). */
export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!isSameOrigin(request, env().APP_URL)) return new Response(null, { status: 403, headers });
  if (!allow(Date.now())) return new Response(null, { status: 204, headers });
  const raw = await readRawBody(request, VITALS_MAX_BYTES);
  if (raw === null) return new Response(null, { status: 413, headers });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 400, headers });
  }
  const vital = vitalSchema.safeParse(body);
  if (!vital.success) return new Response(null, { status: 400, headers });
  const { name, value, rating, path } = vital.data;
  logger.info({ vital: name, value: Math.round(value * 1000) / 1000, rating, route: vitalRoute(path) }, "web.vital");
  return new Response(null, { status: 204, headers });
}
