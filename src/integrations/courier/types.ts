import type { ShipmentStatus, TrackingExceptionKind } from "@/generated/prisma/enums";
import type { AdapterState, IntegrationCall, ProviderEnvironment } from "../config";

export interface CourierBookingRequest {
  orderNumber: string;
  recipientName: string;
  recipientPhoneE164: string;
  address: string;
  codAmountMinor: number;
  note?: string;
  /** Structured location, for couriers that need their own area id. */
  districtName?: string;
  upazila?: string;
  area?: string;
  /** Goods value, for couriers that insure the parcel. */
  declaredValueMinor?: number;
  itemCount?: number;
}

export interface CourierBooking {
  trackingCode: string;
  consignmentId?: string;
  chargeMinor?: number;
}

/** What a courier status means for us. Null status: no change (or a status we do not know). */
export interface CourierStatusMapping {
  status: ShipmentStatus | null;
  /** Set when status is EXCEPTION. */
  exceptionKind?: TrackingExceptionKind;
}

export interface CourierTrackingUpdate extends CourierStatusMapping {
  /** The courier's own status text, kept raw; mapped to a ShipmentStatus by the adapter. */
  providerStatusRaw: string;
  occurredAt: Date;
  location?: string;
  /** Stable id from the courier, used as the event dedup key. */
  externalId: string;
  /** True for "what is the status now" answers, which carry no event id of their own. */
  snapshot: boolean;
}

/** A verified courier webhook, reduced to what is needed (no customer details). */
export interface CourierWebhook {
  trackingCode: string | null;
  consignmentId: string | null;
  update: CourierTrackingUpdate | null;
}

export type CourierResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      reason: "UNCONFIGURED" | "FAILED";
      detail?: string;
      /** The courier may have processed the request; never repeat it blindly. */
      ambiguous?: boolean;
    };

export type CourierAdapterState = AdapterState;

/** RETURN_REQUEST: the courier has to approve it first; the parcel is not cancelled by the answer itself. */
export type CourierCancelKind = "CANCEL" | "RETURN_REQUEST" | "NONE";

export const CANCEL_NOT_SUPPORTED = "Not supported by the courier's API. Cancel in the courier's panel or by phone, then record it here.";

export interface CourierAdapter {
  readonly code: string;
  readonly name: string;
  /** Environment variables the adapter needs (names only; documented for setup). */
  readonly requiredEnv: readonly string[];
  /** Variable whose value authenticates this courier's webhooks (name only). */
  readonly webhookEnv: string;
  /** Environments with a known base URL. */
  readonly environments: readonly ProviderEnvironment[];
  readonly canCancel: boolean;
  /** What `cancel` really asks the courier for. NONE when `canCancel` is false. */
  readonly cancelKind: CourierCancelKind;
  /** Shown to staff: what the courier's API does, or that it has no cancellation. */
  readonly cancelNote: string;
  state(): CourierAdapterState;
  /** A real, read-only, authenticated request. */
  check(call: IntegrationCall): Promise<CourierResult<void>>;
  book(request: CourierBookingRequest, call?: IntegrationCall): Promise<CourierResult<CourierBooking>>;
  track(trackingCode: string, call?: IntegrationCall, consignmentId?: string | null): Promise<CourierResult<CourierTrackingUpdate[]>>;
  cancel(trackingCode: string, call?: IntegrationCall, reason?: string): Promise<CourierResult<void>>;
  /** Verifies a webhook before its body is parsed. False when no secret is set. */
  verifyWebhook(headers: Headers, url: URL): boolean;
  /** Null when the (already verified) body is not a shape this adapter knows. */
  parseWebhook(body: unknown, receivedAt: Date): CourierWebhook | null;
}

export const COURIER_UNCONFIGURED = { ok: false, reason: "UNCONFIGURED" } as const;

/** Shared guard: credentials, INTEGRATIONS_ENABLED and a SANDBOX/ACTIVE provider row. */
export function canCall(adapter: Pick<CourierAdapter, "state" | "environments">, call: IntegrationCall | undefined): call is IntegrationCall {
  return call !== undefined && adapter.environments.includes(call.environment) && adapter.state().state === "CONFIGURED";
}

export function nationalPhone(e164: string): string {
  return e164.startsWith("+880") ? `0${e164.slice(4)}` : e164;
}

/** Provider time, or the fallback when it is missing, unreadable or in the future. */
export function providerTime(value: string | null, fallback: Date): Date {
  const text = value?.trim();
  if (!text) return fallback;
  // Bangladeshi couriers send local time without an offset.
  const local = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?$/.exec(text);
  const date = new Date(local ? `${local[1]}T${local[2]}${local[3] ?? ":00"}+06:00` : text);
  return Number.isNaN(date.getTime()) || date.getTime() > fallback.getTime() ? fallback : date;
}
