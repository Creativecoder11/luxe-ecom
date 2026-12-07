/**
 * RedX. Implemented from public API knowledge, NOT verified against the live API.
 * A parcel needs RedX's own delivery area id: it is looked up by district and matched by exact area
 * name; with no single match the booking is refused and staff book manually.
 * Not certain: PARCEL_DEFAULTS, the webhook token position (verifyWebhook accepts a Bearer header or
 * the ?token= given when the callback URL is registered), and STATUS_MAP (unknown statuses change nothing).
 */
import { arrayField, envAdapterState, minorToMajorString, objectField, textField, type ProviderEnvironment } from "../config";
import { providerRequest, type ProviderRequest } from "../http";
import { secretsMatch } from "../secure-compare";
import { canCall, COURIER_UNCONFIGURED, nationalPhone, providerTime, type CourierAdapter, type CourierBookingRequest, type CourierStatusMapping } from "./types";

const PROVIDER = "redx";
const BASE_URL: Record<ProviderEnvironment, string> = {
  SANDBOX: "https://sandbox.redx.com.bd/v1.0.0-beta",
  ACTIVE: "https://openapi.redx.com.bd/v1.0.0-beta",
};
const REQUIRED_ENV = ["REDX_API_TOKEN"] as const;

/** Grams. */
const PARCEL_DEFAULTS = { parcel_weight: "500" } as const;

/** A finished return only starts our return: staff record the parcel's arrival, because that restocks it. */
const STATUS_MAP: Readonly<Record<string, CourierStatusMapping>> = {
  "pickup-pending": { status: null },
  "pickup-processing": { status: null },
  "ready-for-delivery": { status: "IN_TRANSIT" },
  "delivery-in-progress": { status: "OUT_FOR_DELIVERY" },
  delivered: { status: "DELIVERED" },
  "agent-hold": { status: "EXCEPTION", exceptionKind: "OTHER" },
  "agent-area-change": { status: "EXCEPTION", exceptionKind: "ADDRESS_ISSUE" },
  "agent-returning": { status: "RTO_INITIATED" },
  returned: { status: "RTO_INITIATED" },
};

export function mapRedxStatus(raw: string): CourierStatusMapping {
  return STATUS_MAP[raw.trim().toLowerCase().replace(/[\s_]+/g, "-")] ?? { status: null };
}

const authHeaders = () => ({ "API-ACCESS-TOKEN": `Bearer ${process.env.REDX_API_TOKEN ?? ""}` });
const secrets = () => [process.env.REDX_API_TOKEN];
const norm = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

/** The single RedX area whose name equals the customer's area or upazila; null when none or several. */
export function matchRedxArea(areas: readonly unknown[], wanted: readonly (string | undefined)[]): { id: string; name: string } | null {
  for (const name of wanted) {
    if (!name?.trim()) continue;
    const hits = areas.filter((a) => norm(textField(a, "name") ?? "") === norm(name));
    const id = hits.length === 1 ? textField(hits[0], "id") : null;
    if (id) return { id, name: textField(hits[0], "name") ?? name };
  }
  return null;
}

export function buildRedxBooking(request: CourierBookingRequest, environment: ProviderEnvironment, area: { id: string; name: string }): ProviderRequest {
  return {
    provider: PROVIDER,
    operation: "create parcel",
    url: `${BASE_URL[environment]}/parcel`,
    method: "POST",
    headers: authHeaders(),
    json: {
      customer_name: request.recipientName.slice(0, 100),
      customer_phone: nationalPhone(request.recipientPhoneE164),
      delivery_area: area.name,
      delivery_area_id: Number(area.id),
      customer_address: request.address.slice(0, 250),
      merchant_invoice_id: request.orderNumber,
      cash_collection_amount: minorToMajorString(request.codAmountMinor),
      ...PARCEL_DEFAULTS,
      instruction: request.note?.slice(0, 250) ?? "",
      value: minorToMajorString(request.declaredValueMinor ?? request.codAmountMinor),
    },
    safeToRetry: false,
    secrets: secrets(),
  };
}

export const redxAdapter: CourierAdapter = {
  code: PROVIDER,
  name: "RedX",
  requiredEnv: REQUIRED_ENV,
  webhookEnv: "REDX_WEBHOOK_TOKEN",
  environments: ["SANDBOX", "ACTIVE"],
  canCancel: true,
  cancelKind: "CANCEL",
  cancelNote: "RedX is asked to cancel the parcel.",
  state: () => envAdapterState(REQUIRED_ENV, "Book this courier manually."),

  async check(call) {
    if (!canCall(redxAdapter, call)) return COURIER_UNCONFIGURED;
    const r = await providerRequest({ provider: PROVIDER, operation: "list pickup stores", url: `${BASE_URL[call.environment]}/pickup/stores`, headers: authHeaders(), safeToRetry: true, secrets: secrets() }, call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail };
    if (!Array.isArray((r.body as { pickup_stores?: unknown } | null)?.pickup_stores)) return { ok: false, reason: "FAILED", detail: "The answer did not contain pickup stores." };
    return { ok: true, value: undefined };
  },

  async book(request, call) {
    if (!canCall(redxAdapter, call)) return COURIER_UNCONFIGURED;
    const found = await providerRequest({ provider: PROVIDER, operation: "list areas", url: `${BASE_URL[call.environment]}/areas?${new URLSearchParams({ district_name: request.districtName ?? "" })}`, headers: authHeaders(), safeToRetry: true, secrets: secrets() }, call.fetch);
    if (!found.ok) return { ok: false, reason: "FAILED", detail: `Area lookup failed. ${found.detail}`, ambiguous: false };
    const area = matchRedxArea(arrayField(found.body, "areas"), [request.area, request.upazila]);
    if (!area) return { ok: false, reason: "FAILED", detail: "No single RedX area matches this address. Book this order manually.", ambiguous: false };
    const r = await providerRequest(buildRedxBooking(request, call.environment, area), call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: r.ambiguous };
    const trackingCode = textField(r.body, "tracking_id");
    if (!trackingCode) return { ok: false, reason: "FAILED", detail: "No tracking ID in the answer.", ambiguous: true };
    return { ok: true, value: { trackingCode } };
  },

  async track(trackingCode, call) {
    if (!canCall(redxAdapter, call)) return COURIER_UNCONFIGURED;
    const r = await providerRequest({ provider: PROVIDER, operation: "track", url: `${BASE_URL[call.environment]}/parcel/info/${encodeURIComponent(trackingCode)}`, headers: authHeaders(), safeToRetry: true, secrets: secrets() }, call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail };
    const raw = textField(objectField(r.body, "parcel"), "status");
    if (!raw) return { ok: false, reason: "FAILED", detail: "The answer did not contain a status." };
    return { ok: true, value: [{ providerStatusRaw: raw, ...mapRedxStatus(raw), occurredAt: new Date(), externalId: `${trackingCode}:${raw.toLowerCase()}:`, snapshot: true }] };
  },

  async cancel(trackingCode, call, reason) {
    if (!canCall(redxAdapter, call)) return COURIER_UNCONFIGURED;
    const r = await providerRequest(
      {
        provider: PROVIDER,
        operation: "cancel parcel",
        url: `${BASE_URL[call.environment]}/parcels`,
        method: "PATCH",
        headers: authHeaders(),
        json: { entity_type: "parcel-tracking-id", entity_id: trackingCode, update_details: { property_name: "status", new_value: "cancelled", reason: reason?.slice(0, 200) ?? "Cancelled by merchant" } },
        safeToRetry: false,
        secrets: secrets(),
      },
      call.fetch,
    );
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: r.ambiguous };
    if ((r.body as { success?: unknown } | null)?.success !== true) return { ok: false, reason: "FAILED", detail: "RedX did not confirm the cancellation." };
    return { ok: true, value: undefined };
  },

  verifyWebhook: (headers, url) => secretsMatch(headers.get("authorization")?.replace(/^Bearer\s+/i, "") || url.searchParams.get("token"), process.env.REDX_WEBHOOK_TOKEN),

  parseWebhook(body, receivedAt) {
    const trackingCode = textField(body, "tracking_number");
    const raw = textField(body, "status");
    if (!trackingCode || !raw) return null;
    const at = textField(body, "timestamp");
    return {
      trackingCode,
      consignmentId: null,
      update: { providerStatusRaw: raw, ...mapRedxStatus(raw), occurredAt: providerTime(at, receivedAt), externalId: `${trackingCode}:${raw.toLowerCase()}:${at ?? ""}`, snapshot: false },
    };
  },
};
