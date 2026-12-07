import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const key = randomBytes(32);

/** Timing-safe comparison of two strings of any length. An empty value never matches. */
export function secretsMatch(given: string | null | undefined, expected: string | null | undefined): boolean {
  if (!given || !expected) return false;
  const digest = (value: string) => createHmac("sha256", key).update(value, "utf8").digest();
  return timingSafeEqual(digest(given), digest(expected));
}
