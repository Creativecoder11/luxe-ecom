import { ArrowDown, ArrowUp, Minus, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Badge, Card } from "@/components/ui/display";

/** Change against the previous period. `percent: null` means there is nothing earlier to compare with. */
export interface KpiDelta {
  percent: number | null;
  /** e.g. "vs last month". */
  label?: string | null;
}

interface KpiCardProps {
  label: string;
  /** Pre-formatted value from the reporting service. null means "no data": never substitute a sample number. */
  value: string | null;
  /** How the metric is defined (shown to users; reports must disclose definitions). */
  definition: string;
  icon?: LucideIcon;
  delta?: KpiDelta;
  /** Small trend graphic under the value (e.g. <Sparkline />). */
  sparkline?: ReactNode;
}

export function DeltaChip({ delta }: { delta: KpiDelta }) {
  if (delta.percent === null) return <p className="text-xs text-subtle-foreground">No earlier period to compare</p>;
  const flat = delta.percent === 0;
  const up = delta.percent > 0;
  const Icon = flat ? Minus : up ? ArrowUp : ArrowDown;
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <Badge tone={flat ? "neutral" : up ? "success" : "danger"} className="gap-0.5 font-semibold tabular-nums">
        <Icon className="size-3" aria-hidden="true" />
        {Math.abs(delta.percent)}%<span className="sr-only">{flat ? " no change" : up ? " increase" : " decrease"}</span>
      </Badge>
      {delta.label ? <span>{delta.label}</span> : null}
    </p>
  );
}

export function KpiCard({ label, value, definition, icon: Icon, delta, sparkline }: KpiCardProps) {
  return (
    <Card className="flex min-w-0 flex-col gap-3 p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-sans text-sm font-medium tracking-normal text-muted-foreground">{label}</h2>
        {Icon ? (
          <span className="flex size-9 items-center justify-center rounded-lg bg-accent-soft text-accent">
            <Icon className="size-[1.125rem]" aria-hidden="true" />
          </span>
        ) : null}
      </div>
      <p className="font-display text-2xl font-bold tracking-tight tabular-nums">
        {value ?? (
          <>
            <span aria-hidden="true">—</span>
            <span className="sr-only">No data</span>
          </>
        )}
      </p>
      {delta ? <DeltaChip delta={delta} /> : null}
      {sparkline ? <div className="mt-auto">{sparkline}</div> : null}
      <p className="text-xs text-subtle-foreground">{definition}</p>
    </Card>
  );
}
