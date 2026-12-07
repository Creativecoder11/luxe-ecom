/**
 * Meta webhook verification and inbound message parsing (Messenger and WhatsApp Cloud API). Pure.
 * Implemented from public knowledge of the platform, NOT verified live: no approved app was available.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type MetaChannel = "messenger" | "whatsapp";

/** Constant-time comparison of two strings of any length. */
export function safeEqual(a: string, b: string): boolean {
  const key = "meta-webhook-compare";
  return timingSafeEqual(createHmac("sha256", key).update(a).digest(), createHmac("sha256", key).update(b).digest());
}

/** X-Hub-Signature-256: "sha256=" + HMAC-SHA256 of the raw body with the app secret. */
export function verifyMetaSignature(rawBody: Uint8Array, header: string | null, appSecret: string): boolean {
  if (!header || !/^sha256=[0-9a-f]{64}$/i.test(header)) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(header.slice("sha256=".length), "hex"));
}

/** The challenge to echo for a valid subscription request, otherwise null. */
export function metaChallenge(params: URLSearchParams, verifyToken: string): string | null {
  const token = params.get("hub.verify_token");
  const challenge = params.get("hub.challenge");
  if (params.get("hub.mode") !== "subscribe" || !token || !challenge || challenge.length > 200) return null;
  return safeEqual(token, verifyToken) ? challenge : null;
}

export interface InboundMetaMessage {
  channel: MetaChannel;
  /** Sender: Messenger page-scoped id, or WhatsApp id (phone digits). */
  senderId: string;
  displayName: string | null;
  messageId: string;
  body: string;
  sentAt: Date;
}

/** Only events for our own page or phone number are accepted. */
export interface MetaAccounts {
  pageId: string | null;
  phoneNumberId: string | null;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const MAX_BODY = 4_000;

function at(ms: number): Date | null {
  const d = new Date(ms);
  return Number.isFinite(ms) && ms > 0 && !Number.isNaN(d.getTime()) ? d : null;
}

/** Text of a message we do not download (images, voice, location…): said honestly, never invented. */
function placeholder(kind: string): string {
  return `[${kind.replace(/[^a-z_ ]/gi, "").slice(0, 30) || "attachment"}: open it in Meta Business Suite]`;
}

function fromMessenger(entry: Obj): InboundMetaMessage[] {
  const out: InboundMetaMessage[] = [];
  for (const raw of list(entry.messaging)) {
    const e = obj(raw);
    const message = obj(e.message);
    const senderId = text(obj(e.sender).id);
    const messageId = text(message.mid);
    const sentAt = at(Number(e.timestamp));
    // Echoes are messages sent by the page itself (by us, or from Meta's own inbox).
    if (!senderId || !messageId || !sentAt || message.is_echo === true) continue;
    const attachment = text(obj(list(message.attachments)[0]).type);
    const body = text(message.text) ?? (attachment ? placeholder(attachment) : null);
    if (body) out.push({ channel: "messenger", senderId, displayName: null, messageId, body: body.slice(0, MAX_BODY), sentAt });
  }
  return out;
}

function fromWhatsApp(entry: Obj, phoneNumberId: string): InboundMetaMessage[] {
  const out: InboundMetaMessage[] = [];
  for (const rawChange of list(entry.changes)) {
    const value = obj(obj(rawChange).value);
    if (text(obj(value.metadata).phone_number_id) !== phoneNumberId) continue;
    const names = new Map(list(value.contacts).map((c) => [text(obj(c).wa_id), text(obj(obj(c).profile).name)]));
    for (const rawMessage of list(value.messages)) {
      const m = obj(rawMessage);
      const senderId = text(m.from);
      const messageId = text(m.id);
      const sentAt = at(Number(m.timestamp) * 1000);
      const type = text(m.type) ?? "message";
      if (!senderId || !messageId || !sentAt || type === "reaction") continue;
      const body = type === "text" ? text(obj(m.text).body) : placeholder(type);
      if (body) out.push({ channel: "whatsapp", senderId, displayName: names.get(senderId)?.slice(0, 120) ?? null, messageId, body: body.slice(0, MAX_BODY), sentAt });
    }
  }
  return out;
}

/** Customer messages in a verified webhook body; everything else (receipts, echoes, other pages) is ignored. */
export function parseMetaMessages(payload: unknown, accounts: MetaAccounts): InboundMetaMessage[] {
  const root = obj(payload);
  const out: InboundMetaMessage[] = [];
  for (const raw of list(root.entry)) {
    const entry = obj(raw);
    if (root.object === "page" && accounts.pageId && text(entry.id) === accounts.pageId) out.push(...fromMessenger(entry));
    if (root.object === "whatsapp_business_account" && accounts.phoneNumberId) out.push(...fromWhatsApp(entry, accounts.phoneNumberId));
  }
  return out;
}
