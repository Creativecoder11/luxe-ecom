import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { integrationsEnabled } from "@/integrations/messaging-http";
import { withCorrelation } from "@/lib/correlation";
import { logger } from "@/lib/logging/logger";
import { hasCampaignWork, runCampaigns } from "@/modules/campaigns/run.job";
import { isModuleEnabled } from "@/modules/features/flags";
import { expireReservations } from "@/modules/orders/reservation-expiry";
import { runRetention } from "@/modules/retention/retention.job";
import { readRetention, retentionEnabled } from "@/modules/retention/retention.rules";
import { pollShipments } from "@/modules/shipments/api-booking.service";
import { detectStuckShipments } from "@/modules/shipments/shipment.service";
import { processPendingWebhooks } from "@/modules/webhooks/webhook.service";
import { expireQuotes } from "@/modules/wholesale/quote.service";
import { summarizeError } from "./backoff";

/**
 * Scheduled jobs run inside the worker loop. Only one worker runs a job per interval: the claim is a
 * short transaction holding a transaction-scoped advisory lock (pg_try_advisory_xact_lock, safe
 * behind the Supabase pooler) while it checks the last run and records a RUNNING row. Each run is
 * kept in job_runs for the admin's health view.
 */
export interface ScheduledJob {
  name: string;
  everyMs: number;
  /** Asked before the run is claimed: a job whose module is off leaves no job_runs rows. */
  enabled?: (businessId: string) => Promise<boolean>;
  run: (businessId: string) => Promise<Prisma.InputJsonValue>;
}

export const SCHEDULED_JOBS: readonly ScheduledJob[] = [
  { name: "shipments.detectStuck", everyMs: 30 * 60_000, run: async (businessId) => ({ ...(await detectStuckShipments({ kind: "system", businessId, label: "worker: stuck shipment check" })) }) },
  { name: "reservations.expire", everyMs: 15 * 60_000, run: async (businessId) => ({ ...(await expireReservations(businessId)) }) },
  { name: "shipments.poll", everyMs: 15 * 60_000, enabled: async () => integrationsEnabled(), run: async (businessId) => ({ ...(await pollShipments(businessId)) }) },
  { name: "webhooks.retry", everyMs: 5 * 60_000, enabled: async () => integrationsEnabled(), run: async (businessId) => ({ ...(await processPendingWebhooks(businessId)) }) },
  { name: "quotes.expire", everyMs: 60 * 60_000, enabled: (businessId) => isModuleEnabled(businessId, "wholesale"), run: async (businessId) => ({ ...(await expireQuotes(businessId)) }) },
  { name: "retention.run", everyMs: 24 * 60 * 60_000, enabled: async () => retentionEnabled(readRetention(process.env)), run: async (businessId) => ({ ...(await runRetention(businessId)) }) },
  // Shorter than the worker's one-minute check, so a due campaign continues on every check.
  { name: "campaigns.run", everyMs: 45_000, enabled: hasCampaignWork, run: async (businessId) => ({ ...(await runCampaigns(businessId)) }) },
];

/** A RUNNING row older than this belongs to a worker that died; the job may run again. */
const RUNNING_TIMEOUT_MS = 30 * 60_000;

async function claimRun(job: ScheduledJob, businessId: string, workerId: string, now: Date) {
  return db.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext(${`job:${job.name}:${businessId}`})) AS "locked"`;
    if (!lock?.locked) return null;
    const last = await tx.jobRun.findFirst({ where: { job: job.name, businessId }, orderBy: { startedAt: "desc" } });
    if (last) {
      const age = now.getTime() - last.startedAt.getTime();
      if (last.status === "RUNNING" && age < RUNNING_TIMEOUT_MS) return null;
      if (last.status !== "RUNNING" && age < job.everyMs) return null;
    }
    return tx.jobRun.create({ data: { job: job.name, businessId, workerId, status: "RUNNING", startedAt: now } });
  });
}

export async function runDueJobs(workerId: string, jobs: readonly ScheduledJob[] = SCHEDULED_JOBS): Promise<number> {
  const businesses = await db.business.findMany({ select: { id: true } });
  let ran = 0;
  for (const job of jobs) {
    for (const { id: businessId } of businesses) {
      try {
        if (job.enabled && !(await job.enabled(businessId))) continue;
      } catch (error) {
        // One job's check must not stop the others.
        logger.error({ workerId, job: job.name, businessId, err: summarizeError(error) }, "worker.job_check_failed");
        continue;
      }
      const run = await claimRun(job, businessId, workerId, new Date());
      if (!run) continue;
      ran++;
      try {
        const result = await withCorrelation(() => job.run(businessId));
        const skipped = typeof result === "object" && result !== null && "skipped" in result && (result as { skipped: unknown }).skipped;
        await db.jobRun.update({ where: { id: run.id }, data: { status: skipped ? "SKIPPED" : "SUCCEEDED", finishedAt: new Date(), result } });
        logger.info({ workerId, job: job.name, businessId, result }, "worker.job");
      } catch (error) {
        await db.jobRun.update({ where: { id: run.id }, data: { status: "FAILED", finishedAt: new Date(), error: summarizeError(error) } });
        logger.error({ workerId, job: job.name, businessId, err: summarizeError(error) }, "worker.job_failed");
      }
    }
  }
  return ran;
}
