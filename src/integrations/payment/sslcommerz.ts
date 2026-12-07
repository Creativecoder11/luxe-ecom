/**
 * SSLCommerz hosted checkout (API v4). Implemented from public API knowledge, NOT verified against the
 * live API. A payment counts only after the server-side transaction query; the IPN and browser return
 * are only a reason to ask. Not certain: the refund request's unique id field (REFUND_FIELDS) and which
 * statuses the transaction query can return besides VALID, VALIDATED, PENDING, FAILED and CANCELLED.
 */
import { createHash } from "node:crypto";
import { arrayField, envAdapterState, majorToMinor, minorToMajorString, textField, type ProviderEnvironment } from "../config";
import { providerRequest, safeProviderMessage, type ProviderRequest } from "../http";
import { secretsMatch } from "../secure-compare";
import { canCallGateway, GATEWAY_UNCONFIGURED, type GatewayInitiate, type GatewayVerification, type PaymentGateway } from "./types";

const PROVIDER = "sslcommerz";
const BASE_URL: Record<ProviderEnvironment, string> = {
  SANDBOX: "https://sandbox.sslcommerz.com",
  ACTIVE: "https://securepay.sslcommerz.com",
};
const REDIRECT_HOST = /^https:\/\/([a-z0-9-]+\.)*sslcommerz\.com\//i;
const REQUIRED_ENV = ["SSLCOMMERZ_STORE_ID", "SSLCOMMERZ_STORE_PASSWORD"] as const;
const QUERY_PATH = "/validator/api/merchantTransIDvalidationAPI.php";

/** Names of the refund request's fields. `uniqueId` is our refund id, so a repeat is recognisable. */
const REFUND_FIELDS = { transaction: "bank_tran_id", amount: "refund_amount", remarks: "refund_remarks", uniqueId: "refund_trans_id" } as const;

/** The gateway requires a postcode, which the store does not collect. */
const POSTCODE = "1000";

const storeId = () => process.env.SSLCOMMERZ_STORE_ID ?? "";
const storePassword = () => process.env.SSLCOMMERZ_STORE_PASSWORD ?? "";
const secrets = () => [storeId(), storePassword()];

export function buildSslcommerzInitiate(input: GatewayInitiate, environment: ProviderEnvironment): ProviderRequest {
  const withOutcome = (outcome: string) => `${input.returnUrl}?outcome=${outcome}`;
  return {
    provider: PROVIDER,
    operation: "create session",
    url: `${BASE_URL[environment]}/gwprocess/v4/api.php`,
    method: "POST",
    form: {
      store_id: storeId(),
      store_passwd: storePassword(),
      total_amount: minorToMajorString(input.amountMinor),
      currency: input.currency,
      tran_id: input.merchantRef,
      success_url: withOutcome("success"),
      fail_url: withOutcome("failed"),
      cancel_url: withOutcome("cancelled"),
      ipn_url: input.notifyUrl,
      cus_name: input.customer.name.slice(0, 50),
      // The gateway requires an email; for a customer without one it is an address on the store's own domain.
      cus_email: input.customer.email ?? `noreply@${new URL(input.returnUrl).hostname}`,
      cus_add1: input.customer.address.slice(0, 50),
      cus_city: input.customer.city.slice(0, 50),
      cus_postcode: POSTCODE,
      cus_country: "Bangladesh",
      cus_phone: input.customer.phone.slice(0, 20),
      shipping_method: "NO",
      num_of_item: "1",
      product_name: `Order ${input.orderNumber}`,
      product_category: "General",
      product_profile: "general",
    },
    safeToRetry: false,
    secrets: secrets(),
  };
}

const PAID = new Set(["VALID", "VALIDATED"]);
const FAILED = new Set(["FAILED", "CANCELLED", "EXPIRED"]);

/** The transaction query lists every try for one tran_id; a paid one wins. */
export function readSslcommerzQuery(body: unknown, merchantRef: string): GatewayVerification {
  const rows = arrayField(body, "element").filter((row) => textField(row, "tran_id") === merchantRef);
  const status = (row: unknown) => (textField(row, "status") ?? "").toUpperCase();
  const row = rows.find((r) => PAID.has(status(r))) ?? rows[0] ?? null;
  const state = !row ? "PENDING" : PAID.has(status(row)) ? "PAID" : FAILED.has(status(row)) ? "FAILED" : "PENDING";
  const bankRef = textField(row, "bank_tran_id");
  const currency = textField(row, "currency_type") ?? textField(row, "currency");
  return {
    state: state === "PAID" && !bankRef ? "PENDING" : state,
    merchantRef: textField(row, "tran_id"),
    // `amount` is in BDT; currency_type is the currency we asked for, so anything but BDT never matches.
    amountMinor: majorToMinor(textField(row, "amount") ?? ""),
    currency: currency?.toUpperCase() ?? null,
    transactionRef: bankRef,
    refundRef: textField(row, "val_id"),
    riskNote: textField(row, "risk_level") === "1" ? `Marked as risky by SSLCommerz: ${safeProviderMessage(textField(row, "risk_title")) ?? "no reason given"}` : null,
  };
}

const md5 = (value: string) => createHash("md5").update(value, "utf8").digest("hex");

/** verify_sign = md5 of the fields named in verify_key plus md5(store password), sorted, joined like a query string. */
export function sslcommerzSignature(params: URLSearchParams, password: string): string | null {
  const names = (params.get("verify_key") ?? "").split(",").map((n) => n.trim()).filter(Boolean);
  if (names.length === 0) return null;
  const fields = new Map(names.map((n) => [n, params.get(n) ?? ""]));
  fields.set("store_passwd", md5(password));
  return md5([...fields.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&"));
}

function query(environment: ProviderEnvironment, operation: string, params: Record<string, string>, safeToRetry: boolean): ProviderRequest {
  return {
    provider: PROVIDER,
    operation,
    url: `${BASE_URL[environment]}${QUERY_PATH}?${new URLSearchParams({ ...params, store_id: storeId(), store_passwd: storePassword(), format: "json" })}`,
    safeToRetry,
    secrets: secrets(),
  };
}

export const sslcommerzGateway: PaymentGateway = {
  code: PROVIDER,
  name: "SSLCommerz",
  requiredEnv: REQUIRED_ENV,
  environments: ["SANDBOX", "ACTIVE"],
  supportsCallback: true,
  state: () => envAdapterState(REQUIRED_ENV, "Orders are paid by cash on delivery."),

  async check(call) {
    if (!canCallGateway(sslcommerzGateway, call)) return GATEWAY_UNCONFIGURED;
    const r = await providerRequest(query(call.environment, "check credentials", { tran_id: "connection-check" }, true), call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: false };
    const answer = textField(r.body, "APIConnect");
    if (answer !== "DONE") return { ok: false, reason: "FAILED", detail: `SSLCommerz answered ${safeProviderMessage(answer) ?? "nothing usable"}.`, ambiguous: false };
    return { ok: true, value: undefined };
  },

  async initiate(input, call) {
    if (!canCallGateway(sslcommerzGateway, call)) return GATEWAY_UNCONFIGURED;
    const r = await providerRequest(buildSslcommerzInitiate(input, call.environment), call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: r.ambiguous };
    const redirectUrl = textField(r.body, "GatewayPageURL");
    const providerRef = textField(r.body, "sessionkey");
    if (textField(r.body, "status") !== "SUCCESS" || !redirectUrl || !providerRef) {
      return { ok: false, reason: "FAILED", detail: safeProviderMessage(textField(r.body, "failedreason"), secrets()) ?? "The session was not created.", ambiguous: false };
    }
    if (!REDIRECT_HOST.test(redirectUrl)) return { ok: false, reason: "FAILED", detail: "The payment page address is not an SSLCommerz address.", ambiguous: false };
    return { ok: true, value: { redirectUrl, providerRef } };
  },

  async verify(input, call) {
    if (!canCallGateway(sslcommerzGateway, call)) return GATEWAY_UNCONFIGURED;
    const r = await providerRequest(query(call.environment, "query transaction", { tran_id: input.merchantRef }, true), call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: false };
    if (textField(r.body, "APIConnect") !== "DONE") return { ok: false, reason: "FAILED", detail: "SSLCommerz did not accept the query.", ambiguous: false };
    return { ok: true, value: readSslcommerzQuery(r.body, input.merchantRef) };
  },

  async refund(input, call) {
    if (!canCallGateway(sslcommerzGateway, call)) return GATEWAY_UNCONFIGURED;
    // The refund API is a GET that moves money, so it is never retried.
    const r = await providerRequest(
      query(
        call.environment,
        "refund",
        {
          [REFUND_FIELDS.transaction]: input.transactionRef,
          [REFUND_FIELDS.amount]: minorToMajorString(input.amountMinor),
          [REFUND_FIELDS.remarks]: input.reason.slice(0, 100),
          [REFUND_FIELDS.uniqueId]: input.refundId,
          refe_id: input.refundId,
          v: "1",
        },
        false,
      ),
      call.fetch,
    );
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: r.ambiguous };
    const status = textField(r.body, "status")?.toLowerCase();
    const providerRef = textField(r.body, "refund_ref_id");
    if (textField(r.body, "APIConnect") === "DONE" && providerRef && (status === "success" || status === "processing")) {
      return { ok: true, value: { state: status === "success" ? "SUCCEEDED" : "PENDING", providerRef } };
    }
    const refused = status === "failed" || ["INVALID_REQUEST", "FAILED", "INACTIVE"].includes(textField(r.body, "APIConnect") ?? "");
    return { ok: false, reason: "FAILED", detail: safeProviderMessage(textField(r.body, "errorReason"), secrets()) ?? "The refund was not confirmed.", ambiguous: !refused };
  },

  verifyCallback(rawBody) {
    const params = new URLSearchParams(rawBody);
    const expected = storePassword() ? sslcommerzSignature(params, storePassword()) : null;
    if (!secretsMatch(params.get("verify_sign"), expected)) return null;
    const merchantRef = params.get("tran_id")?.trim();
    const signed = new Set((params.get("verify_key") ?? "").split(",").map((n) => n.trim()));
    if (!merchantRef || !signed.has("tran_id")) return null;
    const status = params.get("status")?.trim() || "UNKNOWN";
    return { merchantRef, status, externalId: `${merchantRef}:${params.get("val_id") ?? ""}:${status}` };
  },

  returnOutcome(params) {
    const outcome = params.get("outcome");
    return outcome === "success" || outcome === "failed" || outcome === "cancelled" ? outcome : "unknown";
  },
};
