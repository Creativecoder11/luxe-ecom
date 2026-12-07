/**
 * Notification templates (WP6.3). English transactional defaults live here; staff edits are stored
 * in notification_templates and win over the default. The `locale` column leaves room for Bangla.
 * Pure and client-safe (used by the template editor's preview).
 */

export type MessageEventKey = "order.placed" | "order.confirmed" | "order.shipped" | "order.delivered" | "shipment.exception" | "return.status_changed" | "payment.received" | "payment.refunded";

/** Languages a template can be written in. A missing translation falls back to English. */
export const MESSAGE_LOCALES = ["en", "bn"] as const;
export type MessageLocale = (typeof MESSAGE_LOCALES)[number];
export const MESSAGE_LOCALE_LABEL: Record<MessageLocale, string> = { en: "English", bn: "বাংলা (Bangla)" };
export const isMessageLocale = (v: unknown): v is MessageLocale => (MESSAGE_LOCALES as readonly unknown[]).includes(v);

export type Channel = "SMS" | "EMAIL";

export const MESSAGE_EVENTS: readonly { key: MessageEventKey; label: string; placeholders: readonly string[] }[] = [
  { key: "order.placed", label: "Order placed", placeholders: ["storeName", "customerName", "orderNumber", "orderTotal"] },
  { key: "order.confirmed", label: "Order confirmed", placeholders: ["storeName", "customerName", "orderNumber", "orderTotal"] },
  { key: "order.shipped", label: "Order shipped", placeholders: ["storeName", "customerName", "orderNumber", "courierName", "trackingCode", "codAmount"] },
  { key: "order.delivered", label: "Order delivered", placeholders: ["storeName", "customerName", "orderNumber"] },
  { key: "shipment.exception", label: "Delivery problem", placeholders: ["storeName", "customerName", "orderNumber", "courierName", "trackingCode", "shipmentStatus"] },
  { key: "return.status_changed", label: "Return update", placeholders: ["storeName", "customerName", "orderNumber", "returnNumber", "returnStatus"] },
  { key: "payment.received", label: "Payment received", placeholders: ["storeName", "customerName", "orderNumber", "paymentAmount"] },
  { key: "payment.refunded", label: "Refund paid", placeholders: ["storeName", "customerName", "orderNumber", "paymentAmount"] },
];

export interface TemplateContent {
  subject: string | null;
  body: string;
}

export const DEFAULT_TEMPLATES: Readonly<Record<MessageEventKey, Record<Channel, TemplateContent>>> = {
  "order.placed": {
    SMS: { subject: null, body: "{{storeName}}: Thank you {{customerName}}! Order {{orderNumber}} ({{orderTotal}}) is received. We will call to confirm it." },
    EMAIL: { subject: "Your order {{orderNumber}} is received", body: "Hi {{customerName}},\n\nThank you for your order {{orderNumber}} ({{orderTotal}}). We will contact you to confirm it before we pack it.\n\n{{storeName}}" },
  },
  "order.confirmed": {
    SMS: { subject: null, body: "{{storeName}}: Order {{orderNumber}} is confirmed. We will let you know when it ships." },
    EMAIL: { subject: "Order {{orderNumber}} is confirmed", body: "Hi {{customerName}},\n\nYour order {{orderNumber}} ({{orderTotal}}) is confirmed. We will let you know when it is with the courier.\n\n{{storeName}}" },
  },
  "order.shipped": {
    SMS: { subject: null, body: "{{storeName}}: Order {{orderNumber}} is with {{courierName}}, tracking {{trackingCode}}. Please keep {{codAmount}} ready for the rider." },
    EMAIL: { subject: "Order {{orderNumber}} has shipped", body: "Hi {{customerName}},\n\nYour order {{orderNumber}} is with {{courierName}}. Tracking code: {{trackingCode}}.\nAmount to pay on delivery: {{codAmount}}.\n\n{{storeName}}" },
  },
  "order.delivered": {
    SMS: { subject: null, body: "{{storeName}}: Order {{orderNumber}} is delivered. Thank you for shopping with us!" },
    EMAIL: { subject: "Order {{orderNumber}} is delivered", body: "Hi {{customerName}},\n\nYour order {{orderNumber}} has been delivered. Thank you for shopping with us!\n\n{{storeName}}" },
  },
  "shipment.exception": {
    SMS: { subject: null, body: "{{storeName}}: There is a delay with order {{orderNumber}} ({{shipmentStatus}}). We are checking with {{courierName}} and will contact you." },
    EMAIL: { subject: "An update about order {{orderNumber}}", body: "Hi {{customerName}},\n\nThe courier reported a problem with order {{orderNumber}}: {{shipmentStatus}} (tracking {{trackingCode}}). We are checking with {{courierName}} and will contact you soon.\n\n{{storeName}}" },
  },
  "return.status_changed": {
    SMS: { subject: null, body: "{{storeName}}: Your return {{returnNumber}} for order {{orderNumber}} is now: {{returnStatus}}." },
    EMAIL: { subject: "Return {{returnNumber}}: {{returnStatus}}", body: "Hi {{customerName}},\n\nYour return {{returnNumber}} for order {{orderNumber}} is now: {{returnStatus}}.\n\n{{storeName}}" },
  },
  "payment.received": {
    SMS: { subject: null, body: "{{storeName}}: We received {{paymentAmount}} for order {{orderNumber}}. Thank you!" },
    EMAIL: { subject: "Payment received for order {{orderNumber}}", body: "Hi {{customerName}},\n\nWe received {{paymentAmount}} for your order {{orderNumber}}. Thank you!\n\n{{storeName}}" },
  },
  "payment.refunded": {
    SMS: { subject: null, body: "{{storeName}}: We refunded {{paymentAmount}} for order {{orderNumber}}." },
    EMAIL: { subject: "Refund for order {{orderNumber}}", body: "Hi {{customerName}},\n\nWe refunded {{paymentAmount}} for your order {{orderNumber}}.\n\n{{storeName}}" },
  },
};

const PLACEHOLDER = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

export function placeholdersIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
}

/** Placeholders in the template that this event cannot fill (a typo would print literally). */
export function unknownPlaceholders(event: MessageEventKey, content: TemplateContent): string[] {
  const allowed = new Set(MESSAGE_EVENTS.find((e) => e.key === event)?.placeholders ?? []);
  return placeholdersIn(`${content.subject ?? ""} ${content.body}`).filter((p) => !allowed.has(p));
}

/** Fills placeholders. A missing value renders as an empty string, never as "{{name}}". */
export function renderTemplate(text: string, vars: Readonly<Record<string, string | null | undefined>>): string {
  return text.replace(PLACEHOLDER, (_m, key: string) => vars[key] ?? "").replace(/[ \t]{2,}/g, " ").trim();
}

/** SMS segments (GSM-7 160 / UCS-2 70 characters per segment) for the editor's hint. */
export function smsSegments(text: string): number {
  const unicode = /[^\x00-\x7F]/.test(text);
  const per = unicode ? 70 : 160;
  return Math.max(1, Math.ceil(text.length / per));
}

export function isMessageEvent(key: string): key is MessageEventKey {
  return MESSAGE_EVENTS.some((e) => e.key === key);
}
