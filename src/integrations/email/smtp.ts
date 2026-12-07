/**
 * Email over SMTP submission (RFC 5321/6409) with TLS, no dependency.
 * Implemented from the standards, NOT verified against a live server: no account was available.
 * "Check connection" in Messages must succeed against the real server before it can be switched on.
 *
 * - Port 465 starts in TLS; any other port must offer STARTTLS. Nothing is sent in clear text: without TLS it fails.
 * - SENT only after the server accepted the message. The id is our own Message-ID, which the server keeps.
 */
import { randomUUID } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { redactProviderText, type ConnectionCheck } from "../messaging-http";
import type { EmailDeliveryResult, EmailMessage, EmailSender } from "./index";

export const SMTP_ADAPTER = "smtp";
const TIMEOUT_MS = 15_000;
const MAX_REPLY = 32_768;

export interface SmtpOptions {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
  isSwitchedOn: () => Promise<boolean>;
  /** Replaced in tests. */
  connect?: (host: string, port: number, secure: boolean) => Promise<SmtpConnection>;
}

export interface SmtpConnection {
  /** Sends a line (or nothing) and returns the complete reply. */
  command(line: string | null): Promise<{ code: number; text: string }>;
  startTls(host: string): Promise<void>;
  close(): void;
}

class SmtpError extends Error {}

/** "Name <a@b.c>" or "a@b.c" → the bare address; null when it is not one or could break the protocol. */
export function bareAddress(value: string): string | null {
  if (/[\r\n\0]/.test(value)) return null;
  const address = /<([^<>]+)>\s*$/.exec(value)?.[1] ?? value.trim();
  return /^[^\s<>@,;:"()[\]\\]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(address) && address.length <= 254 ? address : null;
}

/** Header values hold one line; anything beyond ASCII becomes RFC 2047 words of whole characters. */
export function encodeHeader(value: string): string {
  const line = value.replace(/[\r\n\0]+/g, " ").trim();
  if (/^[\x20-\x7e]*$/.test(line)) return line;
  const words: string[] = [];
  let chunk = "";
  for (const c of line) {
    if (Buffer.byteLength(chunk + c) > 45) {
      words.push(chunk);
      chunk = "";
    }
    chunk += c;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join("\r\n ");
}

function encodeFrom(from: string): string {
  const address = bareAddress(from)!;
  const name = /^(.*)<[^<>]+>\s*$/.exec(from)?.[1]?.trim().replace(/^"|"$/g, "");
  if (!name) return address;
  return /^[A-Za-z0-9 ._-]+$/.test(name) ? `${name} <${address}>` : `${encodeHeader(/^[\x20-\x7e]*$/.test(name) ? `"${name.replace(/["\\]/g, "")}"` : name)} <${address}>`;
}

/** Complete message, CRLF lines, base64 body (so no line can start with a dot). */
export function buildMimeMessage(input: { from: string; to: string; subject: string; text: string; html?: string; messageId: string; date: Date; boundary: string }): string {
  const body = (type: string, content: string) => `Content-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(content, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n")}\r\n`;
  const head = [`From: ${encodeFrom(input.from)}`, `To: ${input.to}`, `Subject: ${encodeHeader(input.subject)}`, `Message-ID: <${input.messageId}>`, `Date: ${input.date.toUTCString().replace("GMT", "+0000")}`, "MIME-Version: 1.0"].join("\r\n");
  if (!input.html) return `${head}\r\n${body("text/plain", input.text)}`;
  return `${head}\r\nContent-Type: multipart/alternative; boundary="${input.boundary}"\r\n\r\n--${input.boundary}\r\n${body("text/plain", input.text)}--${input.boundary}\r\n${body("text/html", input.html)}--${input.boundary}--\r\n`;
}

/** One socket with reply parsing. Replies may be split over packets or span several lines ("250-…"). */
async function openConnection(host: string, port: number, secure: boolean): Promise<SmtpConnection> {
  let socket: net.Socket = secure ? tls.connect({ host, port, servername: host, minVersion: "TLSv1.2" }) : net.connect({ host, port });
  let buffer = "";
  let waiting: { resolve: (r: { code: number; text: string }) => void; reject: (e: Error) => void } | null = null;
  let failure: Error | null = null;
  const fail = (error: Error) => {
    failure = error;
    waiting?.reject(error);
    waiting = null;
  };
  const read = () => {
    const end = /^\d{3}(?: .*)?\r?\n/m.exec(buffer);
    if (!end || !waiting) return;
    const text = buffer.slice(0, end.index + end[0].length);
    buffer = buffer.slice(end.index + end[0].length);
    const done = waiting;
    waiting = null;
    done.resolve({ code: Number(end[0].slice(0, 3)), text: text.trim() });
  };
  const attach = () => {
    socket.setTimeout(TIMEOUT_MS, () => {
      fail(new SmtpError(`No answer within ${TIMEOUT_MS / 1000} s`));
      socket.destroy();
    });
    socket.on("data", (data: Buffer) => {
      buffer += data.toString("utf8");
      if (buffer.length > MAX_REPLY) {
        fail(new SmtpError("The server answered too much."));
        socket.destroy();
      } else read();
    });
    socket.on("error", (error) => fail(error));
    socket.on("close", () => fail(failure ?? new SmtpError("The server closed the connection.")));
  };
  attach();
  return {
    command(line) {
      return new Promise((resolve, reject) => {
        if (failure) return reject(failure);
        waiting = { resolve, reject };
        if (line !== null) socket.write(`${line}\r\n`);
        read();
      });
    },
    async startTls(servername) {
      // Anything already received in clear text must not be read as if it came over TLS.
      if (buffer) throw new SmtpError("The server sent data before TLS started.");
      const plain = socket;
      plain.setTimeout(0);
      for (const name of ["data", "error", "close", "timeout"]) plain.removeAllListeners(name);
      await new Promise<void>((resolve, reject) => {
        const secured = tls.connect({ socket: plain, servername, minVersion: "TLSv1.2" }, resolve);
        secured.setTimeout(TIMEOUT_MS, () => secured.destroy(new SmtpError("TLS took too long.")));
        secured.once("error", reject);
        socket = secured;
      });
      socket.removeAllListeners("error");
      attach();
    },
    close() {
      socket.destroy();
    },
  };
}

export function createSmtpSender(options: SmtpOptions): EmailSender & { check(): Promise<ConnectionCheck> } {
  const connect = options.connect ?? openConnection;
  const secrets = [options.password, options.user, Buffer.from(options.password).toString("base64"), Buffer.from(`\0${options.user}\0${options.password}`).toString("base64")];

  const expect = async (c: SmtpConnection, line: string | null, ok: readonly number[], what: string) => {
    const reply = await c.command(line);
    if (!ok.includes(reply.code)) throw new SmtpError(`${what}: ${reply.code} ${redactProviderText(reply.text, secrets)}`);
    return reply;
  };

  /** Opens an authenticated, encrypted session and always closes it. */
  async function session<T>(work: (c: SmtpConnection) => Promise<T>): Promise<T> {
    const secure = options.port === 465;
    const c = await connect(options.host, options.port, secure);
    try {
      await expect(c, null, [220], "Greeting");
      let hello = await expect(c, "EHLO localhost", [250], "EHLO");
      if (!secure) {
        if (!/^250[ -]STARTTLS\b/im.test(hello.text)) throw new SmtpError("The server does not offer TLS.");
        await expect(c, "STARTTLS", [220], "STARTTLS");
        await c.startTls(options.host);
        hello = await expect(c, "EHLO localhost", [250], "EHLO");
      }
      if (/^250[ -]AUTH\b.*\bPLAIN\b/im.test(hello.text)) {
        await expect(c, `AUTH PLAIN ${Buffer.from(`\0${options.user}\0${options.password}`).toString("base64")}`, [235], "Sign-in");
      } else {
        await expect(c, "AUTH LOGIN", [334], "Sign-in");
        await expect(c, Buffer.from(options.user).toString("base64"), [334], "Sign-in");
        await expect(c, Buffer.from(options.password).toString("base64"), [235], "Sign-in");
      }
      return await work(c);
    } finally {
      c.close();
    }
  }

  const detail = (error: unknown) => redactProviderText(error instanceof Error ? error.message : String(error), secrets);

  return {
    provider: SMTP_ADAPTER,
    isConfigured: () => true,
    async send(message: EmailMessage): Promise<EmailDeliveryResult> {
      const fail = (text: string): EmailDeliveryResult => ({ status: "NOT_SENT", provider: SMTP_ADAPTER, reason: "FAILED", detail: text });
      if (!(await options.isSwitchedOn())) return { status: "NOT_SENT", provider: SMTP_ADAPTER, reason: "UNCONFIGURED" };
      const from = bareAddress(options.from);
      const to = bareAddress(message.to);
      if (!from || !to) return fail("The sender or recipient address is not valid.");
      const messageId = `${randomUUID()}@${from.split("@")[1]}`;
      const mime = buildMimeMessage({ from: options.from, to, subject: message.subject, text: message.text, html: message.html, messageId, date: new Date(), boundary: `b-${randomUUID()}` });
      try {
        await session(async (c) => {
          await expect(c, `MAIL FROM:<${from}>`, [250], "Sender");
          await expect(c, `RCPT TO:<${to}>`, [250, 251], "Recipient");
          await expect(c, "DATA", [354], "Message");
          // `command` ends the last line, so this is CRLF "." CRLF.
          await expect(c, `${mime.replace(/\r\n$/, "").replace(/^\./gm, "..")}\r\n.`, [250], "Message");
          await c.command("QUIT").catch(() => undefined);
        });
        return { status: "SENT", provider: SMTP_ADAPTER, providerMessageId: messageId };
      } catch (error) {
        return fail(detail(error));
      }
    },
    async check() {
      try {
        await session(async (c) => void (await c.command("QUIT").catch(() => undefined)));
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: "FAILED", detail: detail(error) };
      }
    },
  };
}
