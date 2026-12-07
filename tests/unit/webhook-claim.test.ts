import { beforeEach, describe, expect, it, vi } from "vitest";

// One webhook_events row and the few Prisma operations processWebhookEvent uses, with Postgres's row-level
// compare-and-set semantics for updateMany and Prisma's automatic updatedAt. No database is used.
type Row = { id: string; businessId: string; provider: string; kind: string; status: string; attempts: number; updatedAt: Date; payload: unknown; error: string | null; processedAt: Date | null };
const state = vi.hoisted(() => ({ row: null as Row | null, gate: null as Promise<void> | null, runs: 0 }));

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([k, v]) => {
    const actual = row[k as keyof Row];
    if (v && typeof v === "object" && !(v instanceof Date)) {
      const cond = v as { in?: unknown[]; lt?: Date };
      if (cond.in) return cond.in.includes(actual);
      if (cond.lt) return (actual as Date).getTime() < cond.lt.getTime();
      throw new Error(`unsupported condition on ${k}`);
    }
    return actual === v;
  });
}

vi.mock("@/lib/db/client", () => ({
  db: {
    webhookEvent: {
      findUnique: async () => (state.row ? { ...state.row } : null),
      findUniqueOrThrow: async () => ({ ...state.row! }),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const row = state.row!;
        if (!matches(row, where)) return { count: 0 };
        for (const [k, v] of Object.entries(data)) (row as Record<string, unknown>)[k] = v && typeof v === "object" && "increment" in v ? row.attempts + (v as { increment: number }).increment : v;
        row.updatedAt = new Date();
        return { count: 1 };
      },
    },
  },
}));
vi.mock("@/lib/logging/logger", () => ({ logger: { error: () => {}, info: () => {}, warn: () => {} } }));
vi.mock("@/integrations/config", () => ({ integrationsEnabled: () => true, textField: (p: Record<string, unknown>, k: string) => (typeof p?.[k] === "string" ? p[k] : null) }));
vi.mock("@/integrations/courier", () => ({ getCourierAdapter: () => null }));
vi.mock("@/integrations/payment", () => ({ getPaymentGateway: () => null }));
vi.mock("@/integrations/payment/bkash-webhook", () => ({ allowedSubscribeUrl: () => null, BKASH_SNS_TOPIC_ENV: "X", readBkashNotification: () => ({}), verifySnsRequest: async () => ({ ok: false }) }));
vi.mock("@/modules/shipments/courier-updates.service", () => ({ applyCourierUpdate: async () => "recorded" }));
vi.mock("@/modules/shipments/provider-connection.service", () => ({ courierCall: () => null }));
vi.mock("@/modules/payments/gateway.service", () => ({
  connectedGateway: async () => null,
  appendTransaction: async () => {},
  // The slow, effectful part: a gate lets a test hold the first run open while a second processor arrives.
  verifyOnlinePayment: async () => {
    state.runs++;
    if (state.gate) await state.gate;
    return { outcome: "not_found" };
  },
}));

const { processWebhookEvent, WEBHOOK_CLAIM_LEASE_MS } = await import("@/modules/webhooks/webhook.service");

const fresh = (over: Partial<Row> = {}): Row => ({ id: "evt_1", businessId: "b1", provider: "sslcommerz", kind: "PAYMENT_CALLBACK", status: "RECEIVED", attempts: 0, updatedAt: new Date(), payload: { merchantRef: "pay_1", status: "VALID" }, error: null, processedAt: null, ...over });

beforeEach(() => {
  state.row = fresh();
  state.gate = null;
  state.runs = 0;
});

describe("webhook event claim", () => {
  it("lets exactly one of two simultaneous processors run a new event", async () => {
    const [a, b] = await Promise.all([processWebhookEvent("evt_1"), processWebhookEvent("evt_1")]);
    expect([a, b].sort()).toEqual(["IGNORED", "SKIPPED"]);
    expect(state.runs).toBe(1);
    expect(state.row).toMatchObject({ status: "IGNORED", attempts: 1 });
  });

  it("does not start a second run while the first is still working (a repeated delivery)", async () => {
    let release!: () => void;
    state.gate = new Promise<void>((r) => (release = r));
    const first = processWebhookEvent("evt_1");
    await vi.waitFor(() => expect(state.runs).toBe(1));
    // Claimed but not finished: still RECEIVED with one attempt. A redelivery's after() must not run it.
    expect(state.row).toMatchObject({ status: "RECEIVED", attempts: 1 });
    expect(await processWebhookEvent("evt_1")).toBe("SKIPPED");
    release();
    expect(await first).toBe("IGNORED");
    expect(state.runs).toBe(1);
  });

  it("retries a failed or abandoned event only after the lease", async () => {
    state.row = fresh({ status: "FAILED", attempts: 1, updatedAt: new Date() });
    expect(await processWebhookEvent("evt_1")).toBe("SKIPPED");
    expect(state.runs).toBe(0);
    state.row.updatedAt = new Date(Date.now() - WEBHOOK_CLAIM_LEASE_MS - 1000);
    expect(await processWebhookEvent("evt_1")).toBe("IGNORED");
    expect(state.row).toMatchObject({ status: "IGNORED", attempts: 2 });
  });

  it("a run that outlived its lease cannot close the event over a newer attempt", async () => {
    let release!: () => void;
    state.gate = new Promise<void>((r) => (release = r));
    const stale = processWebhookEvent("evt_1");
    await vi.waitFor(() => expect(state.runs).toBe(1));
    // The lease ran out and another processor took attempt 2, then failed it.
    state.row!.attempts = 2;
    state.row!.status = "FAILED";
    state.row!.error = "newer attempt";
    release();
    expect(await stale).toBe("SKIPPED");
    expect(state.row).toMatchObject({ status: "FAILED", attempts: 2, error: "newer attempt" });
  });

  it("never runs an event that is processed, ignored or out of attempts", async () => {
    for (const row of [fresh({ status: "PROCESSED", attempts: 1 }), fresh({ status: "IGNORED", attempts: 1 }), fresh({ status: "FAILED", attempts: 5, updatedAt: new Date(0) })]) {
      state.row = row;
      expect(await processWebhookEvent("evt_1")).toBe("SKIPPED");
    }
    expect(state.runs).toBe(0);
  });
});
