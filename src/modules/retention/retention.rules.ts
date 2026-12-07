/**
 * Data retention. Off unless a period is set; pure. Orders, payments, invoices, stock, ledger, consent and
 * audit records are never removed here.
 */
export interface RetentionPolicy {
  /** Text of finished customer messages (the row and its history stay). */
  messageTextDays: number | null;
  /** Processed provider callbacks. Kept at least 90 days: they stop a repeated callback from counting twice. */
  webhookDays: number | null;
  /** Finished background job runs (the latest of each job stays). */
  jobRunDays: number | null;
  /** Guest carts nobody changed. */
  guestCartDays: number | null;
}

export const RETENTION_ENV = {
  messageTextDays: { name: "RETENTION_MESSAGE_TEXT_DAYS", min: 30 },
  webhookDays: { name: "RETENTION_WEBHOOK_DAYS", min: 90 },
  jobRunDays: { name: "RETENTION_JOB_RUN_DAYS", min: 30 },
  guestCartDays: { name: "RETENTION_GUEST_CART_DAYS", min: 30 },
} as const satisfies Record<keyof RetentionPolicy, { name: string; min: number }>;

/** A value that is missing, not a whole number, or below the minimum keeps everything. */
export function readRetention(env: Readonly<Record<string, string | undefined>>): RetentionPolicy {
  const days = (key: keyof RetentionPolicy): number | null => {
    const raw = env[RETENTION_ENV[key].name]?.trim();
    if (!raw || !/^\d{1,5}$/.test(raw)) return null;
    const value = Number(raw);
    return value >= RETENTION_ENV[key].min ? value : null;
  };
  return { messageTextDays: days("messageTextDays"), webhookDays: days("webhookDays"), jobRunDays: days("jobRunDays"), guestCartDays: days("guestCartDays") };
}

export function retentionEnabled(policy: RetentionPolicy): boolean {
  return Object.values(policy).some((v) => v !== null);
}

export function retentionCutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 86_400_000);
}
