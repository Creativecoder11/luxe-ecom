/**
 * SMS delivery port (WP6.4). Mirrors the email port: only a real provider response may report
 * SENT; an unconfigured sender always reports NOT_SENT / UNCONFIGURED, so no flow can claim an SMS
 * went out. Bangladeshi gateways (e.g. SSL Wireless, BulkSMSBD, Infobip) need a contract, a
 * BTRC-approved masking or non-masking sender ID and API credentials; none exist yet.
 */
import { integrationsEnabled, isHttpsUrl, type ConnectionCheck } from "../messaging-http";
import { messagingProviderSwitchedOn } from "../provider-gate";
import { createSmsGatewaySender, SMS_GATEWAY_ADAPTER } from "./http-gateway";

export interface SmsMessage {
  /** E.164, e.g. +8801712345678. */
  to: string;
  text: string;
}

export type SmsDeliveryResult =
  | { status: "SENT"; provider: string; providerMessageId: string }
  | { status: "NOT_SENT"; provider: string; reason: "UNCONFIGURED" | "FAILED"; detail?: string };

export interface SmsSender {
  readonly provider: string;
  /** Environment variables a real adapter will need (names only, for setup guidance). */
  readonly requiredEnv: readonly string[];
  isConfigured(): boolean;
  send(message: SmsMessage): Promise<SmsDeliveryResult>;
}

export const unconfiguredSmsSender: SmsSender = {
  provider: "none",
  requiredEnv: ["SMS_PROVIDER", "SMS_API_URL", "SMS_API_KEY", "SMS_SENDER_ID"],
  isConfigured: () => false,
  send: async () => ({ status: "NOT_SENT", provider: "none", reason: "UNCONFIGURED" }),
};

/** Name of the variable that holds the key (stored as messaging_providers.credentialRef). */
export const SMS_CREDENTIAL_ENV = "SMS_API_KEY";

/** The generic gateway when SMS_PROVIDER=http_gateway, its settings exist and integrations are enabled. */
function configuredSmsAdapter() {
  const e = process.env;
  if (!integrationsEnabled() || e.SMS_PROVIDER !== SMS_GATEWAY_ADAPTER || !isHttpsUrl(e.SMS_API_URL) || !e.SMS_API_KEY || !e.SMS_SENDER_ID) return null;
  return createSmsGatewaySender({
    url: e.SMS_API_URL,
    apiKey: e.SMS_API_KEY,
    senderId: e.SMS_SENDER_ID,
    checkUrl: e.SMS_CHECK_URL,
    checkPath: e.SMS_CHECK_PATH,
    bodyFormat: e.SMS_BODY_FORMAT === "form" ? "form" : "json",
    fields: { key: e.SMS_FIELD_KEY, sender: e.SMS_FIELD_SENDER, to: e.SMS_FIELD_TO, text: e.SMS_FIELD_TEXT },
    idPath: e.SMS_ID_PATH,
    okPath: e.SMS_OK_PATH,
    okValue: e.SMS_OK_VALUE,
    isSwitchedOn: () => messagingProviderSwitchedOn("SMS", SMS_GATEWAY_ADAPTER),
  });
}

/** `isConfigured()` covers the environment; `send` also needs the provider row to be SANDBOX or ACTIVE. */
export function getSmsSender(): SmsSender {
  return configuredSmsAdapter() ?? unconfiguredSmsSender;
}

/** One authenticated request that sends nothing. No call at all while unconfigured. */
export async function checkSmsConnection(): Promise<ConnectionCheck> {
  const adapter = configuredSmsAdapter();
  return adapter ? adapter.check() : { ok: false, reason: "UNCONFIGURED", detail: `Set ${unconfiguredSmsSender.requiredEnv.join(", ")} and INTEGRATIONS_ENABLED=true.` };
}
