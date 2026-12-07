import { describe, expect, it } from "vitest";
import { failureOutcome, RETRY_BASE_MS, RETRY_MAX_MS, retryDelayMs, summarizeError } from "@/jobs/backoff";

describe("outbox retry policy (D-049)", () => {
  const mid = () => 0.5; // no jitter
  it("doubles the delay after each failed attempt", () => {
    expect(retryDelayMs(1, mid)).toBe(RETRY_BASE_MS);
    expect(retryDelayMs(2, mid)).toBe(RETRY_BASE_MS * 2);
    expect(retryDelayMs(3, mid)).toBe(RETRY_BASE_MS * 4);
    expect(retryDelayMs(5, mid)).toBe(RETRY_BASE_MS * 16);
  });
  it("caps the delay at 6 hours, even with jitter", () => {
    expect(retryDelayMs(30, mid)).toBe(RETRY_MAX_MS);
    expect(retryDelayMs(30, () => 1)).toBe(RETRY_MAX_MS);
  });
  it("adds at most ±20 % jitter", () => {
    expect(retryDelayMs(1, () => 0)).toBe(RETRY_BASE_MS * 0.8);
    expect(retryDelayMs(1, () => 1)).toBe(RETRY_BASE_MS * 1.2);
  });
  it("dead-letters once the maximum attempts are used", () => {
    expect(failureOutcome(1, 8)).toBe("FAILED");
    expect(failureOutcome(7, 8)).toBe("FAILED");
    expect(failureOutcome(8, 8)).toBe("DEAD");
    expect(failureOutcome(9, 8)).toBe("DEAD");
  });
  it("keeps error text short and on one line", () => {
    const s = summarizeError(new Error(`line one\nline two ${"x".repeat(1000)}`));
    expect(s.startsWith("Error: line one line two")).toBe(true);
    expect(s.length).toBeLessThanOrEqual(500);
  });
});
