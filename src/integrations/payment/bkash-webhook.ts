/**
 * bKash instant payment notifications. Implemented from public documentation, NOT verified against a live
 * notification.
 *
 * bKash documents that notifications are Amazon SNS HTTP messages (SubscriptionConfirmation, then
 * Notification for successful payments) and that each one is signed, but not how to check the signature:
 *   https://developer.bka.sh/page/instant-payment-notification
 * The check follows the Amazon SNS documentation:
 *   https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message-verify-message-signature.html
 *   https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html
 *
 * Nothing in a message is used before its signature is verified, except what is needed to verify it. The
 * certificate comes only from an Amazon SNS host. A SubscribeURL is never opened here. Amounts are not read.
 * Not certain: bKash says `Message` is a JSON string but prints it as an object in its samples. An SNS
 * signature covers a string only, so an object is refused. CERT_NAMES lists the known SNS signing names.
 */
import { createVerify, X509Certificate, type KeyObject } from "node:crypto";
import { textField, type FetchLike } from "../config";
import { secretsMatch } from "../secure-compare";

export const BKASH_SNS_TOPIC_ENV = "BKASH_SNS_TOPIC_ARN";

const CERT_TIMEOUT_MS = 5_000;
const CERT_MAX_CHARS = 20_000;
const CERT_TTL_MS = 24 * 60 * 60 * 1000;
const CERT_CACHE_SIZE = 8;

export const SNS_MESSAGE_TYPES = ["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"] as const;
export type SnsMessageType = (typeof SNS_MESSAGE_TYPES)[number];

export interface SnsMessage {
  type: SnsMessageType;
  messageId: string;
  topicArn: string;
  message: string;
  timestamp: string;
  signatureVersion: "1" | "2";
  signature: string;
  signingCertUrl: string;
  subject: string | null;
  token: string | null;
  subscribeUrl: string | null;
}

/** Values exactly as sent: trimming would break the signature. */
function exact(value: unknown, key: string): string | null {
  const found = value !== null && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
  return typeof found === "string" && found !== "" ? found : null;
}

/** The SNS envelope, or null when it is not one. Says nothing about who sent it. */
export function parseSnsMessage(rawBody: string): SnsMessage | null {
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const type = SNS_MESSAGE_TYPES.find((t) => t === exact(body, "Type"));
  const messageId = exact(body, "MessageId");
  const topicArn = exact(body, "TopicArn");
  const message = exact(body, "Message");
  const timestamp = exact(body, "Timestamp");
  const version = exact(body, "SignatureVersion");
  const signature = exact(body, "Signature");
  const signingCertUrl = exact(body, "SigningCertURL");
  if (!type || !messageId || !topicArn || !message || !timestamp || !signature || !signingCertUrl) return null;
  if (version !== "1" && version !== "2") return null;
  if (!/^[A-Za-z0-9-]{8,80}$/.test(messageId)) return null;
  const token = exact(body, "Token");
  const subscribeUrl = exact(body, "SubscribeURL");
  if (type !== "Notification" && (!token || !subscribeUrl)) return null;
  return { type, messageId, topicArn, message, timestamp, signatureVersion: version, signature, signingCertUrl, subject: exact(body, "Subject"), token, subscribeUrl };
}

/** Key, newline, value, newline; keys in byte order; Subject only when present. */
export function snsStringToSign(m: SnsMessage): string {
  const fields: [string, string | null][] =
    m.type === "Notification"
      ? [["Message", m.message], ["MessageId", m.messageId], ["Subject", m.subject], ["Timestamp", m.timestamp], ["TopicArn", m.topicArn], ["Type", m.type]]
      : [["Message", m.message], ["MessageId", m.messageId], ["SubscribeURL", m.subscribeUrl], ["Timestamp", m.timestamp], ["Token", m.token], ["TopicArn", m.topicArn], ["Type", m.type]];
  return fields.flatMap(([key, value]) => (value === null ? [] : [`${key}\n${value}\n`])).join("");
}

export function verifySnsSignature(m: SnsMessage, publicKey: KeyObject): boolean {
  // Version 1 is SHA1withRSA, version 2 is SHA256withRSA.
  if (publicKey.asymmetricKeyType !== "rsa") return false;
  try {
    return createVerify(m.signatureVersion === "1" ? "RSA-SHA1" : "RSA-SHA256").update(snsStringToSign(m), "utf8").verify(publicKey, m.signature, "base64");
  } catch {
    return false;
  }
}

const SNS_HOST = /^sns\.[a-z]{2}(?:-[a-z]+)+-\d{1,2}\.amazonaws\.com$/;

function snsUrl(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  // `host` includes a non-default port, so any port fails the pattern.
  return url.protocol === "https:" && !url.username && !url.password && !url.hash && SNS_HOST.test(url.host) ? url : null;
}

/** The certificate address to fetch, or null when it is not an Amazon SNS .pem file. */
export function allowedSigningCertUrl(value: string): string | null {
  const url = snsUrl(value);
  return url && !url.search && /^\/[A-Za-z0-9_-]+\.pem$/.test(url.pathname) ? url.href : null;
}

/** A confirmation link staff may open themselves: an SNS host, this action and this topic. */
export function allowedSubscribeUrl(value: string | null, topicArn: string): string | null {
  const url = value ? snsUrl(value) : null;
  return url && url.pathname === "/" && url.searchParams.get("Action") === "ConfirmSubscription" && url.searchParams.get("TopicArn") === topicArn ? url.href : null;
}

/** Signing certificate names: the global one, and the per-region ones of newer regions. */
const CERT_NAMES = /^CN=(?:sns\.amazonaws\.com|sns(?:-signing)?\.[a-z0-9-]+\.amazonaws\.com)$/m;

/** The RSA key of a certificate that is valid now and issued for Amazon SNS. The TLS connection vouches for its origin. */
export function readSigningCert(pem: string, now: Date): { key: KeyObject; validTo: number } | null {
  try {
    const cert = new X509Certificate(pem);
    const from = Date.parse(cert.validFrom);
    const to = Date.parse(cert.validTo);
    if (!(from <= now.getTime() && now.getTime() <= to) || !CERT_NAMES.test(cert.subject)) return null;
    return cert.publicKey.asymmetricKeyType === "rsa" ? { key: cert.publicKey, validTo: to } : null;
  } catch {
    return null;
  }
}

const certs = new Map<string, { key: KeyObject; expiresAt: number }>();

type CertResult = { ok: true; key: KeyObject } | { ok: false; retry: boolean };

/** `retry`: the certificate could not be fetched now, which says nothing about the message. */
async function signingKey(url: string, now: Date, fetchImpl: FetchLike | undefined): Promise<CertResult> {
  const cached = fetchImpl ? undefined : certs.get(url);
  if (cached && cached.expiresAt > now.getTime()) return { ok: true, key: cached.key };
  let text: string;
  try {
    const response = await (fetchImpl ?? fetch)(url, { method: "GET", signal: AbortSignal.timeout(CERT_TIMEOUT_MS), redirect: "error", cache: "no-store" });
    if (!response.ok) return { ok: false, retry: response.status >= 500 || response.status === 429 };
    text = await response.text();
  } catch {
    return { ok: false, retry: true };
  }
  const cert = text.length <= CERT_MAX_CHARS ? readSigningCert(text, now) : null;
  if (!cert) return { ok: false, retry: false };
  if (!fetchImpl) {
    const oldest = certs.size >= CERT_CACHE_SIZE ? certs.keys().next().value : undefined;
    if (oldest !== undefined) certs.delete(oldest);
    certs.set(url, { key: cert.key, expiresAt: Math.min(cert.validTo, now.getTime() + CERT_TTL_MS) });
  }
  return { ok: true, key: cert.key };
}

export type SnsVerification = { ok: true; message: SnsMessage } | { ok: false; reason: "invalid" | "unauthorized" | "unavailable" };

/** Cheap checks first, so only a message that names our topic can cause a certificate request. */
export async function verifySnsRequest(rawBody: string, expectedTopicArn: string, options: { now?: Date; fetch?: FetchLike } = {}): Promise<SnsVerification> {
  const message = parseSnsMessage(rawBody);
  if (!message) return { ok: false, reason: "invalid" };
  if (!secretsMatch(message.topicArn, expectedTopicArn)) return { ok: false, reason: "unauthorized" };
  const url = allowedSigningCertUrl(message.signingCertUrl);
  if (!url) return { ok: false, reason: "unauthorized" };
  const key = await signingKey(url, options.now ?? new Date(), options.fetch);
  if (!key.ok) return { ok: false, reason: key.retry ? "unavailable" : "unauthorized" };
  return verifySnsSignature(message, key.key) ? { ok: true, message } : { ok: false, reason: "unauthorized" };
}

/** Our reference and the status text of a verified notification. No amount and no wallet number is read. */
export function readBkashNotification(message: string): { merchantRef: string | null; status: string } {
  let body: unknown = null;
  try {
    body = JSON.parse(message);
  } catch {
    // Not a payment notification; handled as one without a reference.
  }
  return { merchantRef: textField(body, "merchantInvoiceNumber"), status: textField(body, "transactionStatus") ?? "UNKNOWN" };
}
