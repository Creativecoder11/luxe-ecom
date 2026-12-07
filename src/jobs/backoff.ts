/**
 * Retry policy for outbox events (D-049). Pure, so it is unit-tested without a database.
 * Delay after the n-th failed attempt: min(base × 2^(n−1), max), then ±20 % jitter so failed events
 * from one incident do not all retry at the same moment.
 */
export const RETRY_BASE_MS = 30_000;
export const RETRY_MAX_MS = 6 * 60 * 60 * 1000;
export const RETRY_JITTER = 0.2;

export function retryDelayMs(attempts: number, random: () => number = Math.random): number {
  const n = Math.max(1, Math.floor(attempts));
  const exponential = Math.min(RETRY_BASE_MS * 2 ** Math.min(n - 1, 30), RETRY_MAX_MS);
  const jitter = 1 + (random() * 2 - 1) * RETRY_JITTER;
  return Math.round(Math.min(exponential * jitter, RETRY_MAX_MS));
}

/** After a failure: retry later, or dead-letter once the attempts are used up. */
export function failureOutcome(attempts: number, maxAttempts: number): "FAILED" | "DEAD" {
  return attempts >= maxAttempts ? "DEAD" : "FAILED";
}

/** A PROCESSING row older than this belongs to a worker that died mid-job. */
export const STALE_LOCK_MS = 10 * 60 * 1000;

/** A worker whose heartbeat is older than this is shown as offline. */
export const HEARTBEAT_STALE_MS = 2 * 60 * 1000;

/** Error text kept on the row: short and without line breaks (no stack traces, no payloads). */
export function summarizeError(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.replace(/\s+/g, " ").slice(0, 500);
}
