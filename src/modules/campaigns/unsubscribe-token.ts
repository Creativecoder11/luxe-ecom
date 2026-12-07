/**
 * Signed unsubscribe links: `<customerId>.<S|E>.<signature>`. The signature is an HMAC with AUTH_SECRET,
 * so a link cannot be forged or changed to another customer or channel. It does not expire: an
 * opt-out must keep working. Pure.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type UnsubscribeChannel = "SMS" | "EMAIL";
const CODE: Record<UnsubscribeChannel, string> = { SMS: "S", EMAIL: "E" };

function signature(customerId: string, code: string, secret: string): string {
  return createHmac("sha256", secret).update(`unsubscribe:v1:${customerId}:${code}`).digest().subarray(0, 16).toString("base64url");
}

export function createUnsubscribeToken(customerId: string, channel: UnsubscribeChannel, secret: string): string {
  return `${customerId}.${CODE[channel]}.${signature(customerId, CODE[channel], secret)}`;
}

export function readUnsubscribeToken(token: string, secret: string): { customerId: string; channel: UnsubscribeChannel } | null {
  const match = /^([A-Za-z0-9_-]{8,40})\.([SE])\.([A-Za-z0-9_-]{22})$/.exec(token);
  if (!match) return null;
  const [, customerId = "", code = "", given = ""] = match;
  const expected = Buffer.from(signature(customerId, code, secret));
  const actual = Buffer.from(given);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  return { customerId, channel: code === "S" ? "SMS" : "EMAIL" };
}
