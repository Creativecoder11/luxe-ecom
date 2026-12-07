/** Grouping of the marketing attribution report. Pure. */

export const DIRECT = "Direct or unknown";

export interface AttributionGroup {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  referrer: string | null;
  orders: number;
  total: number;
}

/** Adds up rows by a label; unknown ones are always last. */
export function groupAttribution(rows: readonly AttributionGroup[], label: (r: AttributionGroup) => string | null): { label: string; orders: number; total: number }[] {
  const out = new Map<string, { label: string; orders: number; total: number }>();
  for (const r of rows) {
    const key = label(r) ?? DIRECT;
    const row = out.get(key) ?? { label: key, orders: 0, total: 0 };
    row.orders += r.orders;
    row.total += r.total;
    out.set(key, row);
  }
  return [...out.values()].sort((a, b) => Number(a.label === DIRECT) - Number(b.label === DIRECT) || b.total - a.total || a.label.localeCompare(b.label));
}
