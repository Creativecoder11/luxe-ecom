/** Ticket reply templates (PRD §10). Pure and client-safe. */
import { slugify } from "@/lib/slug";

/** Event prefix in notification_templates: these rows are never sent, staff insert them into a reply. */
export const REPLY_TEMPLATE_PREFIX = "support.reply.";
export const REPLY_PLACEHOLDERS = ["customerName", "ticketNumber", "orderNumber", "storeName"] as const;
export const MAX_REPLY_TEMPLATES = 100;

const PLACEHOLDER = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

export function unknownReplyPlaceholders(body: string): string[] {
  return [...new Set([...body.matchAll(PLACEHOLDER)].map((m) => m[1]!))].filter((p) => !(REPLY_PLACEHOLDERS as readonly string[]).includes(p));
}

/** A value that is not known stays empty; the agent reads the text before sending it. */
export function fillReplyTemplate(body: string, values: Readonly<Partial<Record<(typeof REPLY_PLACEHOLDERS)[number], string | null>>>): string {
  return body.replace(PLACEHOLDER, (_m, key: string) => values[key as (typeof REPLY_PLACEHOLDERS)[number]] ?? "").replace(/[ \t]{2,}/g, " ").trim();
}

export function replyTemplateEvent(title: string): string | null {
  const slug = slugify(title).slice(0, 60);
  return slug ? `${REPLY_TEMPLATE_PREFIX}${slug}` : null;
}
