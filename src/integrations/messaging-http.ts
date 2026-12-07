/**
 * Shared HTTP helpers for the messaging adapters (email, SMS, Meta): timeout, injectable fetch and
 * error text without secrets or customer contact details. Nothing here makes a call by itself.
 */
import { acquireSlot } from "./rate-limit";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export const MESSAGING_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_CHARS = 64_000;

/** D-057: no integration makes a network call until the owner sets INTEGRATIONS_ENABLED=true. */
export function integrationsEnabled(): boolean {
  return process.env.INTEGRATIONS_ENABLED === "true";
}

/** Only https endpoints: credentials and customer data never travel in clear text. */
export function isHttpsUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** Removes known secrets, long tokens, emails and phone numbers from text that is stored or shown. */
export function redactProviderText(text: string, secrets: readonly (string | undefined)[] = []): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("[redacted]");
  return out
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+\.[^\s@"'<>]+/g, "[email]")
    .replace(/\+?\d[\d\s-]{7,}\d/g, "[number]")
    .replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export type HttpJsonResult = { ok: true; status: number; body: unknown } | { ok: false; status: number | null; error: string; body: unknown };

/**
 * One request with a timeout, never repeated. Never throws; a non-2xx answer or a network error is
 * `ok: false`. `provider` is the adapter code whose request ceiling applies (rate-limit.ts).
 */
export async function requestJson(
  url: string,
  init: RequestInit,
  options: { provider: string; fetchImpl?: FetchLike; timeoutMs?: number; secrets?: readonly (string | undefined)[] },
): Promise<HttpJsonResult> {
  const { provider, fetchImpl = fetch, timeoutMs = MESSAGING_TIMEOUT_MS, secrets = [] } = options;
  if (!(await acquireSlot(provider))) return { ok: false, status: null, error: "Too many requests to this provider just now. Nothing was sent.", body: null };
  try {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs), redirect: "error", cache: "no-store" });
    const text = (await response.text()).slice(0, MAX_RESPONSE_CHARS);
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON: kept as text for the error message only.
    }
    if (response.ok) return { ok: true, status: response.status, body };
    return { ok: false, status: response.status, error: `HTTP ${response.status}${text ? `: ${redactProviderText(text, secrets)}` : ""}`, body };
  } catch (error) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    const detail = timedOut ? `No answer within ${timeoutMs / 1000} s` : `Network error: ${redactProviderText(error instanceof Error ? error.message : String(error), secrets)}`;
    return { ok: false, status: null, error: detail, body: null };
  }
}

/** Reads "a.b.0.c" from a parsed JSON value; a string or number is returned as text, anything else as null. */
export function readPath(value: unknown, path: string): string | null {
  let current: unknown = value;
  for (const key of path.split(".")) {
    if (current === null || typeof current !== "object") return null;
    current = (current as Record<string, unknown>)[key];
  }
  if (typeof current === "string" && current.trim()) return current.trim();
  return typeof current === "number" ? String(current) : null;
}

export type ConnectionCheck = { ok: true } | { ok: false; reason: "UNCONFIGURED" | "FAILED"; detail: string };
