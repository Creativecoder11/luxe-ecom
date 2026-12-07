/** Core Web Vitals reports from storefront visitors (NFR performance). Pure. */
import { z } from "zod";
import { VITAL_NAMES } from "./names";

export const VITALS_MAX_BYTES = 2048;

/** No visitor, order or query data: the path is cut to its route shape below. */
export const vitalSchema = z.strictObject({
  name: z.enum(VITAL_NAMES),
  value: z.number().min(0).max(600_000),
  rating: z.enum(["good", "needs-improvement", "poor"]),
  path: z.string().startsWith("/").max(300),
});

export type Vital = z.infer<typeof vitalSchema>;

/** "/products/silk-scarf?x=1" → "/products/*": the shape of the page, never an order token or slug. */
export function vitalRoute(path: string): string {
  const [first] = path.split(/[?#]/)[0]!.split("/").filter(Boolean);
  if (!first) return "/";
  const known = ["products", "categories", "collections", "brands", "shop", "cart", "checkout", "search", "pages", "contact", "shipping-returns", "track-order", "login", "register"];
  if (!known.includes(first)) return "/other";
  return path.split(/[?#]/)[0]!.split("/").filter(Boolean).length > 1 ? `/${first}/*` : `/${first}`;
}

/** At most `limit` events per minute and process; the rest is dropped, so a visitor cannot flood the log. */
export function minuteLimiter(limit: number) {
  let minute = -1;
  let used = 0;
  return (now: number): boolean => {
    const current = Math.floor(now / 60_000);
    if (current !== minute) {
      minute = current;
      used = 0;
    }
    return ++used <= limit;
  };
}
