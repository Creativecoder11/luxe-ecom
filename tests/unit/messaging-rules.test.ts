import { describe, expect, it } from "vitest";
import { getEmailSender } from "@/integrations/email";
import { metaMessagingState } from "@/integrations/meta";
import { getSmsSender } from "@/integrations/sms";
import { consentAllows, maskRecipient, recipientFor } from "@/modules/messaging/consent";
import { messageIntentFor } from "@/modules/messaging/events";
import { DEFAULT_TEMPLATES, MESSAGE_EVENTS, placeholdersIn, renderTemplate, smsSegments, unknownPlaceholders } from "@/modules/messaging/templates";

describe("consent (D-048)", () => {
  it("sends transactional messages unless the customer opted out of that channel", () => {
    expect(consentAllows([], "SMS", "TRANSACTIONAL")).toBe(true);
    expect(consentAllows([{ channel: "SMS", purpose: "TRANSACTIONAL", granted: false }], "SMS", "TRANSACTIONAL")).toBe(false);
    expect(consentAllows([{ channel: "SMS", purpose: "TRANSACTIONAL", granted: false }], "EMAIL", "TRANSACTIONAL")).toBe(true);
  });
  it("requires an explicit opt-in for marketing", () => {
    expect(consentAllows([], "SMS", "MARKETING")).toBe(false);
    expect(consentAllows([{ channel: "SMS", purpose: "MARKETING", granted: false }], "SMS", "MARKETING")).toBe(false);
    expect(consentAllows([{ channel: "SMS", purpose: "MARKETING", granted: true }], "SMS", "MARKETING")).toBe(true);
  });
  it("keeps transactional and marketing consent separate", () => {
    expect(consentAllows([{ channel: "EMAIL", purpose: "TRANSACTIONAL", granted: true }], "EMAIL", "MARKETING")).toBe(false);
    expect(consentAllows([{ channel: "EMAIL", purpose: "MARKETING", granted: false }], "EMAIL", "TRANSACTIONAL")).toBe(true);
  });
});

describe("recipients", () => {
  it("accepts only valid Bangladeshi mobiles and email addresses", () => {
    expect(recipientFor("SMS", { phoneE164: "+8801712345678", email: null })).toBe("+8801712345678");
    expect(recipientFor("SMS", { phoneE164: "+8802123456", email: null })).toBeNull();
    expect(recipientFor("SMS", { phoneE164: null, email: null })).toBeNull();
    expect(recipientFor("EMAIL", { phoneE164: null, email: " Rahim@Example.com " })).toBe("rahim@example.com");
    expect(recipientFor("EMAIL", { phoneE164: null, email: "not-an-email" })).toBeNull();
  });
  it("masks recipients for logs and lists", () => {
    expect(maskRecipient("SMS", "+8801712345678")).toBe("+88017•••••678");
    expect(maskRecipient("EMAIL", "rahim@example.com")).toBe("r•••@example.com");
  });
});

describe("templates", () => {
  it("has English SMS and email defaults for every required event, using only known placeholders", () => {
    expect(MESSAGE_EVENTS.map((e) => e.key)).toEqual(["order.placed", "order.confirmed", "order.shipped", "order.delivered", "shipment.exception", "return.status_changed", "payment.received", "payment.refunded"]);
    for (const e of MESSAGE_EVENTS) {
      for (const ch of ["SMS", "EMAIL"] as const) {
        const t = DEFAULT_TEMPLATES[e.key][ch];
        expect(unknownPlaceholders(e.key, t), `${e.key} ${ch}`).toEqual([]);
        if (ch === "EMAIL") expect(t.subject).toBeTruthy();
        else expect(renderTemplate(t.body, Object.fromEntries(e.placeholders.map((p) => [p, "x".repeat(12)]))).length).toBeLessThanOrEqual(480);
      }
    }
  });
  it("renders placeholders and never prints a raw {{name}}", () => {
    expect(renderTemplate("Hi {{customerName}}, order {{ orderNumber }}.", { customerName: "Rahima", orderNumber: "ORD-1" })).toBe("Hi Rahima, order ORD-1.");
    expect(renderTemplate("Code {{trackingCode}} here", {})).toBe("Code here");
    expect(placeholdersIn("{{a}} {{b}} {{a}}")).toEqual(["a", "b"]);
  });
  it("rejects placeholders the event cannot fill", () => {
    expect(unknownPlaceholders("order.placed", { subject: null, body: "Track {{trackingCode}}" })).toEqual(["trackingCode"]);
  });
  it("counts SMS segments (Bangla uses the 70-character unicode segment)", () => {
    expect(smsSegments("a".repeat(160))).toBe(1);
    expect(smsSegments("a".repeat(161))).toBe(2);
    expect(smsSegments("অ".repeat(71))).toBe(2);
  });
});

describe("which events message the customer", () => {
  it("maps order, shipment and return events to messages", () => {
    expect(messageIntentFor("order.placed", { orderId: "o1" })?.event).toBe("order.placed");
    expect(messageIntentFor("order.status_changed", { orderId: "o1", to: "CONFIRMED" })?.event).toBe("order.confirmed");
    expect(messageIntentFor("order.status_changed", { orderId: "o1", to: "SHIPPED" })?.event).toBe("order.shipped");
    expect(messageIntentFor("order.status_changed", { orderId: "o1", to: "DELIVERED" })?.event).toBe("order.delivered");
    expect(messageIntentFor("shipment.status_changed", { orderId: "o1", to: "FAILED" })?.event).toBe("shipment.exception");
    expect(messageIntentFor("return.status_changed", { orderId: "o1", to: "APPROVED", number: "RET-1" })).toMatchObject({ event: "return.status_changed", extra: { returnNumber: "RET-1" } });
  });
  it("does not message twice for one change, or for internal steps", () => {
    expect(messageIntentFor("shipment.status_changed", { orderId: "o1", to: "BOOKED" })).toBeNull();
    expect(messageIntentFor("shipment.status_changed", { orderId: "o1", to: "DELIVERED" })).toBeNull();
    expect(messageIntentFor("order.status_changed", { orderId: "o1", to: "PACKED" })).toBeNull();
    expect(messageIntentFor("order.confirmed", { orderId: "o1" })).toBeNull(); // pre-Gate 6 event names
    expect(messageIntentFor("order.placed", {})).toBeNull();
  });
});

describe("messaging providers never claim delivery without credentials (MVP 11)", () => {
  it("SMS and email senders are unconfigured and report NOT_SENT", async () => {
    const sms = getSmsSender();
    const email = getEmailSender();
    expect(sms.isConfigured()).toBe(false);
    expect(email.isConfigured()).toBe(false);
    await expect(sms.send({ to: "+8801712345678", text: "x" })).resolves.toMatchObject({ status: "NOT_SENT", reason: "UNCONFIGURED" });
    await expect(email.send({ to: "a@example.com", subject: "s", text: "x" })).resolves.toMatchObject({ status: "NOT_SENT", reason: "UNCONFIGURED" });
  });
  it("Meta messaging is UNCONFIGURED", () => {
    expect(metaMessagingState().status).toBe("UNCONFIGURED");
  });
});
