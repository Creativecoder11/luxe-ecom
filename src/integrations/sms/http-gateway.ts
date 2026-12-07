/**
 * Generic HTTP SMS gateway for Bangladeshi providers. The URL, key, sender id and, where a provider
 * differs, the field names come from the environment.
 * Implemented from public knowledge of common gateways, NOT verified live: no account was available.
 * "Check connection" in Messages must succeed against the real gateway before it can be switched on.
 *
 * A message counts as SENT only when the gateway answers 2xx AND returns a message id (SMS_ID_PATH).
 */
import { isHttpsUrl, readPath, requestJson, type ConnectionCheck, type FetchLike } from "../messaging-http";
import type { SmsDeliveryResult, SmsMessage, SmsSender } from "./index";

export const SMS_GATEWAY_ADAPTER = "http_gateway";

export interface SmsGatewayOptions {
  url: string;
  apiKey: string;
  senderId: string;
  /** Balance or profile URL used by "Check connection"; without one the connection cannot be verified. */
  checkUrl?: string;
  bodyFormat?: "json" | "form";
  fields?: { key?: string; sender?: string; to?: string; text?: string };
  /** Where the message id is in the answer, e.g. "message_id" or "smsinfo.0.reference_id". */
  idPath?: string;
  /** Where a 2xx answer to a send reports success, and the value that means success (optional). */
  okPath?: string;
  okValue?: string;
  /** Field that is present only in a successful check answer, e.g. "balance": gateways often answer 200 to a bad key. */
  checkPath?: string;
  isSwitchedOn: () => Promise<boolean>;
  fetchImpl?: FetchLike;
}

export function createSmsGatewaySender(options: SmsGatewayOptions): SmsSender & { check(): Promise<ConnectionCheck> } {
  const f = {
    key: options.fields?.key || "api_key",
    sender: options.fields?.sender || "senderid",
    to: options.fields?.to || "number",
    text: options.fields?.text || "message",
  };
  const http = { provider: SMS_GATEWAY_ADAPTER, fetchImpl: options.fetchImpl, secrets: [options.apiKey] };
  const form = options.bodyFormat === "form";
  const post = (url: string, values: Record<string, string>) =>
    requestJson(
      url,
      {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json" },
        body: form ? new URLSearchParams(values).toString() : JSON.stringify(values),
      },
      http,
    );
  return {
    provider: SMS_GATEWAY_ADAPTER,
    requiredEnv: ["SMS_PROVIDER", "SMS_API_URL", "SMS_API_KEY", "SMS_SENDER_ID"],
    isConfigured: () => true,
    async send(message: SmsMessage): Promise<SmsDeliveryResult> {
      const fail = (detail: string): SmsDeliveryResult => ({ status: "NOT_SENT", provider: SMS_GATEWAY_ADAPTER, reason: "FAILED", detail });
      if (!(await options.isSwitchedOn())) return { status: "NOT_SENT", provider: SMS_GATEWAY_ADAPTER, reason: "UNCONFIGURED" };
      // Gateways expect 8801XXXXXXXXX without the plus sign.
      const result = await post(options.url, { [f.key]: options.apiKey, [f.sender]: options.senderId, [f.to]: message.to.replace(/^\+/, ""), [f.text]: message.text });
      if (!result.ok) return fail(result.error);
      if (options.okPath && readPath(result.body, options.okPath) !== (options.okValue ?? "SUCCESS")) return fail("The gateway refused the message.");
      const id = readPath(result.body, options.idPath || "message_id");
      return id ? { status: "SENT", provider: SMS_GATEWAY_ADAPTER, providerMessageId: id } : fail("The gateway answered without a message id, so the message is not counted as sent.");
    },
    async check() {
      if (!isHttpsUrl(options.checkUrl) || !options.checkPath) {
        return { ok: false, reason: "UNCONFIGURED", detail: "Set SMS_CHECK_URL (the gateway's https balance URL) and SMS_CHECK_PATH (a field of its answer, e.g. balance) to verify the connection." };
      }
      const result = await post(options.checkUrl, { [f.key]: options.apiKey });
      if (!result.ok) return { ok: false, reason: "FAILED", detail: result.error };
      return readPath(result.body, options.checkPath) === null ? { ok: false, reason: "FAILED", detail: "The gateway did not accept the credentials." } : { ok: true };
    },
  };
}
