/** Channel inbox rules (PRD §4 R2). Pure. */
import { normalizeBdMobile } from "@/lib/phone";

export type InboxChannel = "messenger" | "whatsapp";

export const CHANNEL_LABEL: Record<string, string> = { messenger: "Messenger", whatsapp: "WhatsApp" };

export function isInboxChannel(value: string): value is InboxChannel {
  return value === "messenger" || value === "whatsapp";
}

/**
 * Both platforms allow a free-form reply for 24 hours after the customer's last message. After that
 * WhatsApp accepts only templates Meta approved (below). Messenger message tags are not used.
 */
export const REPLY_WINDOW_MS = 24 * 3_600_000;

export function replyWindowEndsAt(lastInboundAt: Date | null): Date | null {
  return lastInboundAt ? new Date(lastInboundAt.getTime() + REPLY_WINDOW_MS) : null;
}

export function canReplyNow(lastInboundAt: Date | null, now = new Date()): boolean {
  const end = replyWindowEndsAt(lastInboundAt);
  return end !== null && now.getTime() < end.getTime();
}

/** Character limits of a text message on each platform. */
export const REPLY_MAX: Record<InboxChannel, number> = { messenger: 2000, whatsapp: 4096 };

export interface WhatsAppTemplate {
  name: string;
  language: string;
  /** Number of body placeholders: {{1}}, {{2}}… */
  params: number;
}

export const TEMPLATE_PARAM_MAX = 200;

/**
 * Reads META_WHATSAPP_TEMPLATES, e.g. "order_followup:en:2,callback:bn:1": the utility templates Meta approved
 * for this account. An entry that is not valid is left out, so a wrong one can never be sent.
 */
export function parseWhatsAppTemplates(raw: string | undefined): WhatsAppTemplate[] {
  const out: WhatsAppTemplate[] = [];
  for (const part of (raw ?? "").split(",")) {
    const m = /^\s*([a-z0-9_]{1,100}):([a-z]{2}(?:_[A-Z]{2})?):([0-5])\s*$/.exec(part);
    if (m && !out.some((t) => t.name === m[1] && t.language === m[2])) out.push({ name: m[1]!, language: m[2]!, params: Number(m[3]) });
  }
  return out;
}

export const templateKey = (t: Pick<WhatsAppTemplate, "name" | "language">) => `${t.name}:${t.language}`;

/** One value per placeholder, one line each (WhatsApp refuses line breaks and runs of spaces); null when the count is wrong. */
export function templateParams(template: WhatsAppTemplate, raw: string): string[] | null {
  const values = raw.split("\n").map((v) => v.replace(/\s+/g, " ").trim()).filter(Boolean);
  return values.length === template.params && values.every((v) => v.length <= TEMPLATE_PARAM_MAX) ? values : null;
}

/** A WhatsApp sender id is the phone number; a Messenger id says nothing about the phone. */
export function phoneFromSender(channel: string, externalId: string): string | null {
  if (channel !== "whatsapp") return null;
  const p = normalizeBdMobile(`+${externalId.replace(/^\+/, "")}`);
  return p.ok ? p.e164 : null;
}
