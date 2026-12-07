/**
 * Nagad: NOT BUILT. Its checkout uses an RSA encrypt-and-sign handshake with keys issued per merchant,
 * which cannot be verified without a merchant account. Declared so the admin shows its honest state:
 * always UNCONFIGURED, never makes a network call.
 */
import { missingEnv } from "../config";
import { GATEWAY_UNCONFIGURED, type PaymentGateway } from "./types";

const REQUIRED_ENV = ["NAGAD_MERCHANT_ID", "NAGAD_MERCHANT_PRIVATE_KEY", "NAGAD_PG_PUBLIC_KEY"] as const;

export const nagadGateway: PaymentGateway = {
  code: "nagad",
  name: "Nagad",
  requiredEnv: REQUIRED_ENV,
  environments: [],
  supportsCallback: false,
  state: () => ({ state: "UNCONFIGURED", missingEnv: missingEnv(REQUIRED_ENV), reason: "Not built: Nagad's signing handshake needs a merchant account to verify." }),
  check: async () => GATEWAY_UNCONFIGURED,
  initiate: async () => GATEWAY_UNCONFIGURED,
  verify: async () => GATEWAY_UNCONFIGURED,
  refund: async () => GATEWAY_UNCONFIGURED,
  verifyCallback: () => null,
  returnOutcome: () => "unknown",
};
