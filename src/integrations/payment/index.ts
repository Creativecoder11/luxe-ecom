/**
 * Payment gateway port (ARCHITECTURE §7, D-055). SSLCommerz and bKash are implemented from public API
 * knowledge and NOT verified against the live APIs; Nagad is declared but not built. All are
 * UNCONFIGURED by default: a call needs credentials, INTEGRATIONS_ENABLED=true and a SANDBOX/ACTIVE
 * integration_credential_references row (PAYMENT).
 */
import { bkashGateway } from "./bkash";
import { nagadGateway } from "./nagad";
import { sslcommerzGateway } from "./sslcommerz";
import type { PaymentGateway } from "./types";

export type {
  GatewayCallback,
  GatewayInitiate,
  GatewayRefund,
  GatewayRefundResult,
  GatewayResult,
  GatewayStarted,
  GatewayVerification,
  PaymentGateway,
} from "./types";

export const PAYMENT_GATEWAYS: Readonly<Record<string, PaymentGateway>> = {
  sslcommerz: sslcommerzGateway,
  bkash: bkashGateway,
  nagad: nagadGateway,
};

export function getPaymentGateway(code: string | null | undefined): PaymentGateway | null {
  return code && Object.hasOwn(PAYMENT_GATEWAYS, code) ? (PAYMENT_GATEWAYS[code] ?? null) : null;
}
