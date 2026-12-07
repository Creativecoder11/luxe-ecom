import "server-only";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { db } from "@/lib/db/client";
import { logger } from "@/lib/logging/logger";
import { summarizeError } from "./backoff";
import { processOutboxBatch, recoverStaleOutboxEvents } from "./outbox";
import { runDueJobs } from "./scheduler";

const POLL_MS = Number(process.env.WORKER_POLL_MS ?? 5_000);
const BATCH = Number(process.env.WORKER_BATCH ?? 20);
const HOUSEKEEPING_MS = 60_000;

/**
 * The worker loop: heartbeat → (every minute) recover stale claims and run due scheduled jobs →
 * process one outbox batch → sleep when idle. SIGINT/SIGTERM/SIGBREAK (Windows) stop it gracefully:
 * the current batch finishes, the heartbeat records stoppedAt, the pool closes.
 */
export async function runWorker() {
  const workerId = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  let stopping = false;
  let wake: (() => void) | null = null;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info({ workerId, signal }, "worker.stopping");
    wake?.();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"] as const) process.on(signal, () => stop(signal));
  const sleep = (ms: number) => new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    wake = () => { clearTimeout(t); resolve(); };
  });

  let processed = 0;
  let failed = 0;
  let lastError: string | null = null;
  const beat = (extra: { stoppedAt?: Date } = {}) =>
    db.workerHeartbeat.upsert({
      where: { id: workerId },
      create: { id: workerId, hostname: hostname(), pid: process.pid, version: process.env.npm_package_version ?? null },
      update: { lastBeatAt: new Date(), processedCount: processed, failedCount: failed, lastError, ...extra },
    });

  await beat();
  logger.info({ workerId, pollMs: POLL_MS, batch: BATCH }, "worker.started");
  let lastHousekeeping = 0;
  try {
    while (!stopping) {
      try {
        if (Date.now() - lastHousekeeping >= HOUSEKEEPING_MS) {
          lastHousekeeping = Date.now();
          const recovered = await recoverStaleOutboxEvents();
          if (recovered) logger.warn({ workerId, recovered }, "worker.recovered_stale");
          await runDueJobs(workerId);
        }
        const r = await processOutboxBatch(workerId, BATCH);
        processed += r.succeeded;
        failed += r.failed + r.dead;
        await beat();
        if (r.claimed === 0 && !stopping) await sleep(POLL_MS);
      } catch (error) {
        // Database outage or similar: log, back off, keep running.
        lastError = summarizeError(error);
        logger.error({ workerId, err: lastError }, "worker.loop_error");
        await beat().catch(() => undefined);
        if (!stopping) await sleep(Math.min(POLL_MS * 6, 30_000));
      }
    }
  } finally {
    await beat({ stoppedAt: new Date() }).catch(() => undefined);
    await db.$disconnect();
    logger.info({ workerId, processed, failed }, "worker.stopped");
  }
}
