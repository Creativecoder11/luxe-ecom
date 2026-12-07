/**
 * bKash Tokenized Checkout (v1.2.0-beta, one-time payment, mode 0011). Implemented from public API
 * knowledge, NOT verified against the live API. The customer authorizes on bKash's page; the money is
 * taken only by our server's execute call, and then confirmed by a status query. bKash notifications
 * (signed through Amazon SNS, bkash-webhook.ts) need an asynchronous check, so they do not use
 * verifyCallback; like the browser return and staff re-checks they only start a verification. Not certain: whether the status query names our reference
 * merchantInvoiceNumber or merchantInvoice (INVOICE_FIELDS covers both).
 */
import { envAdapterState, majorToMinor, minorToMajorString, textField, type FetchLike, type ProviderEnvironment } from "../config";
import { providerRequest, safeProviderMessage, type ProviderRequest } from "../http";
import { canCallGateway, GATEWAY_UNCONFIGURED, type GatewayInitiate, type GatewayResult, type GatewayVerification, type PaymentGateway } from "./types";

const PROVIDER = "bkash";
const BASE_URL: Record<ProviderEnvironment, string> = {
  SANDBOX: "https://tokenized.sandbox.bka.sh/v1.2.0-beta/tokenized/checkout",
  ACTIVE: "https://tokenized.pay.bka.sh/v1.2.0-beta/tokenized/checkout",
};
const REDIRECT_HOST = /^https:\/\/([a-z0-9-]+\.)*(bka\.sh|bkash\.com)\//i;
const REQUIRED_ENV = ["BKASH_APP_KEY", "BKASH_APP_SECRET", "BKASH_USERNAME", "BKASH_PASSWORD"] as const;
const INVOICE_FIELDS = ["merchantInvoiceNumber", "merchantInvoice"] as const;
const OK = "0000";

const secrets = () => REQUIRED_ENV.map((k) => process.env[k]);
const tokens = new Map<string, { token: string; expiresAt: number }>();

async function grantToken(environment: ProviderEnvironment, fetchImpl: FetchLike | undefined): Promise<GatewayResult<string>> {
  const key = `${environment}:${process.env.BKASH_APP_KEY}`;
  const cached = fetchImpl ? undefined : tokens.get(key);
  if (cached && cached.expiresAt > Date.now()) return { ok: true, value: cached.token };
  const r = await providerRequest(
    {
      provider: PROVIDER,
      operation: "grant token",
      url: `${BASE_URL[environment]}/token/grant`,
      method: "POST",
      headers: { username: process.env.BKASH_USERNAME ?? "", password: process.env.BKASH_PASSWORD ?? "" },
      json: { app_key: process.env.BKASH_APP_KEY, app_secret: process.env.BKASH_APP_SECRET },
      safeToRetry: true,
      secrets: secrets(),
    },
    fetchImpl,
  );
  if (!r.ok) return { ok: false, reason: "FAILED", detail: `Sign-in failed. ${r.detail}`, ambiguous: false };
  const token = textField(r.body, "id_token");
  if (!token || textField(r.body, "statusCode") !== OK) return { ok: false, reason: "FAILED", detail: `Sign-in failed: ${safeProviderMessage(textField(r.body, "statusMessage"), secrets()) ?? "no token in the answer"}.`, ambiguous: false };
  const seconds = Number(textField(r.body, "expires_in") ?? "0") || 0;
  if (!fetchImpl) tokens.set(key, { token, expiresAt: Date.now() + Math.max(0, Math.min(3000, seconds - 300)) * 1000 });
  return { ok: true, value: token };
}

function authorized(environment: ProviderEnvironment, token: string, operation: string, path: string, json: unknown, safeToRetry: boolean): ProviderRequest {
  return {
    provider: PROVIDER,
    operation,
    url: `${BASE_URL[environment]}${path}`,
    method: "POST",
    headers: { Authorization: token, "X-APP-Key": process.env.BKASH_APP_KEY ?? "" },
    json,
    safeToRetry,
    // bKash answers execute within 30 s.
    timeoutMs: 30_000,
    secrets: [...secrets(), token],
  };
}

export function buildBkashCreate(input: GatewayInitiate, environment: ProviderEnvironment, token: string): ProviderRequest {
  return authorized(
    environment,
    token,
    "create payment",
    "/create",
    {
      mode: "0011",
      payerReference: input.orderNumber,
      callbackURL: input.returnUrl,
      amount: minorToMajorString(input.amountMinor),
      currency: input.currency,
      intent: "sale",
      merchantInvoiceNumber: input.merchantRef,
    },
    false,
  );
}

export function readBkashPayment(body: unknown, paymentId: string): GatewayVerification {
  const status = textField(body, "transactionStatus");
  const trx = textField(body, "trxID");
  const samePayment = textField(body, "paymentID") === paymentId;
  const paid = status === "Completed" && trx !== null && samePayment;
  return {
    state: paid ? "PAID" : status === "Failed" || status === "Cancelled" || status === "Declined" ? "FAILED" : "PENDING",
    merchantRef: INVOICE_FIELDS.map((f) => textField(body, f)).find(Boolean) ?? null,
    amountMinor: majorToMinor(textField(body, "amount") ?? ""),
    currency: textField(body, "currency")?.toUpperCase() ?? null,
    transactionRef: trx,
    refundRef: paymentId,
    riskNote: null,
  };
}

export const bkashGateway: PaymentGateway = {
  code: PROVIDER,
  name: "bKash",
  requiredEnv: REQUIRED_ENV,
  environments: ["SANDBOX", "ACTIVE"],
  supportsCallback: false,
  state: () => envAdapterState(REQUIRED_ENV, "Orders are paid by cash on delivery."),

  async check(call) {
    if (!canCallGateway(bkashGateway, call)) return GATEWAY_UNCONFIGURED;
    tokens.clear();
    const token = await grantToken(call.environment, call.fetch);
    return token.ok ? { ok: true, value: undefined } : token;
  },

  async initiate(input, call) {
    if (!canCallGateway(bkashGateway, call)) return GATEWAY_UNCONFIGURED;
    const token = await grantToken(call.environment, call.fetch);
    if (!token.ok) return token;
    const r = await providerRequest(buildBkashCreate(input, call.environment, token.value), call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: r.ambiguous };
    const redirectUrl = textField(r.body, "bkashURL");
    const providerRef = textField(r.body, "paymentID");
    if (textField(r.body, "statusCode") !== OK || !redirectUrl || !providerRef) return { ok: false, reason: "FAILED", detail: safeProviderMessage(textField(r.body, "statusMessage"), secrets()) ?? "The payment was not created.", ambiguous: false };
    if (!REDIRECT_HOST.test(redirectUrl)) return { ok: false, reason: "FAILED", detail: "The payment page address is not a bKash address.", ambiguous: false };
    return { ok: true, value: { redirectUrl, providerRef } };
  },

  async verify(input, call) {
    if (!canCallGateway(bkashGateway, call)) return GATEWAY_UNCONFIGURED;
    const paymentId = input.providerRef;
    if (!paymentId) return { ok: false, reason: "FAILED", detail: "bKash gave no payment ID for this attempt.", ambiguous: false };
    const token = await grantToken(call.environment, call.fetch);
    if (!token.ok) return token;
    const status = () => providerRequest(authorized(call.environment, token.value, "query payment", "/payment/status", { paymentID: paymentId }, true), call.fetch);
    let r = await status();
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: false };
    let found = readBkashPayment(r.body, paymentId);
    if (found.state === "PENDING" && input.capture) {
      // Takes the money. Whatever it answers (or if it times out), the status query below decides.
      await providerRequest(authorized(call.environment, token.value, "execute payment", "/execute", { paymentID: paymentId }, false), call.fetch);
      r = await status();
      if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: true };
      found = readBkashPayment(r.body, paymentId);
    }
    return { ok: true, value: found };
  },

  async refund(input, call) {
    if (!canCallGateway(bkashGateway, call)) return GATEWAY_UNCONFIGURED;
    if (!input.refundRef) return { ok: false, reason: "FAILED", detail: "The bKash payment ID is missing.", ambiguous: false };
    const token = await grantToken(call.environment, call.fetch);
    if (!token.ok) return token;
    const r = await providerRequest(
      authorized(call.environment, token.value, "refund", "/payment/refund", { paymentID: input.refundRef, amount: minorToMajorString(input.amountMinor), trxID: input.transactionRef, sku: input.refundId.slice(0, 255), reason: input.reason.slice(0, 255) }, false),
      call.fetch,
    );
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: r.ambiguous };
    const providerRef = textField(r.body, "refundTrxID");
    if (textField(r.body, "statusCode") === OK && providerRef && textField(r.body, "transactionStatus") === "Completed") return { ok: true, value: { state: "SUCCEEDED", providerRef } };
    if (providerRef) return { ok: true, value: { state: "PENDING", providerRef } };
    // A bKash error code with no refund id is a refusal; an answer without either is unclear.
    const code = textField(r.body, "statusCode") ?? textField(r.body, "errorCode");
    const message = textField(r.body, "statusMessage") ?? textField(r.body, "errorMessage");
    return { ok: false, reason: "FAILED", detail: safeProviderMessage(message, secrets()) ?? "The refund was not confirmed.", ambiguous: code === null || code === OK };
  },

  verifyCallback: () => null,

  returnOutcome(params) {
    const status = params.get("status");
    if (status === "success") return "success";
    if (status === "failure") return "failed";
    return status === "cancel" ? "cancelled" : "unknown";
  },
};
