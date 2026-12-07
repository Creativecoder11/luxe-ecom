/** Report filters and period arithmetic. Pure. Days and months are Bangladesh time. */
import { BUSINESS_UTC_OFFSET_MS, businessPeriodStart, MONTH_LABELS } from "./definitions";

export const PRESETS = ["today", "7d", "30d", "month", "last_month", "year", "all"] as const;
export type Preset = (typeof PRESETS)[number];
export const PRESET_LABEL: Record<Preset, string> = {
  today: "Today",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  month: "This month",
  last_month: "Last month",
  year: "This year",
  all: "All time",
};

const DAY_MS = 86_400_000;

/** Business-local "YYYY-MM-DD" of an instant. */
export function businessDay(at: Date): string {
  return new Date(at.getTime() + BUSINESS_UTC_OFFSET_MS).toISOString().slice(0, 10);
}

/** The instant a business-local day starts. */
export function dayStart(ymd: string): Date {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) - BUSINESS_UTC_OFFSET_MS);
}

export function addDays(ymd: string, days: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** A real calendar date between 2000 and 2100, written YYYY-MM-DD. */
export function isCalendarDate(value: string): boolean {
  if (!/^(20\d\d|2100)-\d\d-\d\d$/.test(value)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value;
}

export interface ReportPeriod {
  preset: Preset | "custom";
  /** Inclusive start (null = since the beginning). */
  start: Date | null;
  /** Exclusive end. */
  end: Date;
  /** First and last business day, for @db.Date columns and the date inputs. */
  fromDay: string | null;
  toDay: string;
  label: string;
  /** Why the entered dates were not used. */
  problem: string | null;
}

function presetPeriod(preset: Preset, now: Date, problem: string | null): ReportPeriod {
  const today = businessDay(now);
  let start: Date | null = null;
  let end = now;
  if (preset === "today") start = dayStart(today);
  else if (preset === "7d") start = dayStart(addDays(today, -6));
  else if (preset === "30d") start = dayStart(addDays(today, -29));
  else if (preset === "month" || preset === "year") start = businessPeriodStart(preset, now);
  else if (preset === "last_month") {
    start = businessPeriodStart("month", now, -1);
    end = businessPeriodStart("month", now);
  }
  return { preset, start, end, fromDay: start ? businessDay(start) : null, toDay: businessDay(new Date(end.getTime() - 1)), label: PRESET_LABEL[preset], problem };
}

export function parsePeriod(input: { period?: string; from?: string; to?: string }, now: Date = new Date()): ReportPeriod {
  const preset = (PRESETS as readonly string[]).includes(input.period ?? "") ? (input.period as Preset) : "month";
  if (!input.from && !input.to) return presetPeriod(preset, now, null);
  const { from, to } = input;
  if ((from && !isCalendarDate(from)) || (to && !isCalendarDate(to))) return presetPeriod(preset, now, "The dates are not valid, so they were not used.");
  if (from && to && from > to) return presetPeriod(preset, now, "The start date is after the end date, so the dates were not used.");
  const toDay = to ?? businessDay(now);
  if (from && from > toDay) return presetPeriod(preset, now, "The start date is in the future, so the dates were not used.");
  return {
    preset: "custom",
    start: from ? dayStart(from) : null,
    end: dayStart(addDays(toDay, 1)),
    fromDay: from ?? null,
    toDay,
    label: from ? `${from} to ${toDay}` : `Up to ${toDay}`,
    problem: null,
  };
}

export type BucketGroup = "day" | "month";

/** Days for spans up to two months unless asked otherwise; never more than a year of daily rows. */
export function resolveGroup(period: Pick<ReportPeriod, "fromDay" | "toDay">, requested?: string): BucketGroup {
  if (!period.fromDay) return "month";
  const days = (Date.parse(`${period.toDay}T00:00:00Z`) - Date.parse(`${period.fromDay}T00:00:00Z`)) / DAY_MS + 1;
  if (requested === "month") return "month";
  if (requested === "day") return days <= 366 ? "day" : "month";
  return days <= 62 ? "day" : "month";
}

/** Every day ("YYYY-MM-DD") or month ("YYYY-MM") from the first to the last, so gaps show as zero. */
export function bucketKeys(fromDay: string, toDay: string, group: BucketGroup): string[] {
  const keys: string[] = [];
  if (group === "day") {
    for (let d = fromDay; d <= toDay; d = addDays(d, 1)) keys.push(d);
    return keys;
  }
  const last = toDay.slice(0, 7);
  let year = Number(fromDay.slice(0, 4));
  let month = Number(fromDay.slice(5, 7));
  for (;;) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    if (key > last) return keys;
    keys.push(key);
    month++;
    if (month > 12) {
      month = 1;
      year++;
    }
  }
}

/** "5 Nov 2026" or "Nov 2026". */
export function bucketLabel(key: string): string {
  const month = MONTH_LABELS[Number(key.slice(5, 7)) - 1] ?? "";
  const year = key.slice(0, 4);
  return key.length === 10 ? `${Number(key.slice(8))} ${month} ${year}` : `${month} ${year}`;
}

/**
 * The admin charts print every label, so long series are summed into a few equal spans (labelled by
 * the first day or month of each span). Up to 12 months stay as they are.
 */
export function chartSpans(keys: readonly string[]): { labels: string[]; indexes: number[][]; size: number } {
  const monthly = keys.length > 0 && keys[0]!.length === 7;
  const short = (key: string) => {
    const month = MONTH_LABELS[Number(key.slice(5, 7)) - 1] ?? "";
    return monthly ? (keys.length <= 12 ? month : `${month} ${key.slice(2, 4)}`) : `${Number(key.slice(8))} ${month}${keys.length > 366 ? ` ${key.slice(2, 4)}` : ""}`;
  };
  const size = monthly && keys.length <= 12 ? 1 : Math.max(1, Math.ceil(keys.length / 8));
  const labels: string[] = [];
  const indexes: number[][] = [];
  for (let i = 0; i < keys.length; i += size) {
    labels.push(short(keys[i]!));
    indexes.push(keys.slice(i, i + size).map((_, k) => i + k));
  }
  return { labels, indexes, size };
}

export const SOURCES = ["WEBSITE", "FACEBOOK_MANUAL", "PHONE", "POS", "WHOLESALE", "OTHER"] as const;
export const PRODUCT_GROUPS = ["product", "category", "brand"] as const;
export type ProductGroup = (typeof PRODUCT_GROUPS)[number];

export interface ReportFilters {
  period: ReportPeriod;
  group: BucketGroup;
  by: ProductGroup;
  source?: string;
  categoryId?: string;
  brandId?: string;
  agentId?: string;
  courierId?: string;
  warehouseId?: string;
  /** Retail location: orders sold on one of its tills. */
  branchId?: string;
}

export type RawParams = Record<string, string | string[] | undefined>;

/** Query parameters used by the reports, trimmed and de-duplicated (also used to build export links). */
export const FILTER_PARAMS = ["period", "from", "to", "group", "by", "source", "category", "brand", "agent", "courier", "warehouse", "branch"] as const;

export function filterParams(raw: RawParams): Partial<Record<(typeof FILTER_PARAMS)[number], string>> {
  const out: Partial<Record<(typeof FILTER_PARAMS)[number], string>> = {};
  for (const key of FILTER_PARAMS) {
    const value = raw[key];
    const text = (Array.isArray(value) ? value[0] : value)?.trim();
    if (text && text.length <= 64) out[key] = text;
  }
  return out;
}

export function parseReportFilters(raw: RawParams, now: Date = new Date()): ReportFilters {
  const p = filterParams(raw);
  const period = parsePeriod(p, now);
  return {
    period,
    group: resolveGroup(period, p.group),
    by: (PRODUCT_GROUPS as readonly string[]).includes(p.by ?? "") ? (p.by as ProductGroup) : "product",
    source: (SOURCES as readonly string[]).includes(p.source ?? "") ? p.source : undefined,
    categoryId: p.category,
    brandId: p.brand,
    agentId: p.agent,
    courierId: p.courier,
    warehouseId: p.warehouse,
    branchId: p.branch,
  };
}
