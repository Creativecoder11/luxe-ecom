/**
 * SMS delivery receipts: authentication and status mapping. Pure.
 * Gateways differ, so the field names are configurable; unknown statuses are ignored, never guessed.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

function sameSecret(a: string, b: string): boolean {
  const digest = (v: string) => createHmac("sha256", "receipt-compare").update(v).digest();
  return timingSafeEqual(digest(a), digest(b));
}

export interface ReceiptCredentials {
  /** X-Webhook-Signature: hex HMAC-SHA256 of the raw body ("sha256=" prefix allowed). */
  signature: string | null;
  /** Bearer token, X-Webhook-Token, or the token query parameter for gateways that only take a URL. */
  token: string | null;
}

/** A given signature must match; the shared token is accepted only when no signature was sent. */
export function receiptAuthentic(rawBody: string, credentials: ReceiptCredentials, secret: string): boolean {
  if (credentials.signature !== null) {
    const given = credentials.signature.replace(/^sha256=/i, "").toLowerCase();
    return sameSecret(given, createHmac("sha256", secret).update(rawBody).digest("hex"));
  }
  return credentials.token !== null && sameSecret(credentials.token, secret);
}

const DELIVERED = new Set(["delivered", "delivrd", "dlvrd", "success_delivered"]);
const FAILED = new Set(["failed", "undelivered", "undeliv", "undelivrd", "rejected", "rejectd", "expired", "deleted", "blocked", "invalid"]);

export function receiptOutcome(rawStatus: string): "DELIVERED" | "FAILED" | null {
  const s = rawStatus.trim().toLowerCase();
  if (DELIVERED.has(s)) return "DELIVERED";
  return FAILED.has(s) ? "FAILED" : null;
}

export interface Receipt {
  messageId: string;
  status: string;
}

/** Reads one receipt from a JSON or form body; null when the fields are missing or oversized. */
export function parseReceipt(rawBody: string, contentType: string | null, fields: { id: string; status: string }): Receipt | null {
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
  const read = (key: string) => {
    const v = values[key];
    const s = typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
    return s && s.length <= 200 ? s : null;
  };
  const messageId = read(fields.id);
  const status = read(fields.status);
  return messageId && status ? { messageId, status } : null;
}
