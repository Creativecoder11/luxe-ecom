/**
 * Outgoing request ceiling per provider (SRS §10: every adapter states its rate limit).
 *
 * The courier, payment, SMS and email providers in use publish no request limits, so these numbers
 * are our own conservative ceilings, not provider figures: they keep a bulk job (a remittance sync, a
 * campaign batch) from flooding one provider. A provider's own 429 is still handled by the caller
 * (backoff for safe reads, `Retry-After` honoured up to a cap).
 *
 * The window is per process: the web server and the worker keep separate counts. When a provider
 * documents a limit, set it in PROVIDER_LIMITS and note the source next to it.
 */

export interface RateLimit {
  /** Requests allowed in one window. */
  requests: number;
  windowMs: number;
}

/** Used for any provider without its own entry. */
export const DEFAULT_PROVIDER_LIMIT: RateLimit = { requests: 60, windowMs: 60_000 };

/** Provider code → ceiling. Empty until a provider documents a limit (none has, 2026-12-02). */
export const PROVIDER_LIMITS: Readonly<Record<string, RateLimit>> = {};

/** The longest a request waits for a free slot before it is refused without being sent. */
export const MAX_QUEUE_WAIT_MS = 5_000;

/** The longest a provider's `Retry-After` is honoured before a safe retry; longer answers end the attempts. */
export const MAX_RETRY_AFTER_MS = 10_000;

const sent = new Map<string, number[]>();

export function limitFor(provider: string): RateLimit {
  return PROVIDER_LIMITS[provider] ?? DEFAULT_PROVIDER_LIMIT;
}

/**
 * Milliseconds until `provider` may send again (0 = now). Taking a slot records the request, so call
 * it only right before sending.
 */
export function takeSlot(provider: string, now: number = Date.now()): number {
  const { requests, windowMs } = limitFor(provider);
  const recent = (sent.get(provider) ?? []).filter((t) => t > now - windowMs);
  if (recent.length >= requests) {
    sent.set(provider, recent);
    return recent[0]! + windowMs - now;
  }
  recent.push(now);
  sent.set(provider, recent);
  return 0;
}

/**
 * Waits for a slot. Returns false, without taking one, when the wait would exceed MAX_QUEUE_WAIT_MS:
 * the caller then reports the request as not sent.
 */
export async function acquireSlot(provider: string, sleep: (ms: number) => Promise<void> = defaultSleep): Promise<boolean> {
  let waited = 0;
  for (;;) {
    const wait = takeSlot(provider);
    if (wait === 0) return true;
    if (waited + wait > MAX_QUEUE_WAIT_MS) return false;
    await sleep(wait);
    waited += wait;
  }
}

/**
 * `Retry-After` in milliseconds: whole seconds, or an HTTP date (which always names a weekday and
 * month). Null when absent or unreadable, so "no header" is never confused with "wait too long":
 * callers compare a number with MAX_RETRY_AFTER_MS themselves.
 */
export function retryAfterMs(header: string | null, now: number = Date.now()): number | null {
  if (!header) return null;
  const value = header.trim();
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  if (!/[A-Za-z]/.test(value)) return null;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/** Test helper: forgets every recorded request. */
export function resetRateLimits(): void {
  sent.clear();
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
