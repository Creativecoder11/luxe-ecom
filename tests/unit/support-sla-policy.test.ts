import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** P10.4: the owner's SLA policy sets ticket deadlines once active and started. Real service, in-memory client. */
const fake = await vi.hoisted(async () => (await import("../support/fake-db")).createFakeDb());
vi.mock("@/lib/db/client", () => ({ db: fake.db, HEAVY_TRANSACTION: {} }));

import { SLA_FIRST_RESPONSE_HOURS } from "@/modules/crm/rules";
import { slaHours } from "@/modules/support/ticket.service";

const B = "b1";
// Test values only.
const CONFIG = { effectiveFrom: "2026-12-01", urgent: "2", high: "6", normal: "12", low: "48" };
const policy = (over: object = {}) => ({ id: "p1", businessId: B, key: "support_sla", config: CONFIG, enabled: true, effectiveFrom: new Date("2026-12-01T00:00:00Z"), version: 1, ...over });
const NOW = new Date("2026-12-02T06:00:00Z");

beforeEach(() => fake.reset({ businessPolicy: [policy()] }));
afterEach(() => vi.unstubAllEnvs());

describe("first-reply hours in force", () => {
  it("uses the active policy from its start day", async () => {
    expect(await slaHours(B, NOW)).toEqual({ hours: { URGENT: 2, HIGH: 6, NORMAL: 12, LOW: 48 }, problem: null, source: "policy" });
  });
  it("ignores it before it starts, while it is off, and for another business", async () => {
    vi.stubEnv("SUPPORT_SLA_HOURS", "");
    for (const over of [{ effectiveFrom: new Date("2026-12-03T00:00:00Z") }, { enabled: false }, { businessId: "b2" }]) {
      fake.reset({ businessPolicy: [policy(over)] });
      expect(await slaHours(B, NOW), JSON.stringify(over)).toEqual({ hours: SLA_FIRST_RESPONSE_HOURS, problem: null, source: "default" });
    }
  });
  it("falls back to SUPPORT_SLA_HOURS, then to the defaults, when the saved values are unusable", async () => {
    fake.reset({ businessPolicy: [policy({ config: { ...CONFIG, high: "1" } })] });
    vi.stubEnv("SUPPORT_SLA_HOURS", "urgent=3");
    expect(await slaHours(B, NOW)).toMatchObject({ hours: { ...SLA_FIRST_RESPONSE_HOURS, URGENT: 3 }, source: "environment" });
    vi.stubEnv("SUPPORT_SLA_HOURS", "urgent=x");
    expect(await slaHours(B, NOW)).toMatchObject({ hours: SLA_FIRST_RESPONSE_HOURS, source: "default", problem: expect.stringContaining("not valid") });
  });
});
