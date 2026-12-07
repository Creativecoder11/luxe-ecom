import { createSign, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { allowedSigningCertUrl, allowedSubscribeUrl, parseSnsMessage, readBkashNotification, snsStringToSign, verifySnsRequest, verifySnsSignature, type SnsMessage } from "@/integrations/payment/bkash-webhook";

// Local keys only: nothing here contacts bKash or Amazon.
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const TOPIC = "arn:aws:sns:ap-southeast-1:000000000000:test-topic";

function message(overrides: Partial<Record<string, unknown>> = {}): string {
  return JSON.stringify({
    Type: "Notification",
    MessageId: "11111111-2222-3333-4444-555555555555",
    TopicArn: TOPIC,
    Message: '{"merchantInvoiceNumber":"pay_1","transactionStatus":"Completed"}',
    Timestamp: "2026-11-30T00:00:00.000Z",
    SignatureVersion: "2",
    Signature: "AAAA",
    SigningCertURL: "https://sns.ap-southeast-1.amazonaws.com/SimpleNotificationService-abc.pem",
    ...overrides,
  });
}

const sign = (m: SnsMessage) => ({ ...m, signature: createSign("RSA-SHA256").update(snsStringToSign(m), "utf8").sign(privateKey, "base64") });

describe("SNS envelope", () => {
  it("parses a notification and refuses anything else", () => {
    expect(parseSnsMessage(message())?.type).toBe("Notification");
    expect(parseSnsMessage("not json")).toBeNull();
    expect(parseSnsMessage(message({ Type: "Other" }))).toBeNull();
    expect(parseSnsMessage(message({ Message: { merchantInvoiceNumber: "pay_1" } }))).toBeNull();
    expect(parseSnsMessage(message({ Type: "SubscriptionConfirmation" }))).toBeNull();
  });

  it("accepts a valid signature and refuses a changed message", () => {
    const signed = sign(parseSnsMessage(message())!);
    expect(verifySnsSignature(signed, publicKey)).toBe(true);
    expect(verifySnsSignature({ ...signed, message: signed.message.replace("pay_1", "pay_2") }, publicKey)).toBe(false);
    expect(verifySnsSignature({ ...signed, signature: "AAAA" }, publicKey)).toBe(false);
  });
});

describe("addresses", () => {
  it("accepts certificates from Amazon SNS hosts only", () => {
    expect(allowedSigningCertUrl("https://sns.ap-southeast-1.amazonaws.com/cert.pem")).not.toBeNull();
    for (const url of ["http://sns.ap-southeast-1.amazonaws.com/cert.pem", "https://sns.ap-southeast-1.amazonaws.com.evil.example/cert.pem", "https://sns.ap-southeast-1.amazonaws.com:8443/cert.pem", "https://user@sns.ap-southeast-1.amazonaws.com/cert.pem", "https://evil.example/cert.pem", "https://sns.ap-southeast-1.amazonaws.com/cert.pem?x=1", "nonsense"]) expect(allowedSigningCertUrl(url), url).toBeNull();
  });

  it("offers a confirmation link of this topic only", () => {
    const link = (topic: string) => `https://sns.ap-southeast-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(topic)}&Token=t`;
    expect(allowedSubscribeUrl(link(TOPIC), TOPIC)).not.toBeNull();
    expect(allowedSubscribeUrl(link(`${TOPIC}-other`), TOPIC)).toBeNull();
    expect(allowedSubscribeUrl(null, TOPIC)).toBeNull();
  });
});

describe("verifySnsRequest", () => {
  it("never fetches a certificate for another topic or host", async () => {
    let fetched = 0;
    const options = { fetch: async () => { fetched++; return new Response("", { status: 200 }); } };
    expect(await verifySnsRequest(message({ TopicArn: "arn:aws:sns:x:0:other" }), TOPIC, options)).toEqual({ ok: false, reason: "unauthorized" });
    expect(await verifySnsRequest(message({ SigningCertURL: "https://evil.example/cert.pem" }), TOPIC, options)).toEqual({ ok: false, reason: "unauthorized" });
    expect(fetched).toBe(0);
  });

  it("asks for a retry when the certificate cannot be fetched, and refuses a bad one", async () => {
    expect(await verifySnsRequest(message(), TOPIC, { fetch: async () => new Response("", { status: 503 }) })).toEqual({ ok: false, reason: "unavailable" });
    expect(await verifySnsRequest(message(), TOPIC, { fetch: async () => new Response("not a certificate") })).toEqual({ ok: false, reason: "unauthorized" });
    expect(await verifySnsRequest("{}", TOPIC)).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("readBkashNotification", () => {
  it("reads our reference and the status, nothing else", () => {
    expect(readBkashNotification('{"merchantInvoiceNumber":"pay_1","transactionStatus":"Completed","amount":"999"}')).toEqual({ merchantRef: "pay_1", status: "Completed" });
    expect(readBkashNotification("oops")).toEqual({ merchantRef: null, status: "UNKNOWN" });
  });
});
