/**
 * HTTP for courier and payment adapters: timeout, bounded retries for calls that are safe to repeat,
 * injectable fetch, and errors that never contain URLs with query strings, request bodies, credentials
 * or customer details. Nothing here makes a call by itself.
 */
import { logger } from "@/lib/logging/logger";
import { redactProviderText, type FetchLike } from "./messaging-http";
import { acquireSlot, MAX_RETRY_AFTER_MS, retryAfterMs } from "./rate-limit";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_CHARS = 200_000;
const SAFE_ATTEMPTS = 3;
const BACKOFF_MS = [300, 900] as const;

export interface ProviderRequest {
  provider: string;
  /** Short name for logs, e.g. "create order". */
  operation: string;
  url: string;
  method?: "GET" | "POST" | "PATCH";
  headers?: Record<string, string>;
  json?: unknown;
  form?: Record<string, string>;
  /** True only when repeating the call cannot create a second booking, payment or refund. */
  safeToRetry: boolean;
  timeoutMs?: number;
  /** Values removed from any provider message that is kept. */
  secrets?: readonly (string | undefined)[];
}

export type ProviderResponse =
  | { ok: true; status: number; body: unknown }
  | {
      ok: false;
      /** RATE_LIMITED: our own ceiling for this provider was reached; nothing was sent. */
      kind: "TIMEOUT" | "NETWORK" | "HTTP" | "PARSE" | "RATE_LIMITED";
      status: number | null;
      detail: string;
      /** The provider may have acted on the request although we did not get a usable answer. */
      ambiguous: boolean;
      body: unknown;
      /** The provider's `Retry-After` on a 429 or 503, in milliseconds; null when absent or unreadable. */
      retryAfterMs?: number | null;
    };

/** Text the provider returned (error messages only), without secrets, contact details or long numbers. */
export function safeProviderMessage(value: unknown, secrets: readonly (string | undefined)[] = []): string | null {
  if (typeof value === "string" && value.trim()) return redactProviderText(value, secrets).replace(/\d{7,}/g, "[number]");
  if (value !== null && typeof value === "object") {
    const parts = Object.values(value as Record<string, unknown>).flat().filter((v): v is string => typeof v === "string");
    return parts.length ? safeProviderMessage(parts.slice(0, 3).join("; "), secrets) : null;
  }
  return null;
}

/** Failures before anything reached the provider: the request was certainly not processed. */
function neverSent(error: unknown): boolean {
  const cause = error instanceof Error ? (error.cause as { code?: string } | undefined) : undefined;
  return ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].includes(cause?.code ?? "");
}

async function once(req: ProviderRequest, fetchImpl: FetchLike): Promise<ProviderResponse> {
  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let response: Response;
  let text: string;
  if (!req.url.startsWith("https://")) return { ok: false, kind: "NETWORK", status: null, detail: "The provider address is not https.", ambiguous: false, body: null };
  try {
    response = await fetchImpl(req.url, {
      method: req.method ?? "GET",
      headers: {
        Accept: "application/json",
        ...(req.json !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(req.form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        ...req.headers,
      },
      body: req.json !== undefined ? JSON.stringify(req.json) : req.form ? new URLSearchParams(req.form).toString() : undefined,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
      cache: "no-store",
    });
    text = await response.text();
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    return {
      ok: false,
      kind: timedOut ? "TIMEOUT" : "NETWORK",
      status: null,
      detail: timedOut ? `No answer within ${Math.round(timeoutMs / 1000)} s.` : "Network error.",
      ambiguous: !neverSent(error),
      body: null,
    };
  }
  let body: unknown = null;
  let parsed = text.length <= MAX_RESPONSE_CHARS;
  if (parsed && text) {
    try {
      body = JSON.parse(text);
    } catch {
      parsed = false;
    }
  }
  if (!response.ok) {
    const b = body as { message?: unknown; errors?: unknown; statusMessage?: unknown } | null;
    const message = [b?.message, b?.errors, b?.statusMessage].map((v) => safeProviderMessage(v, req.secrets)).find(Boolean);
    // 4xx means rejected; 408, 409 and 5xx may have been processed.
    const ambiguous = response.status >= 500 || response.status === 408 || response.status === 409;
    const retryAfter = response.status === 429 || response.status === 503 ? retryAfterMs(response.headers.get("retry-after")) : null;
    return { ok: false, kind: "HTTP", status: response.status, detail: `HTTP ${response.status}${message ? `: ${message}` : ""}`, ambiguous, body, retryAfterMs: retryAfter };
  }
  if (!parsed) return { ok: false, kind: "PARSE", status: response.status, detail: "The provider's answer could not be read.", ambiguous: true, body: null };
  return { ok: true, status: response.status, body };
}

function retryable(result: ProviderResponse): boolean {
  return !result.ok && (result.kind === "TIMEOUT" || result.kind === "NETWORK" || result.status === 429 || (result.status ?? 0) >= 500);
}

/**
 * Pause before repeat `attempt` (1-based): the provider's `Retry-After` when it sent one, otherwise the
 * backoff. Null means the provider asked for longer than MAX_RETRY_AFTER_MS, so no more attempts.
 */
function delayBefore(attempt: number, result: ProviderResponse): number | null {
  const asked = result.ok ? null : (result.retryAfterMs ?? null);
  if (asked !== null) return asked <= MAX_RETRY_AFTER_MS ? asked : null;
  return BACKOFF_MS[attempt - 1] ?? 900;
}

/** One attempt within this provider's request ceiling; each real request takes exactly one slot. */
async function sendWithinLimit(req: ProviderRequest, fetchImpl: FetchLike): Promise<ProviderResponse> {
  if (!(await acquireSlot(req.provider))) {
    return { ok: false, kind: "RATE_LIMITED", status: null, detail: "Too many requests to this provider just now. Nothing was sent; try again in a minute.", ambiguous: false, body: null };
  }
  return once(req, fetchImpl);
}

export async function providerRequest(req: ProviderRequest, fetchImpl: FetchLike = fetch): Promise<ProviderResponse> {
  // Calls that could book, pay or refund twice get one attempt only (retryable() never sees RATE_LIMITED as retryable).
  const attempts = req.safeToRetry ? SAFE_ATTEMPTS : 1;
  let result = await sendWithinLimit(req, fetchImpl);
  for (let i = 1; i < attempts && retryable(result); i++) {
    const delay = delayBefore(i, result);
    if (delay === null) break;
    await new Promise((resolve) => setTimeout(resolve, delay));
    result = await sendWithinLimit(req, fetchImpl);
  }
  if (!result.ok) logger.warn({ provider: req.provider, operation: req.operation, kind: result.kind, status: result.status }, "integration.request_failed");
  return result;
}
