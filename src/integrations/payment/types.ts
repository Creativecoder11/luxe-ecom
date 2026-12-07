import type { AdapterState, IntegrationCall, ProviderEnvironment } from "../config";

export type GatewayResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      reason: "UNCONFIGURED" | "FAILED";
      detail: string;
      /** The gateway may have acted on the request; never repeat it blindly. */
      ambiguous: boolean;
    };

export interface GatewayInitiate {
  /** Our unique reference for this attempt (Payment.id, at most 30 characters). */
  merchantRef: string;
  orderNumber: string;
  amountMinor: number;
  currency: string;
  customer: { name: string; phone: string; email: string | null; address: string; city: string };
  /** Browser return address and server notification address, both ours. */
  returnUrl: string;
  notifyUrl: string;
}

export interface GatewayStarted {
  redirectUrl: string;
  /** The gateway's id for the attempt. */
  providerRef: string;
}

/** What the gateway itself says about an attempt (server to server). Never built from a browser payload. */
export interface GatewayVerification {
  state: "PAID" | "PENDING" | "FAILED";
  merchantRef: string | null;
  amountMinor: number | null;
  currency: string | null;
  /** The gateway's transaction id (needed for refunds). Always set when PAID. */
  transactionRef: string | null;
  /** Extra id the gateway needs for a refund. */
  refundRef: string | null;
  /** Set when the gateway marked the payment for risk review. */
  riskNote: string | null;
}

export interface GatewayVerifyInput {
  merchantRef: string;
  /** From our own INITIATE record. */
  providerRef: string | null;
  /** Whether a two-step gateway may take the money now. False for re-checks by staff and for closed orders. */
  capture: boolean;
}

export interface GatewayRefund {
  refundId: string;
  transactionRef: string;
  refundRef: string | null;
  amountMinor: number;
  currency: string;
  reason: string;
}

export interface GatewayRefundResult {
  state: "SUCCEEDED" | "PENDING";
  providerRef: string;
}

/** A notification whose signature was verified, reduced to what is needed (no customer details). */
export interface GatewayCallback {
  merchantRef: string;
  externalId: string;
  status: string;
}

export interface PaymentGateway {
  readonly code: string;
  readonly name: string;
  /** Environment variables the adapter needs (names only). */
  readonly requiredEnv: readonly string[];
  readonly environments: readonly ProviderEnvironment[];
  readonly supportsCallback: boolean;
  state(): AdapterState;
  /** A real, authenticated request that creates nothing. */
  check(call: IntegrationCall): Promise<GatewayResult<void>>;
  initiate(input: GatewayInitiate, call?: IntegrationCall): Promise<GatewayResult<GatewayStarted>>;
  verify(input: GatewayVerifyInput, call?: IntegrationCall): Promise<GatewayResult<GatewayVerification>>;
  refund(input: GatewayRefund, call?: IntegrationCall): Promise<GatewayResult<GatewayRefundResult>>;
  /** Verifies the signature over the raw body. Null: not verified (or the gateway has no such callback). */
  verifyCallback(rawBody: string, headers: Headers): GatewayCallback | null;
  /** Browser return parameters are only a hint about what to verify. */
  returnOutcome(params: URLSearchParams): "success" | "failed" | "cancelled" | "unknown";
}

export const GATEWAY_UNCONFIGURED = { ok: false, reason: "UNCONFIGURED", detail: "Not configured.", ambiguous: false } as const;

export function canCallGateway(gateway: Pick<PaymentGateway, "state" | "environments">, call: IntegrationCall | undefined): call is IntegrationCall {
  return call !== undefined && gateway.environments.includes(call.environment) && gateway.state().state === "CONFIGURED";
}
