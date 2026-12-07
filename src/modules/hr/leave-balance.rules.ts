/**
 * Leave balances (P14.2, D-075). Pure: every figure comes from the owner's leave policy, the employee's dates,
 * approved and pending requests and HR corrections. Amounts are hundredths of a day (integers, no rounding drift).
 *
 * Approved rules (owner, 2026-12-02):
 * - Monthly accrual: annual days ÷ 12 is earned at the end of each month of the leave year.
 * - Yearly accrual: the whole year is available on the first day of the leave year.
 * - New joiners are prorated by full months: a month counts only when employed from its first day.
 *   (With yearly accrual the owner may give joiners the full year instead.)
 * - No negative balance unless the policy allows it.
 * Days are calendar days, the only counting the policy offers. Only the two kinds the policy defines, annual and
 * sick leave, draw on a balance; other kinds (for example unpaid leave) are recorded without one.
 */
import { addDays, dayCount } from "@/lib/calendar-day";

export type BalanceKind = "ANNUAL" | "SICK";
export const BALANCE_KINDS: readonly BalanceKind[] = ["ANNUAL", "SICK"];
export const BALANCE_KIND_LABEL: Record<BalanceKind, string> = { ANNUAL: "Annual leave", SICK: "Sick leave" };

/** The saved leave policy, as validated by policies/rules.ts. */
export interface LeavePolicy {
  effectiveFrom: string;
  annualDays: string;
  sickDays: string;
  accrual: "MONTHLY" | "YEARLY";
  yearStartsIn: string;
  newJoiners: "PRORATED" | "FULL_ENTITLEMENT";
  carryForward: "YES" | "NO";
  maxCarryForward?: string;
  negativeBalance: "YES" | "NO";
  approval: "REQUIRED" | "NOT_REQUIRED";
}

/** "Annual leave", "annual", "Sick", "sick leave" → their kind; anything else has no balance. */
export function balanceKindOf(leaveType: string): BalanceKind | null {
  const t = leaveType.trim().toLowerCase();
  if (/^annual\b/.test(t)) return "ANNUAL";
  if (/^sick\b/.test(t)) return "SICK";
  return null;
}

/** "10.5" → 1050. */
export function daysToHundredths(days: string): number {
  const [whole = "0", fraction = ""] = days.trim().split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0").slice(0, 2));
}

export function formatDays(hundredths: number): string {
  const sign = hundredths < 0 ? "−" : "";
  const abs = Math.abs(hundredths);
  const fraction = abs % 100;
  return `${sign}${Math.floor(abs / 100)}${fraction ? `.${String(fraction).padStart(2, "0").replace(/0$/, "")}` : ""}`;
}

/** First and last day of the leave year that contains `day`. */
export function leaveYearOf(day: string, startMonth: number): { from: string; to: string } {
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const startYear = month >= startMonth ? year : year - 1;
  const from = `${startYear}-${String(startMonth).padStart(2, "0")}-01`;
  const to = addDays(`${startYear + 1}-${String(startMonth).padStart(2, "0")}-01`, -1);
  return { from, to };
}

/** First day of the month after `day`'s month. */
function nextMonthStart(day: string): string {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

/** Full calendar months from `from` (a month's first day) whose last day is on or before `to`. */
function fullMonthsBetween(from: string, to: string): number {
  let count = 0;
  for (let start = from; addDays(nextMonthStart(start), -1) <= to; start = nextMonthStart(start)) count++;
  return count;
}

/** The first month's first day an employee was employed for the whole month, from `yearStart` on. */
function firstFullMonth(yearStart: string, joinedOn: string | null): string {
  if (!joinedOn || joinedOn <= yearStart) return yearStart;
  return joinedOn.slice(8, 10) === "01" ? joinedOn : nextMonthStart(joinedOn);
}

export interface LeaveFacts {
  joinedOn: string | null;
  leftOn: string | null;
  /** Approved and pending requests of every kind; only balance kinds count. */
  requests: { leaveType: string; startsOn: string; endsOn: string; status: "PENDING" | "APPROVED" }[];
  adjustments: { leaveKind: string; daysHundredths: number; effectiveOn: string }[];
}

export interface YearBalance {
  kind: BalanceKind;
  year: { from: string; to: string };
  carriedIn: number;
  earned: number;
  adjusted: number;
  taken: number;
  pending: number;
  /** earned + carried + adjusted − taken − pending. */
  available: number;
}

/** Days of [from, to] inside [yearFrom, yearTo]. */
function daysWithin(from: string, to: string, yearFrom: string, yearTo: string): number {
  const a = from > yearFrom ? from : yearFrom;
  const b = to < yearTo ? to : yearTo;
  return dayCount(a, b);
}

/**
 * Earned in one leave year up to `asOf` (inclusive). Earning starts at the latest of: the year's first day, the
 * first full month of the policy, the first full month of employment.
 */
function earnedIn(policy: LeavePolicy, kind: BalanceKind, year: { from: string; to: string }, facts: LeaveFacts, asOf: string): number {
  const annual = daysToHundredths(kind === "ANNUAL" ? policy.annualDays : policy.sickDays);
  const policyStart = firstFullMonth(year.from, policy.effectiveFrom);
  const employmentStart = firstFullMonth(year.from, facts.joinedOn);
  const start = [year.from, policyStart, employmentStart].sort().at(-1)!;
  if (start > asOf || start > year.to) return 0;
  if (policy.accrual === "MONTHLY") {
    const end = [year.to, asOf, ...(facts.leftOn ? [facts.leftOn] : [])].sort()[0]!;
    return Math.floor((annual * fullMonthsBetween(start, end)) / 12);
  }
  // Yearly: all at once. A whole year, or a joiner given the full year, gets everything; otherwise full months left.
  const joinedThisYear = facts.joinedOn !== null && facts.joinedOn > year.from && employmentStart >= policyStart;
  if (start === year.from || (joinedThisYear && policy.newJoiners === "FULL_ENTITLEMENT")) return annual;
  return Math.floor((annual * fullMonthsBetween(start, year.to)) / 12);
}

/**
 * The balance of one kind in the leave year containing `asOf`. Earlier years since the policy started are
 * computed first, for carry forward (capped, never below zero).
 */
export function leaveBalance(policy: LeavePolicy, kind: BalanceKind, facts: LeaveFacts, asOf: string): YearBalance {
  const startMonth = Number(policy.yearStartsIn);
  const firstYear = leaveYearOf(policy.effectiveFrom > (facts.joinedOn ?? "") ? policy.effectiveFrom : facts.joinedOn!, startMonth);
  const target = leaveYearOf(asOf, startMonth);
  const cap = policy.carryForward === "YES" ? daysToHundredths(policy.maxCarryForward ?? "0") : 0;
  let carriedIn = 0;
  for (let year = firstYear; ; year = leaveYearOf(addDays(year.to, 1), startMonth)) {
    const current = year.from === target.from;
    const yearAsOf = current ? asOf : year.to;
    const ofKind = <T extends { leaveType?: string; leaveKind?: string }>(r: T) => balanceKindOf(r.leaveType ?? r.leaveKind ?? "") === kind;
    const taken = facts.requests.filter((r) => r.status === "APPROVED" && ofKind(r)).reduce((n, r) => n + daysWithin(r.startsOn, r.endsOn, year.from, year.to) * 100, 0);
    const pending = facts.requests.filter((r) => r.status === "PENDING" && ofKind(r)).reduce((n, r) => n + daysWithin(r.startsOn, r.endsOn, year.from, year.to) * 100, 0);
    const adjusted = facts.adjustments.filter((a) => ofKind(a) && a.effectiveOn >= year.from && a.effectiveOn <= yearAsOf).reduce((n, a) => n + a.daysHundredths, 0);
    const earned = year.to < policy.effectiveFrom ? 0 : earnedIn(policy, kind, year, facts, yearAsOf);
    const available = carriedIn + earned + adjusted - taken - pending;
    if (current || year.from > target.from) return { kind, year, carriedIn, earned, adjusted, taken, pending, available };
    carriedIn = Math.min(cap, Math.max(0, available));
  }
}

/** Why a request cannot be made or approved with this balance, or null. `extra` is the request's own days. */
export function balanceRefusal(policy: LeavePolicy, balance: YearBalance, extraHundredths: number): string | null {
  if (policy.negativeBalance === "YES") return null;
  if (balance.available - extraHundredths >= 0) return null;
  return `${BALANCE_KIND_LABEL[balance.kind]}: ${formatDays(Math.max(0, balance.available))} days available, ${formatDays(extraHundredths)} asked.`;
}
