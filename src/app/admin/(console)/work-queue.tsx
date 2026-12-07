import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils/cn";
import type { WorkItem } from "@/modules/home/work-queue.service";

const count = new Intl.NumberFormat("en-IN");

/** What waits for this staff member. Items with nothing to do are hidden. */
export function WorkQueue({ items }: { items: readonly WorkItem[] }) {
  const open = items.filter((i) => i.value > 0);
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="attention-heading" className="mb-6">
      <h2 id="attention-heading" className="mb-2 font-sans text-sm font-medium tracking-normal text-muted-foreground">Needs attention</h2>
      {open.length === 0 ? (
        <p className="rounded-lg border border-border bg-surface px-4 py-3 text-sm text-muted-foreground">Nothing needs attention right now.</p>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {open.map((i) => (
            <Link
              key={i.key}
              href={i.href}
              className={cn(
                "flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm transition-colors",
                i.tone === "warning" ? "border-warning/25 bg-warning-soft text-warning hover:border-warning/50" : "border-danger/25 bg-danger-soft text-danger hover:border-danger/50",
              )}
            >
              <span className="font-medium">{i.label}</span>
              <span className="flex items-center gap-1.5 font-display text-lg font-bold tabular-nums">
                {count.format(i.value)}
                <ArrowRight className="size-4" aria-hidden="true" />
              </span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}
