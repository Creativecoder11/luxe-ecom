import net from "node:net";
import { describe, expect, it } from "vitest";
import { code128, code128Symbols, CODE128_PATTERNS } from "@/lib/code128";
import { bareAddress, buildMimeMessage, createSmtpSender, encodeHeader, type SmtpConnection } from "@/integrations/email/smtp";
import { getEmailSender } from "@/integrations/email";
import { sendWhatsAppTemplate, type MetaConfig } from "@/integrations/meta/client";
import { parseWhatsAppTemplates, templateParams } from "@/modules/channels/rules";
import { escalatedPriority, parseSlaHours, SLA_FIRST_RESPONSE_HOURS, slaDueAt } from "@/modules/crm/rules";
import { messageIntentFor } from "@/modules/messaging/events";
import { isOptOut, parseInboundSms } from "@/modules/messaging/inbound-rules";
import { DEFAULT_TEMPLATES, isMessageLocale, MESSAGE_EVENTS, unknownPlaceholders } from "@/modules/messaging/templates";
import { fillReplyTemplate, replyTemplateEvent, unknownReplyPlaceholders } from "@/modules/support/reply-template.rules";

describe("support SLA and escalation", () => {
  it("reads hours and keeps the defaults for anything not valid", () => {
    expect(parseSlaHours(undefined)).toEqual({ hours: SLA_FIRST_RESPONSE_HOURS, problem: null });
    expect(parseSlaHours("urgent=2, high=6").hours).toEqual({ URGENT: 2, HIGH: 6, NORMAL: 24, LOW: 72 });
    for (const bad of ["urgent", "urgent=0", "normal=721", "vip=1", "urgent=50", "low=1"]) {
      const r = parseSlaHours(bad);
      expect(r.hours, bad).toEqual(SLA_FIRST_RESPONSE_HOURS);
      expect(r.problem, bad).not.toBeNull();
    }
  });
  it("computes the due time from the hours in force", () => {
    const at = new Date("2026-11-30T00:00:00Z");
    expect(slaDueAt("HIGH", at).toISOString()).toBe("2026-11-30T08:00:00.000Z");
    expect(slaDueAt("HIGH", at, { URGENT: 1, HIGH: 2, NORMAL: 3, LOW: 4 }).toISOString()).toBe("2026-11-30T02:00:00.000Z");
  });
  it("raises the priority, never lowers it", () => {
    expect(["LOW", "NORMAL", "HIGH", "URGENT"].map((p) => escalatedPriority(p as "LOW"))).toEqual(["HIGH", "HIGH", "URGENT", "URGENT"]);
  });
});

describe("reply templates", () => {
  it("fills known values and leaves unknown ones empty", () => {
    expect(fillReplyTemplate("Hi {{customerName}}, about {{ orderNumber }}", { customerName: "Rahima", orderNumber: null })).toBe("Hi Rahima, about");
    expect(unknownReplyPlaceholders("{{customerName}} {{password}}")).toEqual(["password"]);
  });
  it("uses an event no message has, so nothing can send it", () => {
    const event = replyTemplateEvent("Delivery delay")!;
    expect(event).toBe("support.reply.delivery-delay");
    expect(MESSAGE_EVENTS.some((e) => e.key === event)).toBe(false);
    expect(messageIntentFor(event, { orderId: "o1" })).toBeNull();
  });
});

describe("payment messages", () => {
  it("turns payment events into messages with the amount", () => {
    expect(messageIntentFor("payment.received", { orderId: "o1", amountMinor: 50_000, currency: "BDT" })).toMatchObject({ event: "payment.received", orderId: "o1" });
    expect(messageIntentFor("payment.refunded", { orderId: "o1", amountMinor: 50_000 })!.extra!.paymentAmount).toContain("500");
    for (const bad of [0, -1, 1.5, "500", undefined]) expect(messageIntentFor("payment.received", { orderId: "o1", amountMinor: bad }), String(bad)).toBeNull();
  });
  it("has valid built-in texts for every message event", () => {
    for (const e of MESSAGE_EVENTS) for (const channel of ["SMS", "EMAIL"] as const) expect(unknownPlaceholders(e.key, DEFAULT_TEMPLATES[e.key][channel]), `${e.key} ${channel}`).toEqual([]);
  });
  it("knows its languages", () => {
    expect(isMessageLocale("bn")).toBe(true);
    expect(isMessageLocale("fr")).toBe(false);
  });
});

describe("inbound SMS opt-out", () => {
  it("accepts short stop messages only", () => {
    for (const text of ["STOP", " stop. ", "Stop sms", "please stop", "UNSUBSCRIBE", "cancel", "বন্ধ"]) expect(isOptOut(text), text).toBe(true);
    for (const text of ["cancel my order", "please stop by the shop tomorrow", "don't stop", "ok", "", "when does the offer end"]) expect(isOptOut(text), text).toBe(false);
  });
  it("reads JSON and form bodies and refuses anything else", () => {
    const fields = { id: "message_id", from: "from", text: "message" };
    const expected = { messageId: "m1", phoneE164: "+8801712345678", text: "STOP" };
    expect(parseInboundSms(JSON.stringify({ message_id: "m1", from: "8801712345678", message: "STOP" }), "application/json", fields)).toEqual(expected);
    expect(parseInboundSms("message_id=m1&from=01712345678&message=STOP", "application/x-www-form-urlencoded", fields)).toEqual(expected);
    for (const bad of ["[]", "x", JSON.stringify({ message_id: "m1", from: "12", message: "STOP" }), JSON.stringify({ from: "01712345678", message: "STOP" }), JSON.stringify({ message_id: {}, from: "01712345678", message: "STOP" })]) expect(parseInboundSms(bad, null, fields), bad).toBeNull();
  });
});

describe("Code 128 labels", () => {
  it("encodes with start, checksum and stop", () => {
    // The published example "PJJ123C" has checksum 54 with start A (103); start B (104) makes it 55.
    expect(code128Symbols("PJJ123C")).toEqual([104, 48, 42, 42, 17, 18, 19, 35, 55, 106]);
    expect(code128("A")!.width).toBe(11 * 3 + 13);
  });
  it("has the right symbol widths and refuses other letters", () => {
    CODE128_PATTERNS.forEach((p, i) => expect([...p].reduce((n, d) => n + Number(d), 0), String(i)).toBe(i === 106 ? 13 : 11));
    expect(new Set(CODE128_PATTERNS).size).toBe(107);
    for (const bad of ["", "ক", "a\n", "x".repeat(41)]) expect(code128(bad)).toBeNull();
  });
});

describe("SMTP email", () => {
  const options = { host: "smtp.example.com", port: 587, user: "mailer", password: "s3cret-pass", from: "Luxe <shop@example.com>", isSwitchedOn: async () => true };
  const script = (over: Record<string, string> = {}) => {
    const lines: string[] = [];
    let encrypted = false;
    const connection: SmtpConnection = {
      async command(line) {
        if (line !== null) lines.push(`${encrypted ? "tls" : "clear"} ${line}`);
        const key = line === null ? "greeting" : line.includes("\r\n") ? "body" : line.split(" ")[0]!;
        const text = over[key] ?? { greeting: "220 ready", EHLO: "250-hi\r\n250-STARTTLS\r\n250 AUTH PLAIN LOGIN", STARTTLS: "220 go", AUTH: "235 ok", MAIL: "250 ok", RCPT: "250 ok", DATA: "354 go", body: "250 queued", QUIT: "221 bye" }[key]!;
        return { code: Number(text.slice(0, 3)), text };
      },
      async startTls() {
        encrypted = true;
      },
      close() {},
    };
    return { lines, sender: createSmtpSender({ ...options, connect: async () => connection }) };
  };
  const message = { to: "customer@example.org", subject: "Order", text: "Hello" };

  it("signs in and sends only after TLS, and reports SENT when the server accepted", async () => {
    const { lines, sender } = script();
    expect(await sender.send(message)).toMatchObject({ status: "SENT", provider: "smtp" });
    expect(lines.filter((l) => l.startsWith("clear"))).toEqual(["clear EHLO localhost", "clear STARTTLS"]);
    expect(lines).toContain("tls RCPT TO:<customer@example.org>");
  });

  it("never sends without TLS", async () => {
    const { lines, sender } = script({ EHLO: "250 AUTH PLAIN" });
    expect(await sender.send(message)).toMatchObject({ status: "NOT_SENT", reason: "FAILED" });
    expect(lines).toEqual(["clear EHLO localhost"]);
  });

  it("reports a refusal without credentials or addresses in the text", async () => {
    const { sender } = script({ AUTH: "535 bad login mailer s3cret-pass" });
    const result = await sender.send(message);
    expect(result).toMatchObject({ status: "NOT_SENT", reason: "FAILED" });
    expect(JSON.stringify(result)).not.toContain("s3cret-pass");
    const refused = await script({ RCPT: "550 no such user customer@example.org" }).sender.send(message);
    expect(JSON.stringify(refused)).not.toContain("customer@example.org");
  });

  it("does nothing while the provider is switched off", async () => {
    let connected = false;
    const sender = createSmtpSender({ ...options, isSwitchedOn: async () => false, connect: async () => ((connected = true), script() as never) });
    expect(await sender.send(message)).toMatchObject({ status: "NOT_SENT", reason: "UNCONFIGURED" });
    expect(connected).toBe(false);
  });

  it("refuses addresses and headers that could inject commands", async () => {
    for (const bad of ["a@b.com\r\nRCPT TO:<x@y.com>", "a b@c.com", "a@b", "<a@b.com>x", "a@b.com>"]) expect(bareAddress(bad), bad).toBeNull();
    expect(encodeHeader("Hi\r\nBcc: x@y.com")).toBe("Hi Bcc: x@y.com");
    const mime = buildMimeMessage({ from: options.from, to: "a@b.com", subject: "অর্ডার", text: ".\r\nদোকান", html: "<p>x</p>", messageId: "1@example.com", date: new Date(0), boundary: "b" });
    expect(mime).toMatch(/^Subject: =\?UTF-8\?B\?/m);
    expect(/[^\x00-\x7f]/.test(mime)).toBe(false);
    expect(mime.split("\r\n").some((l) => l.startsWith("."))).toBe(false);
  });

  it("reads split and multi-line answers on a real (local) socket, and stops when TLS is not offered", async () => {
    const received: string[] = [];
    const server = net.createServer((socket) => {
      socket.write("220 loc");
      setTimeout(() => socket.write("al ready\r\n"), 10);
      socket.on("data", (d) => {
        received.push(d.toString());
        socket.write("250-local\r\n250 AUTH PLAIN\r\n");
      });
      socket.on("error", () => undefined);
    });
    const port = await new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port)));
    try {
      const result = await createSmtpSender({ ...options, host: "127.0.0.1", port }).check();
      expect(result).toMatchObject({ ok: false });
      expect(JSON.stringify(result)).toContain("does not offer TLS");
      expect(received.join("")).toBe("EHLO localhost\r\n");
    } finally {
      server.close();
    }
  });

  it("stays unconfigured without every variable and INTEGRATIONS_ENABLED", () => {
    const keys = ["EMAIL_PROVIDER", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM", "INTEGRATIONS_ENABLED"] as const;
    const before = keys.map((k) => process.env[k]);
    try {
      Object.assign(process.env, { EMAIL_PROVIDER: "smtp", SMTP_HOST: "smtp.example.com", SMTP_PORT: "587", SMTP_USER: "u", SMTP_PASSWORD: "p", EMAIL_FROM: "a@example.com", INTEGRATIONS_ENABLED: "false" });
      expect(getEmailSender().isConfigured()).toBe(false);
      process.env.INTEGRATIONS_ENABLED = "true";
      expect(getEmailSender().provider).toBe("smtp");
      for (const host of ["localhost", "127.0.0.1", "mail.internal", "169.254.169.254", "a"]) {
        process.env.SMTP_HOST = host;
        expect(getEmailSender().isConfigured(), host).toBe(false);
      }
      process.env.SMTP_HOST = "smtp.example.com";
      process.env.SMTP_PORT = "25";
      expect(getEmailSender().isConfigured()).toBe(false);
    } finally {
      keys.forEach((k, i) => (before[i] === undefined ? delete process.env[k] : (process.env[k] = before[i])));
    }
  });
});

describe("WhatsApp templates", () => {
  it("accepts only well-formed entries", () => {
    expect(parseWhatsAppTemplates("order_followup:en:2, callback:bn:0,Bad Name:en:1,x:english:1,y:en:9,callback:bn:1")).toEqual([{ name: "order_followup", language: "en", params: 2 }, { name: "callback", language: "bn", params: 0 }]);
    expect(parseWhatsAppTemplates(undefined)).toEqual([]);
  });
  it("needs exactly one value per placeholder", () => {
    const t = { name: "a", language: "en", params: 2 };
    expect(templateParams(t, "Rahima \n ORD-1  ok\n")).toEqual(["Rahima", "ORD-1 ok"]);
    expect(templateParams(t, "one")).toBeNull();
    expect(templateParams(t, `a\n${"x".repeat(201)}`)).toBeNull();
  });
  const config: MetaConfig = { appSecret: "s", verifyToken: "v", accounts: { pageId: null, phoneNumberId: "123" }, pageToken: null, whatsappToken: "token-token", graphVersion: "v23.0" };
  it("sends the template payload and needs Meta's message id", async () => {
    let body: unknown;
    const ok = await sendWhatsAppTemplate(config, "8801712345678", { name: "a", language: "en", params: ["x"] }, async (_url, init) => ((body = JSON.parse(String(init.body))), Response.json({ messages: [{ id: "wamid.1" }] })));
    expect(ok).toEqual({ ok: true, messageId: "wamid.1" });
    expect(body).toMatchObject({ type: "template", template: { name: "a", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "x" }] }] } });
    expect(await sendWhatsAppTemplate(config, "880", { name: "a", language: "en", params: [] }, async () => Response.json({}))).toMatchObject({ ok: false, reason: "FAILED" });
  });
  it("makes no request without credentials", async () => {
    let called = false;
    const result = await sendWhatsAppTemplate({ ...config, whatsappToken: null }, "880", { name: "a", language: "en", params: [] }, async () => ((called = true), Response.json({})));
    expect(result).toMatchObject({ ok: false, reason: "UNCONFIGURED" });
    expect(called).toBe(false);
  });
});
