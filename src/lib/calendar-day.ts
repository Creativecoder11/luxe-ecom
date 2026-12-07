/**
 * Calendar days ("YYYY-MM-DD") for @db.Date columns, which hold midnight UTC. "Today" is the
 * business day in Asia/Dhaka (UTC+6 all year, no daylight saving).
 */
const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function businessToday(now: Date = new Date()): string {
  return new Date(now.getTime() + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}

/** A real calendar day: "2026-02-30" is refused. */
export function isCalendarDay(value: string): boolean {
  if (!DAY_PATTERN.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function dayToDate(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

export function dateToDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(day: string, count: number): string {
  return dateToDay(new Date(dayToDate(day).getTime() + count * DAY_MS));
}

/** Days from `from` to `to`, both included; 0 when `to` is earlier. */
export function dayCount(from: string, to: string): number {
  return Math.max(0, Math.round((dayToDate(to).getTime() - dayToDate(from).getTime()) / DAY_MS) + 1);
}

export function eachDay(from: string, to: string): string[] {
  return Array.from({ length: dayCount(from, to) }, (_, i) => addDays(from, i));
}

/** "HH:mm" Dhaka time on a calendar day, as an instant. */
export function dhakaInstant(day: string, time: string): Date {
  return new Date(dayToDate(day).getTime() + Number(time.slice(0, 2)) * 3_600_000 + Number(time.slice(3, 5)) * 60_000 - DHAKA_OFFSET_MS);
}

/** An instant as "HH:mm" Dhaka time. */
export function dhakaTime(instant: Date): string {
  return new Date(instant.getTime() + DHAKA_OFFSET_MS).toISOString().slice(11, 16);
}
