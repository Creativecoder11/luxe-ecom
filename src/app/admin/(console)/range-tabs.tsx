import Link from "next/link";
import { cn } from "@/lib/utils/cn";
import { RANGE_KEYS, RANGE_LABEL, type RangeKey } from "@/modules/reports/definitions";

/**
 * The dashboard's one date-range control: plain links (works without JavaScript), every widget
 * reads the same `?range=`. Colours are set explicitly, never inherited from the card around it.
 */
export function RangeTabs({ value }: { value: RangeKey }) {
  return (
    <nav aria-label="Date range" className="inline-flex rounded-lg border border-border bg-surface p-0.5 shadow-card">
      {RANGE_KEYS.map((r) => {
        const active = r === value;
        return (
          <Link
            key={r}
            href={r === "month" ? "/admin" : `/admin?range=${r}`}
            scroll={false}
            aria-current={active ? "true" : undefined}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors",
              active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-surface-muted hover:text-foreground",
            )}
          >
            {RANGE_LABEL[r]}
          </Link>
        );
      })}
    </nav>
  );
}
