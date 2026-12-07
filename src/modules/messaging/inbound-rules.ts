/** Inbound SMS: opt-out keywords (FR-MSG-02). Pure. Only opting out is read from a text; opting in is never assumed. */
import { normalizeBdMobile } from "@/lib/phone";

const STOP_WORDS = new Set(["stop", "stopall", "unsubscribe", "unsub", "বন্ধ", "স্টপ"]);
/** Opt-out only as the whole message: "cancel my order" is about the order. */
const ONLY_WORDS = new Set(["cancel", "end", "quit", "off"]);
/** A reply is an opt-out only when it is short: "please stop by the shop tomorrow" is not. */
const MAX_WORDS = 3;

export function isOptOut(text: string): boolean {
  const words = text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > MAX_WORDS) return false;
  if (words.length === 1 && ONLY_WORDS.has(words[0]!)) return true;
  return STOP_WORDS.has(words[0]!) || (words.length === 2 && words[0] === "please" && STOP_WORDS.has(words[1]!));
}

export interface InboundSms {
  messageId: string;
  phoneE164: string;
  text: string;
}

/** Reads one inbound message from a JSON or form body; null when a field is missing, oversized or not a Bangladesh mobile. */
export function parseInboundSms(rawBody: string, contentType: string | null, fields: { id: string; from: string; text: string }): InboundSms | null {
  let values: Record<string, unknown>;
  if (contentType?.toLowerCase().includes("application/x-www-form-urlencoded")) values = Object.fromEntries(new URLSearchParams(rawBody));
  else {
    try {
      const parsed: unknown = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      values = parsed as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  const read = (key: string, max: number) => {
    const v = values[key];
    const s = typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
    return s && s.length <= max ? s : null;
  };
  const messageId = read(fields.id, 200);
  const from = read(fields.from, 30);
  const text = read(fields.text, 2000);
  if (!messageId || !from || !text) return null;
  const phone = normalizeBdMobile(from.startsWith("880") ? `+${from}` : from);
  return phone.ok ? { messageId, phoneE164: phone.e164, text } : null;
}
