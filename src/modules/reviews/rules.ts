/** Product review rules (PRD §5). Pure. */

export type ReviewStatusKey = "PENDING" | "APPROVED" | "REJECTED";

export const REVIEW_STATUS_LABEL: Record<ReviewStatusKey, string> = { PENDING: "Waiting for approval", APPROVED: "Published", REJECTED: "Rejected" };
export const REVIEW_STATUS_TONE: Record<ReviewStatusKey, "warning" | "success" | "danger"> = { PENDING: "warning", APPROVED: "success", REJECTED: "danger" };

/** Every decision can be reversed later; nothing returns to PENDING. */
export function canModerate(from: ReviewStatusKey, to: ReviewStatusKey): boolean {
  return to !== "PENDING" && from !== to;
}

/** Only delivered orders can be reviewed (an order that was later returned still can). */
export function isReviewableOrder(order: { status: string; deliveredAt: Date | null }): boolean {
  return order.deliveredAt !== null && order.status !== "CANCELLED" && order.status !== "DELIVERY_FAILED";
}

/** "Rahim Uddin Ahmed" → "Rahim A.": reviews are public, so only part of the name is shown. */
export function publicAuthorName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "Customer";
  const last = parts.length > 1 ? Array.from(parts[parts.length - 1]!)[0] : undefined;
  return `${parts[0]!.slice(0, 30)}${last ? ` ${last.toUpperCase()}.` : ""}`;
}

export interface RatingSummary {
  count: number;
  /** One decimal; null without reviews. */
  average: number | null;
}

export function summarizeRatings(groups: readonly { rating: number; count: number }[]): RatingSummary {
  const count = groups.reduce((n, g) => n + g.count, 0);
  if (count === 0) return { count: 0, average: null };
  const total = groups.reduce((n, g) => n + g.rating * g.count, 0);
  return { count, average: Math.round((total / count) * 10) / 10 };
}
