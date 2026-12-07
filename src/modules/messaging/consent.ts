/**
 * Consent and recipient rules for messages (D-048, WP6.3). Pure.
 *
 * - TRANSACTIONAL (order and delivery updates): sent unless the customer opted out of that
 *   channel's transactional messages (a consent row with granted = false).
 * - MARKETING: opt-in only. No row, or granted = false, means no message.
 * Transactional and marketing consent never stand in for each other.
 */

export type ConsentChannel = "SMS" | "EMAIL" | "PHONE";
export type Purpose = "TRANSACTIONAL" | "MARKETING";

export interface ConsentRow {
  channel: ConsentChannel;
  purpose: Purpose;
  granted: boolean;
}

export function consentAllows(consents: readonly ConsentRow[], channel: "SMS" | "EMAIL", purpose: Purpose): boolean {
  const row = consents.find((c) => c.channel === channel && c.purpose === purpose);
  if (purpose === "MARKETING") return row?.granted === true;
  return row ? row.granted : true;
}

const BD_MOBILE_E164 = /^\+8801[3-9]\d{8}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** The address to use on a channel, or null when there is no usable one. */
export function recipientFor(channel: "SMS" | "EMAIL", contact: { phoneE164: string | null; email: string | null }): string | null {
  if (channel === "SMS") return contact.phoneE164 && BD_MOBILE_E164.test(contact.phoneE164) ? contact.phoneE164 : null;
  const email = contact.email?.trim().toLowerCase() ?? "";
  return EMAIL.test(email) ? email : null;
}

/** "+8801712345678" → "+88017•••••678"; "rahim@example.com" → "r•••@example.com". */
export function maskRecipient(channel: "SMS" | "EMAIL", value: string): string {
  if (channel === "SMS") return value.length > 9 ? `${value.slice(0, 6)}•••••${value.slice(-3)}` : "•••";
  const [user = "", domain = ""] = value.split("@");
  return `${user.slice(0, 1)}•••@${domain}`;
}
