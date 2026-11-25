import { SERIES_COLORS, NEUTRAL_COLOR } from "./palette";

/**
 * Tiny bar trend for a KPI card (server-rendered SVG). Bars, not a smoothed line, so sparse
 * months never draw peaks that are not in the data. The last bar is highlighted as "now".
 * Renders nothing when every value is 0: an empty trend says nothing.
 */
export function Sparkline({ values, label, height = 32 }: { values: number[]; label: string; height?: number }) {
  const max = Math.max(0, ...values);
  if (values.length === 0 || max === 0) return null;
  const gap = 2;
  const width = 100;
  const bar = (width - gap * (values.length - 1)) / values.length;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={label} className="block h-8 w-full">
      {values.map((v, i) => {
        // A zero month keeps a 1-unit stub so the timeline stays readable.
        const h = v > 0 ? Math.max(2, (v / max) * height) : 1;
        return (
          <rect
            key={i}
            x={i * (bar + gap)}
            y={height - h}
            width={bar}
            height={h}
            rx={1}
            fill={v > 0 ? (i === values.length - 1 ? SERIES_COLORS[0] : SERIES_COLORS[1]) : NEUTRAL_COLOR}
          />
        );
      })}
    </svg>
  );
}
