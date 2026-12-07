import { Star } from "lucide-react";
import { cn } from "@/lib/utils/cn";

/** Five stars, filled to the nearest whole star; the exact value is read by screen readers. */
export function RatingStars({ rating }: { rating: number }) {
  const filled = Math.round(rating);
  return (
    <span className="inline-flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => <Star key={n} aria-hidden="true" className={cn("size-4", n <= filled ? "fill-warning text-warning" : "text-border-strong")} />)}
      <span className="sr-only">Rated {rating} out of 5</span>
    </span>
  );
}
