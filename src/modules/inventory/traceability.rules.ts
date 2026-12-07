/** Batch, expiry and serial records (SRS §3). Records only: they never change stock balances. Pure. */

export type TrackedMode = "BATCH_EXPIRY" | "SERIAL";

export const EXPIRING_SOON_DAYS = 60;
export const MAX_SERIALS_PER_ENTRY = 200;

export type ExpiryState = "none" | "ok" | "soon" | "expired";

export function parseDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : d;
}

/** Today's business date (Asia/Dhaka, UTC+6, no daylight saving) as a UTC-midnight date, like @db.Date values. */
export function businessToday(now: Date): Date {
  return new Date(`${new Date(now.getTime() + 6 * 3_600_000).toISOString().slice(0, 10)}T00:00:00Z`);
}

export function addDays(day: Date, days: number): Date {
  return new Date(day.getTime() + days * 86_400_000);
}

/** The expiry day itself is still good; the day after is expired. */
export function expiryState(expiry: Date | null, today: Date): ExpiryState {
  if (!expiry) return "none";
  if (expiry.getTime() < today.getTime()) return "expired";
  return expiry.getTime() <= addDays(today, EXPIRING_SOON_DAYS).getTime() ? "soon" : "ok";
}

/** One serial per line (or separated by commas), trimmed and upper-cased; duplicates are reported. */
export function parseSerials(input: string): { serials: string[]; duplicates: string[] } {
  const serials: string[] = [];
  const duplicates: string[] = [];
  const seen = new Set<string>();
  for (const part of input.split(/[\n,]+/)) {
    const serial = part.trim().toUpperCase();
    if (!serial) continue;
    if (seen.has(serial)) duplicates.push(serial);
    else serials.push(serial);
    seen.add(serial);
  }
  return { serials, duplicates };
}

/** Last day of warranty: same day `months` later, clamped to the end of a shorter month. */
export function warrantyEnds(start: Date, months: number): Date {
  const y = start.getUTCFullYear();
  const m = start.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(start.getUTCDate(), lastDay)));
}

/** Error text when recording `adding` more units would exceed what is on hand; null when it fits. */
export function onHandError(onHand: number, recorded: number, adding: number): string | null {
  const left = Math.max(0, onHand - recorded);
  if (adding <= left) return null;
  return left === 0 ? `All ${onHand} units on hand are already recorded` : `Only ${left} of ${onHand} units on hand are not recorded yet`;
}
