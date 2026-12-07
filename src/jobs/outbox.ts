import "server-only";
import { db } from "@/lib/db/client";
import { withCorrelation } from "@/lib/correlation";
import { logger } from "@/lib/logging/logger";
import { runAutomations } from "@/modules/automation/engine";
import { dispatchForOutboxEvent } from "@/modules/messaging/dispatch.service";
import { failureOutcome, retryDelayMs, STALE_LOCK_MS, summarizeError } from "./backoff";

/**
 * Outbox processing (D-049): a custom poller over outbox_events, no pg-boss.
 *
 * Claim: one short statement marks up to `limit` due rows PROCESSING for this worker. The inner
 * SELECT … FOR UPDATE SKIP LOCKED means concurrent workers never claim the same row; rows locked by
 * another worker are skipped, not waited for. Completion and failure are guarded by
 * (status = PROCESSING AND lockedBy = this worker), so a worker that lost its claim (recovered as
 * stale) cannot overwrite the newer outcome. Handlers write results with unique keys, so
 * re-processing after a crash is a no-op (idempotent).
 */

export interface ClaimedEvent {
  id: string;
  businessId: string;
  type: string;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
}

type Handler = (event: ClaimedEvent) => Promise<{ note: string }>;

export const OUTBOX_HANDLERS: Readonly<Record<string, Handler>> = {
  "order.placed": dispatchForOutboxEvent,
  "order.status_changed": dispatchForOutboxEvent,
  "shipment.status_changed": dispatchForOutboxEvent,
  "return.status_changed": dispatchForOutboxEvent,
  "payment.received": dispatchForOutboxEvent,
  "payment.refunded": dispatchForOutboxEvent,
};

const HANDLER_TIMEOUT_MS = 60_000;

export async function claimOutboxBatch(workerId: string, limit: number): Promise<ClaimedEvent[]> {
  return db.$queryRaw<ClaimedEvent[]>`
    UPDATE "outbox_events" SET "status" = 'PROCESSING', "lockedAt" = now(), "lockedBy" = ${workerId}, "attempts" = "attempts" + 1, "updatedAt" = now()
    WHERE "id" IN (
      SELECT "id" FROM "outbox_events"
      WHERE "status" IN ('PENDING', 'FAILED') AND "availableAt" <= now()
      ORDER BY "availableAt", "createdAt"
      FOR UPDATE SKIP LOCKED
      LIMIT ${limit}
    )
    RETURNING "id", "businessId", "type", "payload", "attempts", "maxAttempts"`;
}

export async function completeOutboxEvent(id: string, workerId: string, note: string): Promise<boolean> {
  const n = await db.$executeRaw`
    UPDATE "outbox_events" SET "status" = 'SUCCEEDED', "processedAt" = now(), "lockedAt" = NULL, "lockedBy" = NULL, "note" = ${note.slice(0, 500)}, "lastError" = NULL, "updatedAt" = now()
    WHERE "id" = ${id} AND "status" = 'PROCESSING' AND "lockedBy" = ${workerId}`;
  return n === 1;
}

/** FAILED with exponential backoff, or DEAD once maxAttempts is used up (shown in the admin for a manual retry). */
export async function failOutboxEvent(event: ClaimedEvent, workerId: string, error: unknown): Promise<"FAILED" | "DEAD" | null> {
  const outcome = failureOutcome(event.attempts, event.maxAttempts);
  const availableAt = new Date(Date.now() + retryDelayMs(event.attempts));
  const n = await db.$executeRaw`
    UPDATE "outbox_events" SET "status" = ${outcome}::"OutboxStatus", "lastError" = ${summarizeError(error)}, "availableAt" = ${availableAt}, "lockedAt" = NULL, "lockedBy" = NULL, "updatedAt" = now()
    WHERE "id" = ${event.id} AND "status" = 'PROCESSING' AND "lockedBy" = ${workerId}`;
  return n === 1 ? outcome : null;
}

/** Rows stuck in PROCESSING (their worker died) go back to FAILED, or DEAD if out of attempts. */
export async function recoverStaleOutboxEvents(staleMs = STALE_LOCK_MS): Promise<number> {
  const cutoff = new Date(Date.now() - staleMs);
  return db.$executeRaw`
    UPDATE "outbox_events"
    SET "status" = (CASE WHEN "attempts" >= "maxAttempts" THEN 'DEAD' ELSE 'FAILED' END)::"OutboxStatus",
        "lastError" = 'Recovered: the worker stopped while processing this event', "lockedAt" = NULL, "lockedBy" = NULL, "availableAt" = now(), "updatedAt" = now()
    WHERE "status" = 'PROCESSING' AND "lockedAt" < ${cutoff}`;
}

async function runHandler(event: ClaimedEvent): Promise<{ note: string }> {
  const handler = OUTBOX_HANDLERS[event.type];
  if (!handler) return { note: "No handler for this event type; nothing to do." };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Handler timed out after ${HANDLER_TIMEOUT_MS / 1000} s`)), HANDLER_TIMEOUT_MS);
  });
  try {
    return await Promise.race([withCorrelation(() => handler(event)), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export interface BatchResult {
  claimed: number;
  succeeded: number;
  failed: number;
  dead: number;
}

/** Claims one batch and processes it, one event at a time (the pool stays small). */
export async function processOutboxBatch(workerId: string, limit = 20): Promise<BatchResult> {
  const events = await claimOutboxBatch(workerId, limit);
  const result: BatchResult = { claimed: events.length, succeeded: 0, failed: 0, dead: 0 };
  for (const event of events) {
    const started = Date.now();
    try {
      let note: string;
      try {
        ({ note } = await runHandler(event));
      } finally {
        // After the messages, also when they failed: rules run once per event and never throw.
        await runAutomations(event);
      }
      if (await completeOutboxEvent(event.id, workerId, note)) result.succeeded++;
      logger.info({ workerId, eventId: event.id, type: event.type, attempt: event.attempts, ms: Date.now() - started, result: "succeeded" }, "outbox.event");
    } catch (error) {
      const outcome = await failOutboxEvent(event, workerId, error);
      if (outcome === "DEAD") result.dead++;
      else if (outcome === "FAILED") result.failed++;
      logger.warn({ workerId, eventId: event.id, type: event.type, attempt: event.attempts, ms: Date.now() - started, result: outcome ?? "lost-claim", err: summarizeError(error) }, "outbox.event");
    }
  }
  return result;
}
