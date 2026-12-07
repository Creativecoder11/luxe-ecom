/**
 * Pathao Courier (merchant "aladdin" API). Implemented from public API knowledge, NOT verified against
 * the live API. Orders are sent without city/zone/area ids: Pathao resolves them from the address.
 * Not certain: the default parcel settings (PARCEL_DEFAULTS) and the exact status slugs (STATUS_MAP;
 * unknown slugs change nothing). Cancellation: Pathao's own API documentation is only inside its merchant
 * panel and no official public page documents a cancel call (unofficial packages disagree), so none is
 * built. Staff cancel in the Pathao panel and record it on the shipment.
 */
import { arrayField, envAdapterState, majorToMinor, objectField, textField, type FetchLike, type ProviderEnvironment } from "../config";
import { providerRequest, type ProviderRequest } from "../http";
import { secretsMatch } from "../secure-compare";
import { canCall, CANCEL_NOT_SUPPORTED, COURIER_UNCONFIGURED, nationalPhone, providerTime, type CourierAdapter, type CourierBookingRequest, type CourierResult, type CourierStatusMapping } from "./types";

const PROVIDER = "pathao";
const BASE_URL: Record<ProviderEnvironment, string> = {
  SANDBOX: "https://courier-api-sandbox.pathao.com",
  ACTIVE: "https://api-hermes.pathao.com",
};
const REQUIRED_ENV = ["PATHAO_CLIENT_ID", "PATHAO_CLIENT_SECRET", "PATHAO_USERNAME", "PATHAO_PASSWORD", "PATHAO_STORE_ID"] as const;

/** 48 = normal delivery, 2 = parcel, weight in kg. */
const PARCEL_DEFAULTS = { delivery_type: 48, item_type: 2, item_weight: "0.5" } as const;

/**
 * Keys are normalized: lower case, words joined by "-", an "order." prefix removed. A finished return
 * only starts our return: staff record the parcel's arrival, because that restocks it.
 */
const STATUS_MAP: Readonly<Record<string, CourierStatusMapping>> = {
  pending: { status: null },
  created: { status: null },
  updated: { status: null },
  "pickup-requested": { status: null },
  "assigned-for-pickup": { status: null },
  picked: { status: "PICKED_UP" },
  "pickup-failed": { status: "EXCEPTION", exceptionKind: "OTHER" },
  "pickup-cancelled": { status: "EXCEPTION", exceptionKind: "OTHER" },
  "at-the-sorting-hub": { status: "IN_TRANSIT" },
  "in-transit": { status: "IN_TRANSIT" },
  "received-at-last-mile-hub": { status: "IN_TRANSIT" },
  "assigned-for-delivery": { status: "OUT_FOR_DELIVERY" },
  delivered: { status: "DELIVERED" },
  "partial-delivery": { status: "EXCEPTION", exceptionKind: "OTHER" },
  "delivery-failed": { status: "FAILED" },
  "on-hold": { status: "EXCEPTION", exceptionKind: "OTHER" },
  return: { status: "RTO_INITIATED" },
  returned: { status: "RTO_INITIATED" },
  "paid-return": { status: "RTO_INITIATED" },
};

export function mapPathaoStatus(raw: string): CourierStatusMapping {
  const slug = raw.trim().toLowerCase().replace(/^order\./, "").replace(/[\s_]+/g, "-");
  return STATUS_MAP[slug] ?? { status: null };
}

const secrets = () => REQUIRED_ENV.map((k) => process.env[k]);

/** Token per environment and client, kept in memory only. */
const tokens = new Map<string, { token: string; expiresAt: number }>();

async function accessToken(environment: ProviderEnvironment, fetchImpl: FetchLike | undefined): Promise<CourierResult<string>> {
  const key = `${environment}:${process.env.PATHAO_CLIENT_ID}`;
  const cached = fetchImpl ? undefined : tokens.get(key);
  if (cached && cached.expiresAt > Date.now()) return { ok: true, value: cached.token };
  const r = await providerRequest(
    {
      provider: PROVIDER,
      operation: "issue token",
      url: `${BASE_URL[environment]}/aladdin/api/v1/issue-token`,
      method: "POST",
      json: {
        client_id: process.env.PATHAO_CLIENT_ID,
        client_secret: process.env.PATHAO_CLIENT_SECRET,
        grant_type: "password",
        username: process.env.PATHAO_USERNAME,
        password: process.env.PATHAO_PASSWORD,
      },
      safeToRetry: true,
      secrets: secrets(),
    },
    fetchImpl,
  );
  if (!r.ok) return { ok: false, reason: "FAILED", detail: `Sign-in failed. ${r.detail}`, ambiguous: false };
  const token = textField(r.body, "access_token");
  if (!token) return { ok: false, reason: "FAILED", detail: "Sign-in failed: no token in the answer.", ambiguous: false };
  // Reused for at most an hour, and never close to its expiry.
  const seconds = Number(textField(r.body, "expires_in") ?? "0") || 0;
  if (!fetchImpl) tokens.set(key, { token, expiresAt: Date.now() + Math.max(0, Math.min(3600, seconds - 300)) * 1000 });
  return { ok: true, value: token };
}

export function buildPathaoBooking(request: CourierBookingRequest, environment: ProviderEnvironment, token: string): ProviderRequest {
  return {
    provider: PROVIDER,
    operation: "create order",
    url: `${BASE_URL[environment]}/aladdin/api/v1/orders`,
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    json: {
      store_id: Number(process.env.PATHAO_STORE_ID),
      merchant_order_id: request.orderNumber,
      recipient_name: request.recipientName.slice(0, 100),
      recipient_phone: nationalPhone(request.recipientPhoneE164),
      recipient_address: request.address.slice(0, 220),
      ...PARCEL_DEFAULTS,
      item_quantity: Math.max(1, request.itemCount ?? 1),
      amount_to_collect: request.codAmountMinor / 100,
      special_instruction: request.note?.slice(0, 250) ?? "",
    },
    safeToRetry: false,
    secrets: [...secrets(), token],
  };
}

export const pathaoAdapter: CourierAdapter = {
  code: PROVIDER,
  name: "Pathao Courier",
  requiredEnv: REQUIRED_ENV,
  webhookEnv: "PATHAO_WEBHOOK_SECRET",
  environments: ["SANDBOX", "ACTIVE"],
  canCancel: false,
  cancelKind: "NONE",
  cancelNote: CANCEL_NOT_SUPPORTED,
  state: () => envAdapterState(REQUIRED_ENV, "Book this courier manually."),

  async check(call) {
    if (!canCall(pathaoAdapter, call)) return COURIER_UNCONFIGURED;
    const token = await accessToken(call.environment, call.fetch);
    if (!token.ok) return token;
    const r = await providerRequest({ provider: PROVIDER, operation: "list stores", url: `${BASE_URL[call.environment]}/aladdin/api/v1/stores`, headers: { Authorization: `Bearer ${token.value}` }, safeToRetry: true, secrets: [...secrets(), token.value] }, call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail };
    // The list is paginated (data.data), so the store id itself is not looked for here.
    const listed = Array.isArray(objectField(r.body, "data")?.data) || arrayField(r.body, "data").length > 0;
    if (!listed) return { ok: false, reason: "FAILED", detail: "The answer did not contain a store list." };
    return { ok: true, value: undefined };
  },

  async book(request, call) {
    if (!canCall(pathaoAdapter, call)) return COURIER_UNCONFIGURED;
    if (request.codAmountMinor % 100 !== 0) return { ok: false, reason: "FAILED", detail: "Pathao collects whole taka only. Book this order manually.", ambiguous: false };
    if (!/^\d+$/.test(process.env.PATHAO_STORE_ID ?? "")) return { ok: false, reason: "FAILED", detail: "PATHAO_STORE_ID must be a number.", ambiguous: false };
    const token = await accessToken(call.environment, call.fetch);
    if (!token.ok) return token;
    const r = await providerRequest(buildPathaoBooking(request, call.environment, token.value), call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail, ambiguous: r.ambiguous };
    const data = objectField(r.body, "data");
    const consignmentId = textField(data, "consignment_id");
    if (!consignmentId) return { ok: false, reason: "FAILED", detail: "No consignment ID in the answer.", ambiguous: true };
    return { ok: true, value: { trackingCode: consignmentId, consignmentId, chargeMinor: majorToMinor(data?.delivery_fee) ?? undefined } };
  },

  async track(trackingCode, call, consignmentId) {
    if (!canCall(pathaoAdapter, call)) return COURIER_UNCONFIGURED;
    const id = consignmentId || trackingCode;
    const token = await accessToken(call.environment, call.fetch);
    if (!token.ok) return token;
    const r = await providerRequest({ provider: PROVIDER, operation: "track", url: `${BASE_URL[call.environment]}/aladdin/api/v1/orders/${encodeURIComponent(id)}/info`, headers: { Authorization: `Bearer ${token.value}` }, safeToRetry: true, secrets: [...secrets(), token.value] }, call.fetch);
    if (!r.ok) return { ok: false, reason: "FAILED", detail: r.detail };
    const data = objectField(r.body, "data");
    const raw = textField(data, "order_status_slug") ?? textField(data, "order_status");
    if (!raw) return { ok: false, reason: "FAILED", detail: "The answer did not contain a status." };
    const at = textField(data, "updated_at");
    return { ok: true, value: [{ providerStatusRaw: raw, ...mapPathaoStatus(raw), occurredAt: providerTime(at, new Date()), externalId: `${id}:${raw.toLowerCase()}:${at ?? ""}`, snapshot: true }] };
  },

  async cancel(_trackingCode, call) {
    if (!canCall(pathaoAdapter, call)) return COURIER_UNCONFIGURED;
    return { ok: false, reason: "FAILED", detail: CANCEL_NOT_SUPPORTED, ambiguous: false };
  },

  // Pathao sends the shared secret itself in this header (not an HMAC of the body).
  verifyWebhook: (headers) => secretsMatch(headers.get("x-pathao-signature"), process.env.PATHAO_WEBHOOK_SECRET),

  parseWebhook(body, receivedAt) {
    const event = textField(body, "event");
    if (!event) return null;
    const consignmentId = textField(body, "consignment_id");
    if (!consignmentId) return { trackingCode: null, consignmentId: null, update: null };
    const at = textField(body, "timestamp") ?? textField(body, "updated_at");
    return {
      trackingCode: consignmentId,
      consignmentId,
      update: { providerStatusRaw: event, ...mapPathaoStatus(event), occurredAt: providerTime(at, receivedAt), externalId: `${consignmentId}:${event.toLowerCase()}:${at ?? ""}`, snapshot: false },
    };
  },
};
