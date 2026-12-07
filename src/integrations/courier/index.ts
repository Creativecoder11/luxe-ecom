/**
 * Courier port (ARCHITECTURE §7, D-055). Manual booking needs no adapter: staff enter the tracking
 * code the courier gave them. The Steadfast, Pathao and RedX adapters are implemented from public API
 * knowledge and NOT verified against the live APIs. They are UNCONFIGURED by default and call out only
 * with credentials in the environment, INTEGRATIONS_ENABLED=true and a SANDBOX/ACTIVE provider row
 * (which itself needs a recorded successful check).
 *
 * Credentials never live in code or the database: the database stores the NAME of an environment
 * variable (courier_providers.credentialRef); an adapter reads the value at call time.
 */

import { pathaoAdapter } from "./pathao";
import { redxAdapter } from "./redx";
import { steadfastAdapter } from "./steadfast";
import type { CourierAdapter } from "./types";

export type {
  CourierAdapter,
  CourierAdapterState,
  CourierBooking,
  CourierBookingRequest,
  CourierCancelKind,
  CourierResult,
  CourierTrackingUpdate,
  CourierWebhook,
} from "./types";

export const COURIER_ADAPTERS: Readonly<Record<string, CourierAdapter>> = {
  steadfast: steadfastAdapter,
  pathao: pathaoAdapter,
  redx: redxAdapter,
};

export function getCourierAdapter(code: string | null | undefined): CourierAdapter | null {
  return code && Object.hasOwn(COURIER_ADAPTERS, code) ? (COURIER_ADAPTERS[code] ?? null) : null;
}

/**
 * The API status to show for a provider. The stored status is trusted only when an adapter exists
 * and reports CONFIGURED; otherwise the provider is UNCONFIGURED (or DISABLED if staff turned it off).
 */
export function effectiveApiStatus(provider: { adapter: string | null; apiStatus: "UNCONFIGURED" | "SANDBOX" | "ACTIVE" | "DISABLED" }): "UNCONFIGURED" | "SANDBOX" | "ACTIVE" | "DISABLED" {
  if (provider.apiStatus === "DISABLED") return "DISABLED";
  const adapter = getCourierAdapter(provider.adapter);
  if (!adapter || adapter.state().state !== "CONFIGURED") return "UNCONFIGURED";
  return provider.apiStatus;
}
