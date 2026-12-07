/**
 * Meta Graph API client: one text reply and one connection check, for Messenger and WhatsApp.
 * Implemented from public knowledge of the platform, NOT verified live: no approved app was available.
 * Callers (src/modules/channels) also require the module flag and a SANDBOX/ACTIVE integration row.
 */
import { integrationsEnabled, readPath, requestJson, type ConnectionCheck, type FetchLike } from "../messaging-http";
import type { MetaAccounts, MetaChannel } from "./webhook";

export interface MetaConfig {
  appSecret: string;
  verifyToken: string;
  accounts: MetaAccounts;
  pageToken: string | null;
  whatsappToken: string | null;
  graphVersion: string;
}

export const META_CREDENTIAL_ENV = "META_APP_SECRET";
export const META_CHANNEL_ENV: Readonly<Record<MetaChannel, readonly string[]>> = {
  messenger: ["META_PAGE_ID", "META_PAGE_ACCESS_TOKEN"],
  whatsapp: ["META_WHATSAPP_PHONE_NUMBER_ID", "META_ACCESS_TOKEN"],
};

/** Credentials from the environment, or null while anything needed is missing or integrations are off. */
export function metaConfig(): MetaConfig | null {
  const e = process.env;
  if (!integrationsEnabled() || !e.META_APP_SECRET || !e.META_VERIFY_TOKEN) return null;
  const messenger = !!e.META_PAGE_ID && !!e.META_PAGE_ACCESS_TOKEN;
  const whatsapp = !!e.META_WHATSAPP_PHONE_NUMBER_ID && !!e.META_ACCESS_TOKEN;
  if (!messenger && !whatsapp) return null;
  return {
    appSecret: e.META_APP_SECRET,
    verifyToken: e.META_VERIFY_TOKEN,
    accounts: { pageId: messenger ? e.META_PAGE_ID! : null, phoneNumberId: whatsapp ? e.META_WHATSAPP_PHONE_NUMBER_ID! : null },
    pageToken: messenger ? e.META_PAGE_ACCESS_TOKEN! : null,
    whatsappToken: whatsapp ? e.META_ACCESS_TOKEN! : null,
    graphVersion: /^v\d{1,2}\.\d$/.test(e.META_GRAPH_VERSION ?? "") ? e.META_GRAPH_VERSION! : "v23.0",
  };
}

/** Account id and token of one channel, or null when that channel has no credentials. */
function channelAccess(config: MetaConfig, channel: MetaChannel) {
  const id = channel === "messenger" ? config.accounts.pageId : config.accounts.phoneNumberId;
  const token = channel === "messenger" ? config.pageToken : config.whatsappToken;
  return id && token ? { id, token, base: `https://graph.facebook.com/${config.graphVersion}/${encodeURIComponent(id)}` } : null;
}

export function metaChannelConfigured(config: MetaConfig, channel: MetaChannel): boolean {
  return channelAccess(config, channel) !== null;
}

export type MetaSendResult = { ok: true; messageId: string } | { ok: false; reason: "UNCONFIGURED" | "FAILED"; detail: string };

/** Sends one text reply. `ok` only with Meta's own message id. */
export function sendMetaText(config: MetaConfig, channel: MetaChannel, recipientId: string, body: string, fetchImpl?: FetchLike): Promise<MetaSendResult> {
  const payload =
    channel === "messenger"
      ? { recipient: { id: recipientId }, messaging_type: "RESPONSE", message: { text: body } }
      : { messaging_product: "whatsapp", recipient_type: "individual", to: recipientId, type: "text", text: { body } };
  return postMessage(config, channel, recipientId, payload, fetchImpl);
}

/** Sends one WhatsApp template Meta approved (the only message allowed after 24 hours). */
export function sendWhatsAppTemplate(config: MetaConfig, recipientId: string, template: { name: string; language: string; params: readonly string[] }, fetchImpl?: FetchLike): Promise<MetaSendResult> {
  const components = template.params.length ? [{ type: "body", parameters: template.params.map((text) => ({ type: "text", text })) }] : undefined;
  const payload = { messaging_product: "whatsapp", recipient_type: "individual", to: recipientId, type: "template", template: { name: template.name, language: { code: template.language }, ...(components ? { components } : {}) } };
  return postMessage(config, "whatsapp", recipientId, payload, fetchImpl);
}

async function postMessage(config: MetaConfig, channel: MetaChannel, recipientId: string, payload: object, fetchImpl?: FetchLike): Promise<MetaSendResult> {
  const access = channelAccess(config, channel);
  if (!access) return { ok: false, reason: "UNCONFIGURED", detail: `Set ${META_CHANNEL_ENV[channel].join(" and ")}.` };
  const result = await requestJson(
    `${access.base}/messages`,
    { method: "POST", headers: { Authorization: `Bearer ${access.token}`, "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    { provider: "meta", fetchImpl, secrets: [access.token, recipientId] },
  );
  if (!result.ok) return { ok: false, reason: "FAILED", detail: result.error };
  const messageId = readPath(result.body, channel === "messenger" ? "message_id" : "messages.0.id");
  return messageId ? { ok: true, messageId } : { ok: false, reason: "FAILED", detail: "Meta answered without a message id." };
}

/** Reads each configured account's own id. Sends nothing. */
export async function checkMetaConnection(fetchImpl?: FetchLike): Promise<ConnectionCheck> {
  const config = metaConfig();
  if (!config) return { ok: false, reason: "UNCONFIGURED", detail: "Set META_APP_SECRET, META_VERIFY_TOKEN, one channel's id and token, and INTEGRATIONS_ENABLED=true." };
  for (const channel of ["messenger", "whatsapp"] as const) {
    const access = channelAccess(config, channel);
    if (!access) continue;
    const result = await requestJson(`${access.base}?fields=id`, { method: "GET", headers: { Authorization: `Bearer ${access.token}` } }, { provider: "meta", fetchImpl, secrets: [access.token] });
    if (!result.ok) return { ok: false, reason: "FAILED", detail: `${channel === "messenger" ? "Messenger" : "WhatsApp"}: ${result.error}` };
    if (readPath(result.body, "id") !== access.id) return { ok: false, reason: "FAILED", detail: "Meta answered for a different account." };
  }
  return { ok: true };
}
