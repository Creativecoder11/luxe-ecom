import { createHash, createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** SRS §10 and §13: webhook spoof, provider timeout, duplicate callback, failed credentials, opt-out. Nothing leaves this process. */
vi.mock("@/lib/logging/logger", () => ({ logger: { warn: () => {}, error: () => {}, info: () => {} } }));

import { COURIER_ADAPTERS } from "@/integrations/courier";
import { providerRequest, type ProviderRequest } from "@/integrations/http";
import { parseMetaMessages, verifyMetaSignature } from "@/integrations/meta/webhook";
import { readSslcommerzQuery, sslcommerzGateway, sslcommerzSignature } from "@/integrations/payment/sslcommerz";
import { resetRateLimits } from "@/integrations/rate-limit";
import { createUnsubscribeToken, readUnsubscribeToken } from "@/modules/campaigns/unsubscribe-token";
import { parseReceipt, receiptAuthentic, receiptOutcome } from "@/modules/messaging/receipt-rules";

const url = new URL("https://shop.example.test/api/webhooks/courier/x");
afterEach(() => vi.unstubAllEnvs());

describe("courier webhooks", () => {
  const signed: Record<string, (secret: string) => Headers> = {
    steadfast: (s) => new Headers({ authorization: `Bearer ${s}` }),
    redx: (s) => new Headers({ authorization: `Bearer ${s}` }),
    pathao: (s) => new Headers({ "x-pathao-signature": s }),
  };
  it.each(Object.keys(signed))("%s accepts its own secret only, and nothing without one", (code) => {
    const adapter = COURIER_ADAPTERS[code as keyof typeof COURIER_ADAPTERS]!;
    const headers = signed[code]!;
    vi.stubEnv(adapter.webhookEnv, "");
    expect(adapter.verifyWebhook(headers(""), url)).toBe(false);
    expect(adapter.verifyWebhook(headers("anything"), url)).toBe(false);
    vi.stubEnv(adapter.webhookEnv, "the-secret");
    expect(adapter.verifyWebhook(headers("the-secret"), url)).toBe(true);
    expect(adapter.verifyWebhook(headers("the-secre"), url)).toBe(false);
    expect(adapter.verifyWebhook(new Headers(), url)).toBe(false);
  });

  it("gives a repeated callback the same id and a new status another one", () => {
    const adapter = COURIER_ADAPTERS.redx!;
    const at = new Date("2026-12-01T00:00:00Z");
    const body = { tracking_number: "T1", status: "delivered", timestamp: "2026-11-30 10:00:00" };
    const first = adapter.parseWebhook(body, at)!.update!;
    expect(adapter.parseWebhook({ ...body }, new Date("2026-12-01T01:00:00Z"))!.update!.externalId).toBe(first.externalId);
    expect(adapter.parseWebhook({ ...body, status: "returned" }, at)!.update!.externalId).not.toBe(first.externalId);
  });

  it("never invents a status: unknown ones change nothing", () => {
    const at = new Date();
    expect(COURIER_ADAPTERS.redx!.parseWebhook({ tracking_number: "T1", status: "teleported" }, at)!.update!.status).toBeNull();
    expect(COURIER_ADAPTERS.pathao!.parseWebhook({ event: "order.teleported", consignment_id: "C1" }, at)!.update!.status).toBeNull();
    expect(COURIER_ADAPTERS.steadfast!.parseWebhook({ consignment_id: "C1", notification_type: "delivery_status", status: "pending" }, at)!.update!.status).toBeNull();
    expect(COURIER_ADAPTERS.steadfast!.parseWebhook({ nothing: true }, at)).toBeNull();
  });

  it("makes no call without credentials, the master switch and a connected provider", async () => {
    const fetch = vi.fn();
    const booking = { orderNumber: "O1", recipientName: "N", recipientPhoneE164: "+8801700000000", address: "A", codAmountMinor: 100 };
    for (const adapter of Object.values(COURIER_ADAPTERS)) {
      for (const name of adapter.requiredEnv) vi.stubEnv(name, "");
      vi.stubEnv("INTEGRATIONS_ENABLED", "true");
      expect(await adapter.book(booking, { environment: "ACTIVE", fetch }), adapter.code).toEqual({ ok: false, reason: "UNCONFIGURED" });
      for (const name of adapter.requiredEnv) vi.stubEnv(name, "x");
      vi.stubEnv("INTEGRATIONS_ENABLED", "");
      expect(await adapter.book(booking, { environment: "ACTIVE", fetch }), adapter.code).toEqual({ ok: false, reason: "UNCONFIGURED" });
      vi.stubEnv("INTEGRATIONS_ENABLED", "true");
      expect(await adapter.book(booking), adapter.code).toEqual({ ok: false, reason: "UNCONFIGURED" });
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("provider requests", () => {
  const request = (over: Partial<ProviderRequest> = {}): ProviderRequest => ({ provider: "p", operation: "o", url: "https://provider.example.test/x", safeToRetry: false, ...over });
  const answers = (...list: (Response | Error)[]) => vi.fn(async () => { const a = list.shift()!; if (a instanceof Error) throw a; return a; });
  beforeEach(() => {
    resetRateLimits();
    vi.useFakeTimers({ toFake: ["setTimeout"] });
  });
  afterEach(() => void vi.useRealTimers());
  const run = async (req: ProviderRequest, fetch: ReturnType<typeof answers>) => {
    const pending = providerRequest(req, fetch as never);
    await vi.runAllTimersAsync();
    return pending;
  };
  const timeout = () => Object.assign(new Error("t"), { name: "TimeoutError" });

  it("never repeats a call that could book or pay twice, and says the outcome is unknown", async () => {
    const fetch = answers(timeout(), new Response("{}"));
    expect(await run(request(), fetch)).toMatchObject({ ok: false, kind: "TIMEOUT", ambiguous: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("repeats a safe read at most three times", async () => {
    const fetch = answers(timeout(), new Response("", { status: 503 }), new Response('{"a":1}'));
    expect(await run(request({ safeToRetry: true }), fetch)).toMatchObject({ ok: true, body: { a: 1 } });
    const failing = answers(timeout(), timeout(), timeout(), new Response("{}"));
    expect(await run(request({ safeToRetry: true }), failing)).toMatchObject({ ok: false, kind: "TIMEOUT" });
    expect(failing).toHaveBeenCalledTimes(3);
  });
  it("knows what was certainly refused and what may have been processed", async () => {
    const at = async (status: number) => (await run(request(), answers(new Response('{"message":"no"}', { status })))) as { ambiguous: boolean };
    expect((await at(401)).ambiguous).toBe(false);
    expect((await at(422)).ambiguous).toBe(false);
    for (const s of [408, 409, 500, 502]) expect((await at(s)).ambiguous, String(s)).toBe(true);
    const refused = Object.assign(new Error("x"), { cause: { code: "ECONNREFUSED" } });
    expect(await run(request(), answers(refused))).toMatchObject({ kind: "NETWORK", ambiguous: false });
  });
  it("uses https only and keeps secrets out of the error text", async () => {
    const fetch = answers(new Response("{}"));
    expect(await run(request({ url: "http://provider.example.test" }), fetch)).toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
    const r = await run(request({ secrets: ["s3cret-value"] }), answers(new Response('{"message":"bad key s3cret-value for 01712345678"}', { status: 401 })));
    expect(JSON.stringify((r as { detail: string }).detail)).not.toMatch(/s3cret-value|01712345678/);
  });
});

describe("SSLCommerz notifications", () => {
  const PASSWORD = "store-password";
  const body = (over: Record<string, string> = {}) => {
    const p = new URLSearchParams({ tran_id: "gw1", val_id: "v1", status: "VALID", amount: "10.00", verify_key: "tran_id,val_id,status,amount" });
    p.set("verify_sign", sslcommerzSignature(p, PASSWORD)!);
    for (const [k, v] of Object.entries(over)) p.set(k, v);
    return p.toString();
  };
  beforeEach(() => void vi.stubEnv("SSLCOMMERZ_STORE_PASSWORD", PASSWORD));

  it("accepts a signed notification and refuses a changed, unsigned or foreign one", () => {
    expect(sslcommerzGateway.verifyCallback(body(), new Headers())).toMatchObject({ merchantRef: "gw1", status: "VALID" });
    for (const over of <Record<string, string>[]>[{ tran_id: "gw2" }, { status: "FAILED" }, { verify_sign: createHash("md5").update("x").digest("hex") }, { verify_key: "" }]) {
      expect(sslcommerzGateway.verifyCallback(body(over), new Headers()), JSON.stringify(over)).toBeNull();
    }
    vi.stubEnv("SSLCOMMERZ_STORE_PASSWORD", "");
    expect(sslcommerzGateway.verifyCallback(body(), new Headers())).toBeNull();
  });
  it("refuses a signature that does not cover the payment reference", () => {
    const p = new URLSearchParams({ tran_id: "gw1", status: "VALID", verify_key: "status" });
    p.set("verify_sign", sslcommerzSignature(p, PASSWORD)!);
    expect(sslcommerzGateway.verifyCallback(p.toString(), new Headers())).toBeNull();
  });
  it("counts only our own paid transaction with a bank reference", () => {
    const row = (over: object) => ({ element: [{ tran_id: "gw1", status: "VALID", amount: "10.00", currency_type: "BDT", bank_tran_id: "B1", ...over }] });
    expect(readSslcommerzQuery(row({}), "gw1")).toMatchObject({ state: "PAID", amountMinor: 1000, currency: "BDT", transactionRef: "B1" });
    expect(readSslcommerzQuery(row({}), "gw2").state).toBe("PENDING");
    expect(readSslcommerzQuery(row({ bank_tran_id: "" }), "gw1").state).toBe("PENDING");
    expect(readSslcommerzQuery(row({ status: "CANCELLED" }), "gw1").state).toBe("FAILED");
    expect(readSslcommerzQuery(null, "gw1").state).toBe("PENDING");
  });
});

describe("Meta webhooks", () => {
  const raw = new TextEncoder().encode('{"object":"page"}');
  const sign = (secret: string) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
  it("verifies the raw body", () => {
    expect(verifyMetaSignature(raw, sign("app"), "app")).toBe(true);
    expect(verifyMetaSignature(raw, sign("other"), "app")).toBe(false);
    expect(verifyMetaSignature(new TextEncoder().encode('{"object":"Page"}'), sign("app"), "app")).toBe(false);
    for (const header of [null, "", "sha256=", "sha1=abc"]) expect(verifyMetaSignature(raw, header, "app")).toBe(false);
  });
  it("keeps messages to our own page only, without echoes", () => {
    const event = (mid: string, extra: object = {}) => ({ sender: { id: "u" }, timestamp: 1_760_000_000_000, message: { mid, text: "hi", ...extra } });
    const payload = { object: "page", entry: [{ id: "ours", messaging: [event("m1"), event("m2", { is_echo: true })] }, { id: "theirs", messaging: [event("m3")] }] };
    expect(parseMetaMessages(payload, { pageId: "ours", phoneNumberId: null }).map((m) => m.messageId)).toEqual(["m1"]);
    expect(parseMetaMessages(payload, { pageId: null, phoneNumberId: null })).toEqual([]);
  });
});

describe("SMS receipts and opt-out links", () => {
  const hmac = (body: string, secret: string) => createHmac("sha256", secret).update(body).digest("hex");
  it("needs the signature, or the token when no signature is sent", () => {
    expect(receiptAuthentic("b", { signature: `sha256=${hmac("b", "s")}`, token: null }, "s")).toBe(true);
    expect(receiptAuthentic("b", { signature: null, token: "s" }, "s")).toBe(true);
    // A wrong signature is not rescued by a right token.
    expect(receiptAuthentic("b", { signature: hmac("c", "s"), token: "s" }, "s")).toBe(false);
    expect(receiptAuthentic("b", { signature: null, token: "x" }, "s")).toBe(false);
    expect(receiptAuthentic("b", { signature: null, token: null }, "s")).toBe(false);
  });
  it("claims delivery only for a delivered status", () => {
    expect(receiptOutcome("DELIVRD")).toBe("DELIVERED");
    expect(receiptOutcome("Rejected")).toBe("FAILED");
    for (const s of ["sent", "queued", "accepted", ""]) expect(receiptOutcome(s), s).toBeNull();
    expect(parseReceipt('{"message_id":7,"status":"sent"}', "application/json", { id: "message_id", status: "status" })).toEqual({ messageId: "7", status: "sent" });
    expect(parseReceipt("[]", null, { id: "message_id", status: "status" })).toBeNull();
  });
  it("cannot be turned into an opt-out of another customer or channel", () => {
    const token = createUnsubscribeToken("customer-one", "SMS", "secret");
    expect(readUnsubscribeToken(token, "secret")).toEqual({ customerId: "customer-one", channel: "SMS" });
    expect(readUnsubscribeToken(token.replace("customer-one", "customer-two"), "secret")).toBeNull();
    expect(readUnsubscribeToken(token.replace(".S.", ".E."), "secret")).toBeNull();
    expect(readUnsubscribeToken(token, "other")).toBeNull();
  });
});
