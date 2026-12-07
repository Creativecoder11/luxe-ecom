/**
 * Email delivery port. Only real provider responses may report SENT; an unconfigured
 * sender always reports NOT_SENT so no flow can claim an email went out.
 */
import { integrationsEnabled, type ConnectionCheck } from "../messaging-http";
import { messagingProviderSwitchedOn } from "../provider-gate";
import { createResendSender, RESEND_ADAPTER } from "./resend";
import { bareAddress, createSmtpSender, SMTP_ADAPTER } from "./smtp";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Sent to providers that support it, so a retried request cannot deliver twice. */
  idempotencyKey?: string;
}

export type EmailDeliveryResult =
  | { status: "SENT"; provider: string; providerMessageId: string }
  | { status: "NOT_SENT"; provider: string; reason: "UNCONFIGURED" | "FAILED"; detail?: string };

export interface EmailSender {
  readonly provider: string;
  isConfigured(): boolean;
  send(message: EmailMessage): Promise<EmailDeliveryResult>;
}

export const unconfiguredEmailSender: EmailSender = {
  provider: "none",
  isConfigured: () => false,
  send: async () => ({ status: "NOT_SENT", provider: "none", reason: "UNCONFIGURED" }),
};

/** Environment variables of the chosen provider (names only, for setup guidance). */
export function emailRequiredEnv(): readonly string[] {
  return process.env.EMAIL_PROVIDER === SMTP_ADAPTER ? ["EMAIL_PROVIDER", "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM"] : ["EMAIL_PROVIDER", "RESEND_API_KEY", "EMAIL_FROM"];
}

/** Name of the variable that holds the credential (stored as messaging_providers.credentialRef). */
export function emailCredentialEnv(): string {
  return process.env.EMAIL_PROVIDER === SMTP_ADAPTER ? "SMTP_PASSWORD" : "RESEND_API_KEY";
}

/** A public host name: the mail server is never an address inside our own network. */
function isPublicHost(host: string | undefined): host is string {
  return !!host && /^(?=.{4,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/.test(host) && !/\.(local|localhost|internal|lan)$/i.test(host);
}

/** The adapter selected by EMAIL_PROVIDER when its credentials exist and integrations are enabled. */
function configuredEmailAdapter() {
  const { EMAIL_PROVIDER, RESEND_API_KEY, EMAIL_FROM, SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD } = process.env;
  if (!integrationsEnabled() || !EMAIL_FROM) return null;
  if (EMAIL_PROVIDER === RESEND_ADAPTER && RESEND_API_KEY) return createResendSender({ apiKey: RESEND_API_KEY, from: EMAIL_FROM, isSwitchedOn: () => messagingProviderSwitchedOn("EMAIL", RESEND_ADAPTER) });
  const port = SMTP_PORT && /^(465|587|2525)$/.test(SMTP_PORT) ? Number(SMTP_PORT) : null;
  if (EMAIL_PROVIDER === SMTP_ADAPTER && isPublicHost(SMTP_HOST) && port && SMTP_USER && SMTP_PASSWORD && bareAddress(EMAIL_FROM)) {
    return createSmtpSender({ host: SMTP_HOST, port, user: SMTP_USER, password: SMTP_PASSWORD, from: EMAIL_FROM, isSwitchedOn: () => messagingProviderSwitchedOn("EMAIL", SMTP_ADAPTER) });
  }
  return null;
}

/** `isConfigured()` covers the environment; `send` also needs the provider row to be SANDBOX or ACTIVE. */
export function getEmailSender(): EmailSender {
  return configuredEmailAdapter() ?? unconfiguredEmailSender;
}

/** One authenticated request that sends nothing. No call at all while unconfigured. */
export async function checkEmailConnection(): Promise<ConnectionCheck> {
  const adapter = configuredEmailAdapter();
  return adapter ? adapter.check() : { ok: false, reason: "UNCONFIGURED", detail: `Set ${emailRequiredEnv().join(", ")} and INTEGRATIONS_ENABLED=true.` };
}
