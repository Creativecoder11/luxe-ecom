/**
 * Steadfast Courier. Implemented from public API knowledge, NOT verified against the live API.
 * No sandbox is publicly known, so only ACTIVE is offered.
 * Not certain: what "pending" means before pickup, so it changes nothing here (STATUS_MAP).
 * Cancellation: Steadfast's published API document (Google Docs, "API Documentation V1") has no cancel
 * call, only a return request (POST /create_return_request: one of consignment_id, invoice or
 * tracking_code, optional reason; the answer holds id and status). It must be approved by Steadfast, and
 * the document does not say from which parcel status it is accepted.
 */
import { envAdapterState, majorToMinor, minorToMajorString, objectField, textField } from "../config";
import { providerRequest, safeProviderMessage, type ProviderRequest } from "../http";
import { secretsMatch } from "../secure-compare";
import { canCall, COURIER_UNCONFIGURED, nationalPhone, providerTime, type CourierAdapter, type CourierBookingRequest, type CourierStatusMapping, type CourierTrackingUpdate } from "./types";

const PROVIDER = "steadfast";
const BASE_URL = "https://portal.packzy.com/api/v1";
const REQUIRED_ENV = ["STEADFAST_API_KEY", "STEADFAST_SECRET_KEY"] as const;

/** "…_approval_pending" is not final, so it never moves the shipment. */
const STATUS_MAP: Readonly<Record<string, CourierStatusMapping>> = {
  in_review: { status: null },
  pending: { status: null },
  delivered_approval_pending: { status: null },
  partial_delivered_approval_pending: { status: null },
  cancelled_approval_pending: { status: null },
  unknown_approval_pending: { status: null },
  delivered: { status: "DELIVERED" },
  partial_delivered: { status: "EXCEPTION", exceptionKind: "OTHER" },
  cancelled: { status: "FAILED" },
  hold: { status: "EXCEPTION", exceptionKind: "OTHER" },
  unknown: { status: "EXCEPTION", exceptionKind: "OTHER" },
};

export function mapSteadfastStatus(raw: string): CourierStatusMapping {
  return STATUS_MAP[raw.trim().toLowerCase().replace(/[\s-]+/g, "_")] ?? { status: null };
}

/** Documented statuses of a return request that mean Steadfast has it. "cancelled" is not one of them. */
const RETURN_REQUEST_OPEN: ReadonlySet<string> = new Set(["pending", "approved", "processing", "completed"]);

const authHeaders = () => ({ "Api-Key": process.env.STEADFAST_API_KEY ?? "", "Secret-Key": process.env.STEADFAST_SECRET_KEY ?? "" });
const secrets = () => REQUIRED_ENV.map((k) => process.env[k]);

export function buildSteadfastBooking(request: CourierBookingRequest): ProviderRequest {
  return {
    provider: PROVIDER,
    operation: "create order",
    url: `${BASE_URL}/create_order`,
    method: "POST",
    headers: authHeaders(),
    json: {
      invoice: request.orderNumber,
      recipient_name: request.recipientName.slice(0, 100),
      recipient_phone: nationalPhone(request.recipientPhoneE164),
      recipient_address: request.address.slice(0, 250),
      cod_amount: Number(minorToMajorString(request.codAmountMinor)),
      note: request.note?.slice(0, 250) ?? "",
    },
    safeToRetry: false,
    secrets: secrets(),
  };
}

export function buildSteadfastReturnRequest(trackingCode: string, reason: string | undefined): ProviderRequest {
  return {
    provider: PROVIDER,
    operation: "create return request",
    url: `${BASE_URL}/create_return_request`,
    method: "POST",
    headers: authHeaders(),
    json: { tracking_code: trackingCode, reason: reason?.slice(0, 200) || "Cancelled by merchant" },
    safeToRetry: false,
    secrets: secrets(),
  };
}

function update(code: string, raw: string, occurredAt: Date, snapshot: boolean, stamp = ""): CourierTrackingUpdate {
  return { providerStatusRaw: raw, ...mapSteadfastStatus(raw), occurredAt, externalId: `${code}:${raw.trim().toLowerCase()}:${stamp}`, snapshot };
}

export const steadfastAdapter: CourierAdapter = {
  code: PROVIDER,
  name: "Steadfast",
  requiredEnv: REQUIRED_ENV,
  webhookEnv: "STEADFAST_WEBHOOK_TOKEN",
  environments: ["ACTIVE"],
  canCancel: true,
  cancelKind: "RETURN_REQUEST",
  cancelNote: "Steadfast's API has no cancellation. It is sent a return request, which Steadfast must approve.",
  state: () => envAdapterState(REQUIRED_ENV, "Book this courier manually."),

  async check(call) {
    if (!canCall(steadfastAdapter, call)) return COURIER_UNCONFIGURED;
    const r = await providerRequest({ provider: PROVIDER, operation: "check balance", url: `${BASE_URL}/get_balance`, headers: authHeaders(), safeToRetry: true, secrets: secrets() }, call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail };
    if (textField(r.body, "current_balance") === null) return { ok: false, reason: "FAILED", detail: "The answer did not contain a balance." };
    return { ok: true, value: undefined };
  },

  async book(request, call) {
    if (!canCall(steadfastAdapter, call)) return COURIER_UNCONFIGURED;
    const r = await providerRequest(buildSteadfastBooking(request), call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: r.ambiguous };
    const consignment = objectField(r.body, "consignment");
    const trackingCode = textField(consignment, "tracking_code");
    if (!trackingCode) {
      // A 4xx status in the body is a clear rejection; anything else without a code is unknown.
      const rejected = /^4\d\d$/.test(textField(r.body, "status") ?? "");
      const b = r.body as { message?: unknown; errors?: unknown } | null;
      return { ok: false, reason: "FAILED", detail: safeProviderMessage(b?.message, secrets()) ?? safeProviderMessage(b?.errors, secrets()) ?? "No tracking code in the answer.", ambiguous: !rejected };
    }
    return { ok: true, value: { trackingCode, consignmentId: textField(consignment, "consignment_id") ?? undefined, chargeMinor: majorToMinor(consignment?.delivery_charge) ?? undefined } };
  },

  async track(trackingCode, call) {
    if (!canCall(steadfastAdapter, call)) return COURIER_UNCONFIGURED;
    const r = await providerRequest({ provider: PROVIDER, operation: "track", url: `${BASE_URL}/status_by_trackingcode/${encodeURIComponent(trackingCode)}`, headers: authHeaders(), safeToRetry: true, secrets: secrets() }, call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail };
    const raw = textField(r.body, "delivery_status");
    if (!raw) return { ok: false, reason: "FAILED", detail: "The answer did not contain a delivery status." };
    return { ok: true, value: [update(trackingCode, raw, new Date(), true)] };
  },

  async cancel(trackingCode, call, reason) {
    if (!canCall(steadfastAdapter, call)) return COURIER_UNCONFIGURED;
    const r = await providerRequest(buildSteadfastReturnRequest(trackingCode, reason), call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: r.ambiguous };
    const status = textField(r.body, "status")?.toLowerCase() ?? "";
    if (!textField(r.body, "id") || !RETURN_REQUEST_OPEN.has(status)) {
      const message = safeProviderMessage((r.body as { message?: unknown } | null)?.message, secrets());
      return { ok: false, reason: "FAILED", detail: message ?? "The answer did not confirm a return request.", ambiguous: true };
    }
    return { ok: true, value: undefined };
  },

  verifyWebhook: (headers) => secretsMatch(headers.get("authorization")?.replace(/^Bearer\s+/i, ""), process.env.STEADFAST_WEBHOOK_TOKEN),

  parseWebhook(body, receivedAt) {
    const consignmentId = textField(body, "consignment_id");
    if (!consignmentId) return null;
    const raw = textField(body, "status");
    const at = textField(body, "updated_at");
    // "tracking_update" notifications carry text only; they do not change the status.
    const isStatus = textField(body, "notification_type") === "delivery_status";
    return { trackingCode: null, consignmentId, update: isStatus && raw ? update(consignmentId, raw, providerTime(at, receivedAt), false, at ?? "") : null };
  },
};
