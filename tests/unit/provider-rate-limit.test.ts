import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** SRS §10: every adapter has a request ceiling and handles the provider's 429. Nothing leaves this process. */
vi.mock("@/lib/logging/logger", () => ({ logger: { warn: () => {}, error: () => {}, info: () => {} } }));

import { providerRequest, type ProviderRequest } from "@/integrations/http";
import { requestJson } from "@/integrations/messaging-http";
import {
  acquireSlot,
  DEFAULT_PROVIDER_LIMIT,
  MAX_QUEUE_WAIT_MS,
  MAX_RETRY_AFTER_MS,
  resetRateLimits,
  retryAfterMs,
  takeSlot,
} from "@/integrations/rate-limit";

const { requests, windowMs } = DEFAULT_PROVIDER_LIMIT;
const fill = (provider: string, now = Date.now()) => {
  for (let i = 0; i < requests; i++) expect(takeSlot(provider, now)).toBe(0);
};
const answers = (...list: Response[]) => vi.fn(async () => list.shift() ?? new Response("{}"));
const request = (over: Partial<ProviderRequest> = {}): ProviderRequest => ({ provider: "p", operation: "o", url: "https://provider.example.test/x", safeToRetry: true, ...over });
const tooMany = (retryAfter?: string) => new Response("{}", { status: 429, headers: retryAfter ? { "retry-after": retryAfter } : {} });

beforeEach(() => resetRateLimits());

describe("request ceiling", () => {
  it("allows the ceiling per window, then says how long to wait", () => {
    const t = 1_000_000;
    fill("p", t);
    expect(takeSlot("p", t + 10)).toBe(windowMs - 10);
    expect(takeSlot("p", t + windowMs + 1)).toBe(0);
  });
  it("keeps providers apart", () => {
    fill("a");
    expect(takeSlot("b")).toBe(0);
  });
  it("waits for a slot within the queue limit and refuses beyond it without taking one", async () => {
    const t = Date.now();
    for (let i = 0; i < requests; i++) takeSlot("short", t - windowMs + 1_000);
    const sleep = vi.fn(async () => {});
    // The slot frees in about 1 s (real clock), within MAX_QUEUE_WAIT_MS: one wait, then the call is let through once time has passed.
    let clock = 0;
    const waits: number[] = [];
    const advancing = vi.fn(async (ms: number) => {
      waits.push(ms);
      clock += ms;
      vi.setSystemTime(t + clock + 1);
    });
    vi.useFakeTimers({ toFake: ["Date"], now: t });
    try {
      expect(await acquireSlot("short", advancing)).toBe(true);
      expect(waits).toHaveLength(1);
      expect(waits[0]!).toBeLessThanOrEqual(MAX_QUEUE_WAIT_MS);
    } finally {
      vi.useRealTimers();
    }
    fill("full");
    expect(await acquireSlot("full", sleep)).toBe(false);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe("Retry-After", () => {
  const now = Date.parse("2026-12-02T10:00:00Z");
  it("reads seconds and HTTP dates", () => {
    expect(retryAfterMs("2", now)).toBe(2_000);
    expect(retryAfterMs("Wed, 02 Dec 2026 10:00:05 GMT", now)).toBe(5_000);
    expect(retryAfterMs("Wed, 02 Dec 2026 09:00:00 GMT", now)).toBe(0);
  });
  it("tells a missing or unreadable header apart from a long wait", () => {
    for (const v of [null, "", "  ", "1.5", "-3", "soon", "12abc"]) expect(retryAfterMs(v, now), String(v)).toBeNull();
    expect(retryAfterMs("3600", now)).toBeGreaterThan(MAX_RETRY_AFTER_MS);
  });
});

describe("provider requests within the ceiling", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout"] }));
  afterEach(() => void vi.useRealTimers());

  it("waits the provider's Retry-After before repeating a safe read", async () => {
    const fetch = answers(tooMany("2"), new Response('{"a":1}'));
    const pending = providerRequest(request(), fetch);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ ok: true, body: { a: 1 } });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("stops when the provider asks for longer than the cap", async () => {
    const fetch = answers(tooMany("3600"));
    const pending = providerRequest(request(), fetch);
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ ok: false, kind: "HTTP", status: 429, retryAfterMs: 3_600_000 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("falls back to the normal backoff when Retry-After is missing or unreadable", async () => {
    const fetch = answers(tooMany(), tooMany("1.5"), new Response("{}"));
    const pending = providerRequest(request(), fetch);
    await vi.advanceTimersByTimeAsync(299);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("never repeats a call that could book or pay twice, whatever the provider asks", async () => {
    const fetch = answers(tooMany("1"), new Response("{}"));
    const pending = providerRequest(request({ safeToRetry: false }), fetch);
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ ok: false, status: 429 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("refuses without sending when the ceiling is reached, and does not retry that", async () => {
    fill("p");
    const fetch = answers();
    const pending = providerRequest(request(), fetch);
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ ok: false, kind: "RATE_LIMITED", ambiguous: false, status: null });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("counts each real attempt once", async () => {
    const fetch = answers(new Response("", { status: 503 }), new Response("{}"));
    const pending = providerRequest(request({ provider: "count" }), fetch);
    await vi.runAllTimersAsync();
    await pending;
    for (let i = 0; i < requests - 2; i++) expect(takeSlot("count")).toBe(0);
    expect(takeSlot("count")).toBeGreaterThan(0);
  });
});

describe("messaging requests", () => {
  it("send once, count against their provider, and are refused unsent when it is full", async () => {
    const fetch = answers(new Response("", { status: 503 }));
    expect(await requestJson("https://m.example.test", { method: "POST" }, { provider: "sms", fetchImpl: fetch })).toMatchObject({ ok: false, status: 503 });
    expect(fetch).toHaveBeenCalledTimes(1);
    for (let i = 0; i < requests - 1; i++) takeSlot("sms");
    const later = answers();
    expect(await requestJson("https://m.example.test", { method: "POST" }, { provider: "sms", fetchImpl: later })).toMatchObject({ ok: false, status: null });
    expect(later).not.toHaveBeenCalled();
    expect(await requestJson("https://m.example.test", { method: "GET" }, { provider: "email", fetchImpl: later })).toMatchObject({ ok: true });
  });
});
