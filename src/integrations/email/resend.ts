/**
 * Email over a Resend-style HTTP API (POST /emails with a bearer key).
 * Implemented from public knowledge of the API, NOT verified live: no account or key was available.
 * "Check connection" in Messages must succeed against the real API before it can be switched on.
 */
import { readPath, requestJson, type ConnectionCheck, type FetchLike } from "../messaging-http";
import type { EmailDeliveryResult, EmailMessage, EmailSender } from "./index";

export interface ResendOptions {
  apiKey: string;
  from: string;
  /** Second gate: the provider row is SANDBOX or ACTIVE. Checked before every send. */
  isSwitchedOn: () => Promise<boolean>;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}

export const RESEND_ADAPTER = "resend";

export function createResendSender(options: ResendOptions): EmailSender & { check(): Promise<ConnectionCheck> } {
  const base = (options.baseUrl ?? "https://api.resend.com").replace(/\/+$/, "");
  const headers = { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" };
  const http = { provider: RESEND_ADAPTER, fetchImpl: options.fetchImpl, secrets: [options.apiKey] };
  return {
    provider: RESEND_ADAPTER,
    isConfigured: () => true,
    async send(message: EmailMessage): Promise<EmailDeliveryResult> {
      if (!(await options.isSwitchedOn())) return { status: "NOT_SENT", provider: RESEND_ADAPTER, reason: "UNCONFIGURED" };
      const result = await requestJson(
        `${base}/emails`,
        {
          method: "POST",
          headers: message.idempotencyKey ? { ...headers, "Idempotency-Key": message.idempotencyKey.slice(0, 256) } : headers,
          body: JSON.stringify({ from: options.from, to: [message.to], subject: message.subject, text: message.text, ...(message.html ? { html: message.html } : {}) }),
        },
        http,
      );
      if (!result.ok) return { status: "NOT_SENT", provider: RESEND_ADAPTER, reason: "FAILED", detail: result.error };
      const id = readPath(result.body, "id");
      if (!id) return { status: "NOT_SENT", provider: RESEND_ADAPTER, reason: "FAILED", detail: "The provider answered without a message id." };
      return { status: "SENT", provider: RESEND_ADAPTER, providerMessageId: id };
    },
    async check() {
      const result = await requestJson(`${base}/domains`, { method: "GET", headers }, http);
      return result.ok ? { ok: true } : { ok: false, reason: "FAILED", detail: result.error };
    },
  };
}
