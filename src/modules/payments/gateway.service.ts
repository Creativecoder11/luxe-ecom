import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { env } from "@/lib/env";
import { ConflictError, DomainError, NotFoundError } from "@/lib/errors";
import { logger } from "@/lib/logging/logger";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { callableEnvironment, integrationsEnabled, type IntegrationCall } from "@/integrations/config";
import { getPaymentGateway, PAYMENT_GATEWAYS, type GatewayVerification, type PaymentGateway } from "@/integrations/payment";
import { recordAudit } from "@/modules/audit/service";
import type { SystemActor } from "@/modules/identity/actor";
import { onlinePaymentError, PAYABLE_ORDER_STATUSES, verifiedOutcome, type PayableOrder } from "./gateway.rules";

type Tx = Prisma.TransactionClient;

const INITIATE_LIMIT = { name: "gateway-pay:ip", limit: 20, windowSeconds: 10 * 60 };
const RETURN_LIMIT = { name: "gateway-return:ip", limit: 60, windowSeconds: 10 * 60 };

/**
 * Online payment of an existing website order.
 *
 * The newest payment of an order is its current one everywhere (shipping, COD, remittance), so an
 * attempt that may never finish must not become it: a GATEWAY payment is created with a createdAt just
 * before the COD payment and moves to now only when it is verified and replaces COD. An abandoned
 * attempt therefore never turns off cash collection.
 *
 * Only the gateway's own server answer (verify) can mark anything paid; browser returns and webhooks
 * just start a verification. Refunds are never automatic.
 */

export interface ConnectedGateway {
  gateway: PaymentGateway;
  call: IntegrationCall;
}

/** Gateways that may be used now. Empty (no query at all) unless integrations are enabled. */
export async function enabledGateways(businessId: string): Promise<ConnectedGateway[]> {
  if (!integrationsEnabled()) return [];
  const rows = await orIfTableMissing(
    (client) => client.integrationCredentialReference.findMany({ where: { businessId, kind: "PAYMENT", status: { in: ["SANDBOX", "ACTIVE"] }, verifiedAt: { not: null } }, select: { adapter: true, status: true } }),
    [],
  );
  return Object.values(PAYMENT_GATEWAYS).flatMap((gateway) => {
    const row = rows.find((r) => r.adapter === gateway.code);
    const environment = row ? callableEnvironment(row.status) : null;
    return environment && gateway.environments.includes(environment) && gateway.state().state === "CONFIGURED" ? [{ gateway, call: { environment } }] : [];
  });
}

export async function connectedGateway(businessId: string, code: string): Promise<ConnectedGateway | null> {
  if (!getPaymentGateway(code)) return null;
  return (await enabledGateways(businessId)).find((g) => g.gateway.code === code) ?? null;
}

const ORDER_SELECT = {
  id: true,
  number: true,
  publicToken: true,
  source: true,
  status: true,
  paymentMethod: true,
  paymentStatus: true,
  currency: true,
  totalMinor: true,
  _count: { select: { shipments: { where: { cancelledAt: null } }, payments: { where: { method: { in: ["CASH", "BANK"] }, status: "PAID" } } } },
} satisfies Prisma.OrderSelect;

type OrderRow = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

const asPayable = (o: OrderRow): PayableOrder => ({ source: o.source, status: o.status, paymentMethod: o.paymentMethod, paymentStatus: o.paymentStatus, currency: o.currency, totalMinor: o.totalMinor, hasLiveShipment: o._count.shipments > 0, hasAdvance: o._count.payments > 0 });

export interface OnlinePaymentOptions {
  publicToken: string;
  amountMinor: number;
  currency: string;
  gateways: { code: string; name: string; sandbox: boolean }[];
}

/** What the customer can pay with online, or null (then the page shows nothing). */
export async function getOnlinePaymentOptions(businessId: string, publicToken: string): Promise<OnlinePaymentOptions | null> {
  const gateways = await enabledGateways(businessId);
  if (gateways.length === 0) return null;
  const order = await db.order.findFirst({ where: { businessId, publicToken }, select: ORDER_SELECT });
  if (!order || onlinePaymentError(asPayable(order))) return null;
  return { publicToken: order.publicToken, amountMinor: order.totalMinor, currency: order.currency, gateways: gateways.map((g) => ({ code: g.gateway.code, name: g.gateway.name, sandbox: g.call.environment === "SANDBOX" })) };
}

const startSchema = z.object({
  publicToken: z.string().regex(/^[A-Za-z0-9_-]{20,64}$/),
  provider: z.string().max(40),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9-]{16,64}$/, "Please reload the page and try again"),
});

/** Deterministic and unguessable: the same submit always means the same attempt. At most 30 characters. */
function attemptId(publicToken: string, provider: string, key: string): string {
  return `gw${createHash("sha256").update(`${publicToken}:${provider}:${key}`).digest("hex").slice(0, 26)}`;
}

interface TransactionInput {
  businessId: string;
  paymentId: string;
  provider: string;
  kind: "INITIATE" | "CALLBACK" | "VERIFY" | "REFUND" | "RECONCILE";
  status: "PENDING" | "SUCCEEDED" | "FAILED";
  amountMinor: number;
  currency: string;
  providerRef?: string | null;
  signatureVerified?: boolean;
  detail?: Prisma.InputJsonObject;
  idempotencyKey: string;
}

/** Append-only; a repeated key is a no-op. Returns whether the row is new. */
export async function appendTransaction(client: Tx | typeof db, t: TransactionInput): Promise<boolean> {
  const created = await client.paymentTransaction.createMany({ data: [{ ...t, providerRef: t.providerRef ?? null }], skipDuplicates: true });
  return created.count === 1;
}

/** Starts (or resumes, for the same submit) an online payment. Returns the gateway's page. */
export async function startOnlinePayment(businessId: string, ip: string, raw: unknown): Promise<{ redirectUrl: string }> {
  const input = startSchema.parse(raw);
  const connected = await connectedGateway(businessId, input.provider);
  if (!connected) throw new DomainError("Online payment is not available. Please pay on delivery.", "UNCONFIGURED");
  await consumeRateLimit(db, INITIATE_LIMIT, ip);
  const { gateway, call } = connected;

  const order = await db.order.findFirst({
    where: { businessId, publicToken: input.publicToken },
    select: { ...ORDER_SELECT, contactName: true, contactPhoneE164: true, contactEmail: true, shippingAddress: true, payments: { orderBy: { createdAt: "asc" }, take: 1, select: { createdAt: true } } },
  });
  if (!order) throw new NotFoundError("Order");
  const problem = onlinePaymentError(asPayable(order));
  if (problem) throw new DomainError(problem, "NOT_PAYABLE");

  const paymentId = attemptId(order.publicToken, gateway.code, input.idempotencyKey);
  const common = { businessId, paymentId, provider: gateway.code, kind: "INITIATE" as const, amountMinor: order.totalMinor, currency: order.currency };
  const actor: SystemActor = { kind: "system", businessId, label: `payment gateway: ${gateway.code}` };
  try {
    await db.$transaction(async (tx) => {
      // An advance may have been recorded since the check above; both lock the order.
      await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${order.id} FOR UPDATE`;
      const advance = await tx.payment.findFirst({ where: { orderId: order.id, method: { in: ["CASH", "BANK"] }, status: "PAID" }, select: { id: true } });
      if (advance) throw new DomainError("Part of this order is already paid. Please pay the rest on delivery.", "NOT_PAYABLE");
      const oldest = order.payments[0]?.createdAt ?? new Date();
      await tx.payment.create({ data: { id: paymentId, orderId: order.id, method: "GATEWAY", status: "INITIATED", amountMinor: order.totalMinor, createdAt: new Date(oldest.getTime() - 1000) } });
      await appendTransaction(tx, { ...common, status: "PENDING", detail: { environment: call.environment }, idempotencyKey: `init:${paymentId}` });
      await recordAudit(tx, actor, { action: "payment.gateway_started", entityType: "Payment", entityId: paymentId, after: { orderNumber: order.number, provider: gateway.code, amountMinor: order.totalMinor } });
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    // The same submit again: hand back the page it already got.
    const started = await db.paymentTransaction.findUnique({ where: { idempotencyKey: `init-result:${paymentId}` }, select: { status: true, detail: true } });
    const url = started?.status === "SUCCEEDED" ? (started.detail as { redirectUrl?: unknown } | null)?.redirectUrl : null;
    if (typeof url === "string") return { redirectUrl: url };
    throw new ConflictError("This payment was already started. Reload the page and try again.");
  }

  const a = order.shippingAddress as { addressLine?: string; districtName?: string };
  const appUrl = env().APP_URL.replace(/\/+$/, "");
  const result = await gateway.initiate(
    {
      merchantRef: paymentId,
      orderNumber: order.number,
      amountMinor: order.totalMinor,
      currency: order.currency,
      customer: { name: order.contactName, phone: order.contactPhoneE164, email: order.contactEmail, address: a.addressLine ?? "-", city: a.districtName ?? "Dhaka" },
      returnUrl: `${appUrl}/payment/${gateway.code}/return/${paymentId}`,
      notifyUrl: `${appUrl}/api/webhooks/payment/${gateway.code}`,
    },
    call,
  );
  if (!result.ok) {
    await db.$transaction(async (tx) => {
      await appendTransaction(tx, { ...common, status: "FAILED", detail: { error: result.detail }, idempotencyKey: `init-result:${paymentId}` });
      await tx.payment.updateMany({ where: { id: paymentId, status: "INITIATED" }, data: { status: "FAILED" } });
    });
    throw new DomainError(`${gateway.name} could not start the payment. Nothing was charged. Please try again or pay on delivery.`, "GATEWAY_FAILED");
  }
  const { redirectUrl, providerRef } = result.value;
  await db.$transaction(async (tx) => {
    await appendTransaction(tx, { ...common, status: "SUCCEEDED", providerRef, detail: { redirectUrl }, idempotencyKey: `init-result:${paymentId}` });
    await tx.payment.updateMany({ where: { id: paymentId, status: "INITIATED" }, data: { status: "PENDING" } });
  });
  return { redirectUrl };
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export type VerifyOutcome = "paid" | "already_paid" | "refund_needed" | "mismatch" | "failed" | "pending" | "unreachable" | "not_found";

export interface VerifyResult {
  outcome: VerifyOutcome;
  message: string;
  publicToken: string | null;
}

export type VerifySource = "RETURN" | "WEBHOOK" | "STAFF";

async function findAttempt(businessId: string, provider: string, paymentId: string) {
  const payment = await db.payment.findFirst({
    where: { id: paymentId, method: "GATEWAY", order: { businessId }, paymentTransactions: { some: { provider, kind: "INITIATE" } } },
    select: { id: true, status: true, amountMinor: true, orderId: true, order: { select: ORDER_SELECT }, paymentTransactions: { where: { kind: "INITIATE", status: "SUCCEEDED" }, take: 1, select: { providerRef: true, currency: true } } },
  });
  return payment;
}

/**
 * Asks the gateway about one attempt and applies the answer. Safe to call any number of times, from any
 * source, at any time (duplicate, late, after a cancellation).
 */
export async function verifyOnlinePayment(businessId: string, provider: string, paymentId: string, source: VerifySource, options: { capture: boolean }): Promise<VerifyResult> {
  const payment = await findAttempt(businessId, provider, paymentId);
  if (!payment) return { outcome: "not_found", message: "Unknown payment.", publicToken: null };
  const publicToken = payment.order.publicToken;
  if (payment.status === "PAID" || payment.status === "REFUNDED") return { outcome: "already_paid", message: "This payment was already verified.", publicToken };
  const connected = await connectedGateway(businessId, provider);
  if (!connected) return { outcome: "unreachable", message: "The gateway is not connected, so nothing was checked.", publicToken };

  // A two-step gateway takes the money in verify: never for an order that cannot use it.
  const capture = options.capture && onlinePaymentError(asPayable(payment.order)) === null;
  const started = payment.paymentTransactions[0];
  const result = await connected.gateway.verify({ merchantRef: payment.id, providerRef: started?.providerRef ?? null, capture }, connected.call);
  if (!result.ok) {
    logger.warn({ provider, paymentId, source }, "gateway.verify_failed");
    return { outcome: "unreachable", message: `The gateway could not be asked: ${result.detail}`, publicToken };
  }
  return applyVerification(businessId, provider, payment.id, result.value, source);
}

async function applyVerification(businessId: string, provider: string, paymentId: string, v: GatewayVerification, source: VerifySource): Promise<VerifyResult> {
  const actor: SystemActor = { kind: "system", businessId, label: `payment gateway: ${provider}` };
  return db.$transaction(async (tx): Promise<VerifyResult> => {
    const ref =await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, select: { orderId: true } });
    // Serializes every change of this order's money (refunds lock the same row).
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${ref.orderId} FOR UPDATE`;
    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: paymentId },
      select: { id: true, status: true, amountMinor: true, orderId: true, order: { select: ORDER_SELECT }, paymentTransactions: { where: { kind: "INITIATE" }, take: 1, select: { currency: true } } },
    });
    const order = payment.order;
    const publicToken = order.publicToken;
    if (payment.status === "PAID" || payment.status === "REFUNDED") return { outcome: "already_paid", message: "This payment was already verified.", publicToken };
    const currency = payment.paymentTransactions[0]?.currency ?? order.currency;
    const common = { businessId, paymentId, provider, kind: "VERIFY" as const, amountMinor: payment.amountMinor, currency };
    const facts = { source, gatewayAmountMinor: v.amountMinor, gatewayCurrency: v.currency, refundRef: v.refundRef, risk: v.riskNote };

    if (v.state === "PENDING") return { outcome: "pending", message: "The gateway has not completed this payment.", publicToken };
    if (v.state === "FAILED") {
      const isNew = await appendTransaction(tx, { ...common, status: "FAILED", providerRef: v.transactionRef, detail: { ...facts, outcome: "FAILED" }, idempotencyKey: `verify:${paymentId}:failed` });
      const changed = await tx.payment.updateMany({ where: { id: paymentId, status: { in: ["INITIATED", "PENDING"] } }, data: { status: "FAILED" } });
      if (isNew && changed.count === 1) await recordAudit(tx, actor, { action: "payment.gateway_failed", entityType: "Payment", entityId: paymentId, after: { orderNumber: order.number, provider } });
      return { outcome: "failed", message: "The gateway says this payment failed or was cancelled.", publicToken };
    }

    const usedElsewhere = v.transactionRef ? (await tx.paymentTransaction.count({ where: { provider, kind: "VERIFY", status: "SUCCEEDED", providerRef: v.transactionRef, paymentId: { not: paymentId } } })) > 0 : false;
    const outcome = verifiedOutcome(v, { id: payment.id, amountMinor: payment.amountMinor, currency }, asPayable(order), usedElsewhere);

    if (outcome.kind === "MISMATCH") {
      const isNew = await appendTransaction(tx, { ...common, status: "FAILED", providerRef: v.transactionRef, detail: { ...facts, outcome: "MISMATCH", reason: outcome.reason }, idempotencyKey: `verify:${paymentId}:mismatch:${v.transactionRef ?? "none"}:${v.amountMinor ?? "none"}` });
      if (isNew) await recordAudit(tx, actor, { action: "payment.gateway_mismatch", entityType: "Payment", entityId: paymentId, after: { orderNumber: order.number, provider, reason: outcome.reason, expectedMinor: payment.amountMinor, gatewayAmountMinor: v.amountMinor, gatewayCurrency: v.currency } });
      return { outcome: "mismatch", message: outcome.reason, publicToken };
    }

    const transactionRef = v.transactionRef!;
    const apply = outcome.kind === "APPLY";
    const paid = await tx.payment.updateMany({
      where: { id: paymentId, status: { in: ["INITIATED", "PENDING", "FAILED"] } },
      // Only a payment that replaces COD becomes the order's current (newest) one.
      data: { status: "PAID", reference: transactionRef.slice(0, 120), ...(apply ? { createdAt: new Date() } : {}) },
    });
    if (paid.count !== 1) throw new ConflictError("This payment was just changed. Try again.");
    await appendTransaction(tx, { ...common, status: "SUCCEEDED", providerRef: transactionRef, detail: { ...facts, outcome: apply ? "PAID" : "REFUND_NEEDED", ...(apply ? {} : { reason: outcome.reason }) }, idempotencyKey: `verify:${paymentId}:paid` });

    if (!apply) {
      await recordAudit(tx, actor, { action: "payment.gateway_refund_needed", entityType: "Payment", entityId: paymentId, reason: outcome.reason, after: { orderNumber: order.number, provider, amountMinor: payment.amountMinor, transactionRef } });
      return { outcome: "refund_needed", message: outcome.reason, publicToken };
    }

    const orderUpdated = await tx.order.updateMany({
      where: { id: order.id, businessId, status: { in: [...PAYABLE_ORDER_STATUSES] }, paymentMethod: "COD", paymentStatus: "COD_UNPAID" },
      data: { paymentMethod: "GATEWAY", paymentStatus: "PAID" },
    });
    if (orderUpdated.count !== 1) throw new ConflictError("This order was just changed. Try again.");
    const voided = await tx.payment.updateMany({ where: { orderId: order.id, method: "COD", status: "COD_UNPAID" }, data: { status: "VOID" } });
    if (voided.count !== 1) throw new ConflictError("This order's payment was just changed. Try again.");
    await recordAudit(tx, actor, {
      action: "payment.gateway_paid",
      entityType: "Payment",
      entityId: paymentId,
      before: { paymentMethod: "COD", paymentStatus: "COD_UNPAID" },
      after: { orderNumber: order.number, paymentMethod: "GATEWAY", paymentStatus: "PAID", provider, amountMinor: payment.amountMinor, transactionRef, risk: v.riskNote },
    });
    await tx.outboxEvent.createMany({
      data: [{ businessId, type: "payment.received", payload: { orderId: order.id, paymentId, amountMinor: payment.amountMinor, currency }, idempotencyKey: `payment.received:${paymentId}` }],
      skipDuplicates: true,
    });
    return { outcome: "paid", message: "Payment verified.", publicToken };
  }, HEAVY_TRANSACTION);
}

/** The customer's browser came back. The parameters are only a hint; the gateway is always asked. */
export async function handlePaymentReturn(businessId: string, provider: string, paymentId: string, params: URLSearchParams, ip: string): Promise<VerifyResult> {
  const gateway = getPaymentGateway(provider);
  if (!gateway || !/^gw[0-9a-f]{26}$/.test(paymentId) || !(await connectedGateway(businessId, provider))) return { outcome: "not_found", message: "Unknown payment.", publicToken: null };
  await consumeRateLimit(db, RETURN_LIMIT, ip);
  return verifyOnlinePayment(businessId, provider, paymentId, "RETURN", { capture: gateway.returnOutcome(params) === "success" });
}
