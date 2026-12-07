/** Year-end closing rules (PRD §13). Pure: the service applies them inside one transaction. */
import type { LedgerAccountType, PeriodStatus } from "@/generated/prisma/enums";
import { addDays, sumBig, type LedgerLine } from "./rules";

export interface PeriodFacts {
  id: string;
  name: string;
  startsOn: string;
  endsOn: string;
  status: PeriodStatus;
}

export interface YearRange {
  startsOn: string;
  endsOn: string;
}

const byStart = <T extends { startsOn: string }>(periods: readonly T[]): T[] => [...periods].sort((a, b) => (a.startsOn < b.startsOn ? -1 : 1));

/** The last day a fiscal year starting on this day can have (one year, less a day). */
export function lastPossibleDay(startsOn: string): string {
  const next = `${String(Number(startsOn.slice(0, 4)) + 1).padStart(4, "0")}${startsOn.slice(4)}`;
  // 29 February has no counterpart in most years.
  return addDays(startsOn.endsWith("-02-29") ? `${next.slice(0, 4)}-03-01` : next, -1);
}

/** Periods from `startsOn` on that follow each other without a gap. */
export function contiguousFrom(periods: readonly PeriodFacts[], startsOn: string): PeriodFacts[] {
  const out: PeriodFacts[] = [];
  let expected = startsOn;
  for (const p of byStart(periods)) {
    if (p.startsOn < expected) continue;
    if (p.startsOn !== expected) break;
    out.push(p);
    expected = addDays(p.endsOn, 1);
  }
  return out;
}

/** Years that can be chosen: they start on a period and end with a later one, within one year. */
export function yearOptions(periods: readonly PeriodFacts[], previousEnd: string | null): YearRange[] {
  const starts = previousEnd ? [addDays(previousEnd, 1)] : byStart(periods).map((p) => p.startsOn);
  return starts.flatMap((startsOn) => contiguousFrom(periods, startsOn).filter((p) => p.endsOn <= lastPossibleDay(startsOn)).map((p) => ({ startsOn, endsOn: p.endsOn })));
}

/** The longest complete year first; otherwise the longest range. */
export function suggestedYear(options: readonly YearRange[], today: string): YearRange | null {
  const ended = options.filter((o) => o.endsOn < today);
  const full = ended.find((o) => o.endsOn === lastPossibleDay(o.startsOn));
  if (full) return full;
  const first = ended[0];
  return first ? (ended.filter((o) => o.startsOn === first.startsOn).at(-1) ?? null) : null;
}

/** The periods of a chosen year, or why they do not make one. */
export function fiscalYearPeriods(periods: readonly PeriodFacts[], year: YearRange): { ok: true; periods: PeriodFacts[] } | { ok: false; reason: string } {
  const refuse = (reason: string) => ({ ok: false as const, reason });
  if (year.endsOn < year.startsOn) return refuse("The last day cannot be before the first day.");
  if (year.endsOn > lastPossibleDay(year.startsOn)) return refuse("A fiscal year is at most 12 months long.");
  const inside = byStart(periods.filter((p) => p.startsOn <= year.endsOn && p.endsOn >= year.startsOn));
  const first = inside[0];
  const last = inside.at(-1);
  if (!first || first.startsOn !== year.startsOn) return refuse("The year must start on the first day of a fiscal period.");
  if (!last || last.endsOn !== year.endsOn) return refuse("The year must end on the last day of a fiscal period.");
  for (const [i, p] of inside.entries()) {
    const next = inside[i + 1];
    if (next && next.startsOn !== addDays(p.endsOn, 1)) return refuse(`No fiscal period covers ${addDays(p.endsOn, 1)} to ${addDays(next.startsOn, -1)}.`);
  }
  return { ok: true, periods: inside };
}

export interface YearEndFacts {
  year: YearRange;
  today: string;
  periods: PeriodFacts[];
  /** Last day of the latest closed (not reversed) year. */
  previousEnd: string | null;
  draftsByPeriod: ReadonlyMap<string, number>;
  debit: bigint;
  credit: bigint;
  unposted: number;
  retainedEarnings: "ok" | "missing" | "inactive";
  closingLines: number;
}

export interface YearEndCheck {
  key: "ended" | "sequence" | "periods" | "drafts" | "balance" | "retained" | "result" | "unposted";
  label: string;
  /** "acknowledge": passes only when the person confirms the list. */
  state: "ok" | "failed" | "acknowledge";
  detail: string;
}

export function yearEndChecks(f: YearEndFacts): YearEndCheck[] {
  const check = (key: YearEndCheck["key"], label: string, problem: string | null, detail: string): YearEndCheck => ({ key, label, state: problem ? "failed" : "ok", detail: problem ?? detail });
  const last = f.periods.at(-1);
  const drafts = [...f.draftsByPeriod.values()].reduce((n, d) => n + d, 0);
  return [
    check("ended", "The year has ended", f.year.endsOn < f.today ? null : `The year ends on ${f.year.endsOn}. Close it after that day.`, `Last day ${f.year.endsOn}.`),
    check(
      "sequence",
      "Years are closed in order",
      f.previousEnd && f.year.startsOn !== addDays(f.previousEnd, 1) ? `The last closed year ends on ${f.previousEnd}, so this one must start on ${addDays(f.previousEnd, 1)}.` : null,
      f.previousEnd ? `Follows the year closed on ${f.previousEnd}.` : "This is the first year that is closed.",
    ),
    check("periods", "Every period is closed or can be closed", last?.status === "CLOSED" ? `Reopen "${last.name}" first: the closing entry is posted on its last day.` : null, `${f.periods.length} ${f.periods.length === 1 ? "period" : "periods"}; the open ones are closed together with the year.`),
    check("drafts", "No drafts inside the year", drafts ? `Post or delete ${drafts} draft ${drafts === 1 ? "entry" : "entries"} first.` : null, "No drafts."),
    check("balance", "The trial balance balances", f.debit === f.credit ? null : "Debits and credits differ. Report this before closing.", "Debits equal credits."),
    check("retained", "Retained earnings account", f.retainedEarnings === "ok" ? null : f.retainedEarnings === "missing" ? "Choose the retained earnings account in the posting rules." : "The retained earnings account is inactive.", "Chosen in the posting rules."),
    check("result", "There is a result to close", f.closingLines ? null : "No income or expense account has a balance, so there is nothing to close.", `${f.closingLines} income and expense ${f.closingLines === 1 ? "account" : "accounts"} with a balance.`),
    { key: "unposted", label: "All documents are posted", state: f.unposted ? "acknowledge" : "ok", detail: f.unposted ? `${f.unposted} ${f.unposted === 1 ? "document is" : "documents are"} not posted. They cannot be posted in this year once it is closed.` : "Nothing is left in automatic posting." },
  ];
}

export interface AccountSum {
  accountId: string;
  type: LedgerAccountType;
  debit: bigint;
  credit: bigint;
}

/**
 * Sets every income and expense account to zero and moves the sum to retained earnings. `resultMinor` is
 * positive for a profit. Empty when no account has a balance.
 */
export function closingEntry(sums: readonly AccountSum[], retainedEarningsId: string): { lines: LedgerLine[]; resultMinor: bigint } {
  const lines = sums
    .filter((s) => (s.type === "INCOME" || s.type === "EXPENSE") && s.debit !== s.credit)
    .map((s): LedgerLine => (s.credit > s.debit ? { accountId: s.accountId, debitMinor: s.credit - s.debit, creditMinor: 0n } : { accountId: s.accountId, debitMinor: 0n, creditMinor: s.debit - s.credit }));
  const resultMinor = sumBig(lines.map((l) => l.debitMinor - l.creditMinor));
  if (resultMinor > 0n) lines.push({ accountId: retainedEarningsId, debitMinor: 0n, creditMinor: resultMinor });
  if (resultMinor < 0n) lines.push({ accountId: retainedEarningsId, debitMinor: -resultMinor, creditMinor: 0n });
  return { lines, resultMinor };
}

/** First closing of a year uses its start date; closing it again after a reversal adds a number. */
export function yearEndSourceId(startsOn: string, reversedBefore: number): string {
  return reversedBefore ? `${startsOn}/${reversedBefore + 1}` : startsOn;
}
