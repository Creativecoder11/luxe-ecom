import "server-only";
import { z } from "zod";
import type { PaymentStatus, Prisma } from "@/generated/prisma/client";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { orIfTableMissing } from "@/lib/db/missing-table";
import { ConflictError, DomainError, NotFoundError } from "@/lib/errors";
import { logger } from "@/lib/logging/logger";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { recordAudit } from "@/modules/audit/service";
import { missingEnv, type StoredProviderStatus } from "@/integrations/config";
import { getPaymentGateway, PAYMENT_GATEWAYS } from "@/integrations/payment";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { assertOrderInScope, orderScopeWhere } from "@/modules/identity/scope";
import { appendTransaction, connectedGateway, enabledGateways, verifyOnlinePayment, type VerifyResult } from "./gateway.service";
import { completeGatewayRefundTx, failGatewayRefundTx } from "./refund.service";

export const GATEWAY_PAGE_SIZE = 50;
const RECHECK_LIMIT = { name: "gateway:recheck", limit: 60, windowSeconds: 10 * 60 };

// ---------------------------------------------------------------------------
// Refund through the gateway
// ---------------------------------------------------------------------------

export interface GatewayRefundOutcome {
  state: "SUCCEEDED" | "PENDING";
  message: string;
}

const refundSelect = {
  id: true, number: true, status: true, method: true, amountMinor: true, currency: true, reason: true, orderId: true, paymentId: true, businessId: true,
  payment: { select: { id: true, status: true, paymentTransactions: { where: { kind: "VERIFY", status: "SUCCEEDED" }, orderBy: { createdAt: "desc" }, take: 1, select: { provider: true, providerRef: true, detail: true } } } },
} as const satisfies Prisma.RefundSelect;

async function loadRefund(actor: StaffActor, refundId: string) {
  const refund = await db.refund.findFirst({ where: { id: refundId, businessId: actor.businessId }, select: refundSelect });
  if (!refund) throw new NotFoundError("Refund");
  await assertOrderInScope(actor, refund.orderId);
  if (refund.method !== "GATEWAY") throw new DomainError("This refund is not paid out through a gateway.", "NOT_GATEWAY_REFUND");
  const verified = refund.payment?.paymentTransactions[0];
  if (!refund.paymentId || !verified?.providerRef) throw new DomainError("This refund has no verified online payment.", "NO_VERIFIED_PAYMENT");
  return { refund, paymentId: refund.paymentId, provider: verified.provider, transactionRef: verified.providerRef, refundRef: textOf(verified.detail, "refundRef") };
}

function textOf(detail: Prisma.JsonValue, key: string): string | null {
  const value = detail && typeof detail === "object" && !Array.isArray(detail) ? detail[key] : null;
  return typeof value === "string" ? value : null;
}

const startKey = (refundId: string) => `refund:${refundId}:start`;
const resultKey = (refundId: string) => `refund:${refundId}:result`;

async function complete(refundId: string, providerRef: string) {
  return db.$transaction((tx) => completeGatewayRefundTx(tx, { refundId, providerRef }), HEAVY_TRANSACTION);
}

/**
 * Sends one approved refund to the gateway, at most once. A REFUND transaction is committed before the
 * call; while it has no result nothing is sent again, and staff settle an unclear answer from the
 * gateway's own panel (resolveGatewayRefund).
 */
export async function refundViaGateway(actor: StaffActor, refundId: string): Promise<GatewayRefundOutcome> {
  assertCan(actor, "payments.refund");
  const { refund, paymentId, provider, transactionRef, refundRef } = await loadRefund(actor, refundId);
  const common = { businessId: actor.businessId, paymentId, provider, kind: "REFUND" as const, amountMinor: refund.amountMinor, currency: refund.currency };

  // A gateway success that was not recorded on the refund is only recorded now; nothing is sent again.
  const earlier = await db.paymentTransaction.findUnique({ where: { idempotencyKey: resultKey(refund.id) }, select: { status: true, providerRef: true } });
  if (earlier?.status === "SUCCEEDED" && earlier.providerRef) {
    await complete(refund.id, earlier.providerRef);
    return { state: "SUCCEEDED", message: "The gateway had already paid this refund; it is recorded now." };
  }
  if (refund.status !== "PENDING") throw new DomainError("This refund is already closed.", "CLOSED");
  if (refund.payment?.status !== "PAID") throw new DomainError("The online payment is not in a refundable state.", "NOT_PAID");
  const connected = await connectedGateway(actor.businessId, provider);
  if (!connected) throw new DomainError("The gateway is not connected. Nothing was sent.", "UNCONFIGURED");

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${refund.orderId} FOR UPDATE`;
    const still = await tx.refund.findFirst({ where: { id: refund.id, status: "PENDING" }, select: { id: true } });
    if (!still) throw new ConflictError("This refund was just changed by someone else. Reload and try again.");
    const isNew = await appendTransaction(tx, { ...common, status: "PENDING", idempotencyKey: startKey(refund.id) });
    if (!isNew) throw new DomainError("This refund was already sent to the gateway. Check the gateway's panel and record what happened.", "ALREADY_SENT");
    await recordAudit(tx, actor, { action: "refund.gateway_sent", entityType: "Refund", entityId: refund.id, after: { number: refund.number, provider, amountMinor: refund.amountMinor } });
  }, HEAVY_TRANSACTION);

  let result: Awaited<ReturnType<typeof connected.gateway.refund>>;
  try {
    result = await connected.gateway.refund({ refundId: refund.id, transactionRef, refundRef, amountMinor: refund.amountMinor, currency: refund.currency, reason: `${refund.number}: ${refund.reason}` }, connected.call);
  } catch (error) {
    logger.error({ refundId: refund.id, provider, err: error instanceof Error ? error.name : "unknown" }, "gateway.refund_threw");
    result = { ok: false, reason: "FAILED", detail: "Unexpected error.", ambiguous: true };
  }

  if (!result.ok) {
    const { detail, ambiguous } = result;
    if (ambiguous) throw new DomainError(`The gateway gave no clear answer (${detail}) and may have paid the refund. It is not sent again: check the gateway's panel and record what happened.`, "REFUND_UNCLEAR");
    await db.$transaction(async (tx) => {
      await appendTransaction(tx, { ...common, status: "FAILED", detail: { error: detail }, idempotencyKey: resultKey(refund.id) });
      await failGatewayRefundTx(tx, { refundId: refund.id, failure: detail });
    }, HEAVY_TRANSACTION);
    throw new DomainError(`The gateway refused the refund: ${detail} Nothing was paid out; request a new refund.`, "REFUND_REFUSED");
  }

  const { state, providerRef } = result.value;
  if (state === "PENDING") {
    // Not SUCCEEDED yet, and the result key stays free for the final answer.
    await appendTransaction(db, { ...common, status: "PENDING", providerRef, detail: { note: "Accepted by the gateway, not finished yet" }, idempotencyKey: `refund:${refund.id}:accepted` });
    return { state, message: "The gateway accepted the refund but has not finished it. Record the result when its panel shows it." };
  }
  try {
    await appendTransaction(db, { ...common, status: "SUCCEEDED", providerRef, idempotencyKey: resultKey(refund.id) });
    await complete(refund.id, providerRef);
  } catch (error) {
    logger.error({ refundId: refund.id, provider, providerRef, err: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "gateway.refunded_but_not_recorded");
    throw new DomainError(`The gateway paid the refund (reference ${providerRef}) but it could not be recorded here. Send it again to finish recording: it is not paid twice.`, "REFUNDED_NOT_RECORDED");
  }
  return { state, message: "The gateway paid the refund." };
}

const resolveSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("paid"), providerRef: z.string().trim().min(3, "Enter the gateway's refund reference").max(120) }),
  z.object({ outcome: z.literal("not_paid"), reason: z.string().trim().min(3, "Say how you checked").max(200) }),
]);

/** Staff record what the gateway's own panel shows for a refund with no final answer. Makes no network call. */
export async function resolveGatewayRefund(actor: StaffActor, refundId: string, raw: unknown) {
  assertCan(actor, "payments.refund");
  assertCan(actor, "payments.reconcile");
  const input = resolveSchema.parse(raw);
  const { refund, paymentId, provider } = await loadRefund(actor, refundId);
  const started = await db.paymentTransaction.findUnique({ where: { idempotencyKey: startKey(refund.id) }, select: { createdAt: true } });
  if (!started) throw new DomainError("This refund was not sent to the gateway yet.", "NOT_SENT");
  if (Date.now() - started.createdAt.getTime() < 2 * 60_000) throw new DomainError("The refund may still be running. Wait two minutes and try again.", "REFUND_RUNNING");
  const common = { businessId: actor.businessId, paymentId, provider, kind: "RECONCILE" as const, amountMinor: refund.amountMinor, currency: refund.currency };
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "orders" WHERE "id" = ${refund.orderId} FOR UPDATE`;
    const result = await tx.paymentTransaction.findUnique({ where: { idempotencyKey: resultKey(refund.id) }, select: { id: true } });
    if (result) throw new DomainError("The gateway already gave a final answer for this refund.", "HAS_RESULT");
    const still = await tx.refund.findFirst({ where: { id: refund.id, status: "PENDING" }, select: { id: true } });
    if (!still) throw new ConflictError("This refund was just changed by someone else. Reload and try again.");
    if (input.outcome === "paid") {
      await appendTransaction(tx, { ...common, status: "SUCCEEDED", providerRef: input.providerRef, detail: { recordedBy: actor.userId, refundId: refund.id, source: "gateway panel" }, idempotencyKey: resultKey(refund.id) });
      await completeGatewayRefundTx(tx, { refundId: refund.id, providerRef: input.providerRef });
    } else {
      await appendTransaction(tx, { ...common, status: "FAILED", detail: { recordedBy: actor.userId, refundId: refund.id, reason: input.reason }, idempotencyKey: resultKey(refund.id) });
      await failGatewayRefundTx(tx, { refundId: refund.id, failure: input.reason });
    }
    await recordAudit(tx, actor, { action: "refund.gateway_resolved", entityType: "Refund", entityId: refund.id, after: { number: refund.number, outcome: input.outcome, providerRef: input.outcome === "paid" ? input.providerRef : null }, reason: input.outcome === "not_paid" ? input.reason : null });
  }, HEAVY_TRANSACTION);
}

// ---------------------------------------------------------------------------
// Reconciliation
// ---------------------------------------------------------------------------

/** Asks the gateway again about one payment. Never takes money: only what the gateway already has counts. */
export async function recheckGatewayPayment(actor: StaffActor, paymentId: string): Promise<VerifyResult> {
  assertCan(actor, "payments.reconcile");
  const payment = await db.payment.findFirst({
    where: { id: paymentId, method: "GATEWAY", order: { businessId: actor.businessId } },
    select: { id: true, orderId: true, amountMinor: true, order: { select: { number: true, currency: true } }, paymentTransactions: { where: { kind: "INITIATE" }, take: 1, select: { provider: true } } },
  });
  const provider = payment?.paymentTransactions[0]?.provider;
  if (!payment || !provider) throw new NotFoundError("Online payment");
  await assertOrderInScope(actor, payment.orderId);
  await consumeRateLimit(db, RECHECK_LIMIT, actor.businessId);
  const result = await verifyOnlinePayment(actor.businessId, provider, payment.id, "STAFF", { capture: false });
  await db.$transaction((tx) => recordAudit(tx, actor, { action: "payment.gateway_rechecked", entityType: "Payment", entityId: payment.id, after: { orderNumber: payment.order.number, provider, outcome: result.outcome } }));
  return result;
}

export interface GatewayState {
  code: string;
  name: string;
  status: StoredProviderStatus;
  /** Calls are possible now. */
  connected: boolean;
  /** Why it is not connected; null when it is. */
  reason: string | null;
  missingEnv: string[];
  verifiedAt: Date | null;
  lastCheckAt: Date | null;
  lastCheckError: string | null;
}

/** Every gateway with its honest state. Makes no network call. */
export async function listGatewayStates(actor: StaffActor): Promise<GatewayState[]> {
  if (!can(actor, "payments.view")) assertCan(actor, "payments.reconcile");
  const [rows, enabled] = await Promise.all([
    orIfTableMissing((client) => client.integrationCredentialReference.findMany({ where: { businessId: actor.businessId, kind: "PAYMENT" } }), []),
    enabledGateways(actor.businessId),
  ]);
  return Object.values(PAYMENT_GATEWAYS).map((gateway) => {
    const row = rows.find((r) => r.adapter === gateway.code);
    const state = gateway.state();
    const stored = row?.status ?? "UNCONFIGURED";
    const connected = enabled.some((g) => g.gateway.code === gateway.code);
    const status = stored === "DISABLED" || state.state === "CONFIGURED" ? stored : "UNCONFIGURED";
    const reason = connected ? null : stored === "DISABLED" ? "Switched off by staff." : state.state === "UNCONFIGURED" ? state.reason : stored === "SANDBOX" ? "A sandbox is not used in production." : "Credentials are set. Check the connection and switch it on.";
    return { code: gateway.code, name: gateway.name, status, connected, reason, missingEnv: missingEnv(gateway.requiredEnv), verifiedAt: row?.verifiedAt ?? null, lastCheckAt: row?.lastCheckAt ?? null, lastCheckError: row?.lastCheckError ?? null };
  });
}

export interface OrderGatewayAttempt {
  id: string;
  gateway: string;
  status: PaymentStatus;
  amountMinor: number;
  startedAt: Date;
  lastStep: { kind: string; status: string; at: Date } | null;
  reference: string | null;
  flag: GatewayFlag;
  flagNote: string | null;
}

/** Online payment attempts of one order, newest first. Empty before the migration and for orders without any. */
export async function listOrderGatewayAttempts(actor: StaffActor, orderId: string): Promise<OrderGatewayAttempt[]> {
  assertCan(actor, "payments.view");
  await assertOrderInScope(actor, orderId);
  const rows = await orIfTableMissing(
    (client) =>
      client.paymentTransaction.findMany({
        where: { businessId: actor.businessId, payment: { orderId, order: { businessId: actor.businessId } } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { paymentId: true, provider: true, kind: true, status: true, detail: true, createdAt: true, payment: { select: { status: true, amountMinor: true, reference: true } } },
      }),
    [],
  );
  const byPayment = new Map<string, typeof rows>();
  for (const row of rows) byPayment.set(row.paymentId, [...(byPayment.get(row.paymentId) ?? []), row]);
  return [...byPayment.entries()]
    .flatMap(([id, steps]): OrderGatewayAttempt[] => {
      const started = steps[0];
      if (!started) return [];
      const last = steps.at(-1);
      const { status, amountMinor, reference } = started.payment;
      return [{ id, gateway: getPaymentGateway(started.provider)?.name ?? started.provider, status, amountMinor, reference, startedAt: started.createdAt, lastStep: last ? { kind: last.kind, status: last.status, at: last.createdAt } : null, ...flagOf(status, steps.filter((t) => t.kind === "VERIFY").at(-1)?.detail ?? null) }];
    })
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
}

/** What the gateway's last answer means for staff. */
function flagOf(paymentStatus: PaymentStatus, detail: Prisma.JsonValue): { flag: GatewayFlag; flagNote: string | null } {
  const outcome = textOf(detail, "outcome");
  const risk = textOf(detail, "risk");
  const flag: GatewayFlag = outcome === "REFUND_NEEDED" && paymentStatus === "PAID" ? "REFUND_NEEDED" : outcome === "MISMATCH" ? "MISMATCH" : risk ? "RISK" : null;
  return { flag, flagNote: flag === "RISK" ? risk : flag ? textOf(detail, "reason") : null };
}

export interface GatewayPaymentFilters {
  view?: string;
  q?: string;
  page?: number;
}

export type GatewayFlag = "REFUND_NEEDED" | "MISMATCH" | "RISK" | null;

export async function listGatewayPayments(actor: StaffActor, filters: GatewayPaymentFilters) {
  assertCan(actor, "payments.reconcile");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const q = filters.q?.trim();
  const flagged = (outcome: string): Prisma.PaymentWhereInput => ({ paymentTransactions: { some: { kind: "VERIFY", detail: { path: ["outcome"], equals: outcome } } } });
  const order: Prisma.OrderWhereInput = { AND: [{ businessId: actor.businessId }, await orderScopeWhere(actor), ...(q ? [{ number: { contains: q, mode: "insensitive" as const } }] : [])] };
  const view: Prisma.PaymentWhereInput =
    filters.view === "mismatch" ? flagged("MISMATCH")
    : filters.view === "refund" ? { status: "PAID", ...flagged("REFUND_NEEDED") }
    : filters.view === "open" ? { status: { in: ["INITIATED", "PENDING"] } }
    : filters.view === "paid" ? { status: { in: ["PAID", "REFUNDED"] } }
    : {};
  const base: Prisma.PaymentWhereInput = { method: "GATEWAY", order };
  const where: Prisma.PaymentWhereInput = { AND: [base, view] };
  const [rows, total, mismatches, refundNeeded, refunds] = await Promise.all([
    db.payment.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * GATEWAY_PAGE_SIZE,
      take: GATEWAY_PAGE_SIZE,
      select: {
        id: true, status: true, amountMinor: true, reference: true, updatedAt: true,
        order: { select: { id: true, number: true, status: true, paymentStatus: true, currency: true } },
        paymentTransactions: { orderBy: { createdAt: "asc" }, select: { id: true, provider: true, kind: true, status: true, amountMinor: true, providerRef: true, detail: true, createdAt: true } },
      },
    }),
    db.payment.count({ where }),
    db.payment.count({ where: { AND: [base, flagged("MISMATCH")] } }),
    db.payment.count({ where: { AND: [base, { status: "PAID" }, flagged("REFUND_NEEDED")] } }),
    db.refund.findMany({
      where: { businessId: actor.businessId, method: "GATEWAY", status: "PENDING", order },
      orderBy: { createdAt: "asc" },
      take: 100,
      select: { id: true, number: true, amountMinor: true, currency: true, reason: true, createdAt: true, order: { select: { id: true, number: true } }, payment: { select: { paymentTransactions: { where: { kind: "INITIATE" }, take: 1, select: { provider: true } } } } },
    }),
  ]);
  const refundRows = refunds.length
    ? await db.paymentTransaction.findMany({ where: { businessId: actor.businessId, idempotencyKey: { in: refunds.flatMap((r) => [startKey(r.id), resultKey(r.id)]) } }, select: { idempotencyKey: true, createdAt: true } })
    : [];
  const sentAt = (key: string) => refundRows.find((t) => t.idempotencyKey === key)?.createdAt ?? null;
  return {
    rows: rows.map((p) => {
      const verify = p.paymentTransactions.filter((t) => t.kind === "VERIFY");
      return {
        id: p.id,
        status: p.status,
        amountMinor: p.amountMinor,
        reference: p.reference,
        updatedAt: p.updatedAt,
        order: p.order,
        provider: p.paymentTransactions[0]?.provider ?? null,
        ...flagOf(p.status, verify.at(-1)?.detail ?? null),
        transactions: p.paymentTransactions.map((t) => ({ id: t.id, kind: t.kind, status: t.status, amountMinor: t.amountMinor, providerRef: t.providerRef, createdAt: t.createdAt })),
      };
    }),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / GATEWAY_PAGE_SIZE)),
    mismatches,
    refundNeeded,
    refunds: refunds.map(({ payment, ...r }) => ({ ...r, provider: payment?.paymentTransactions[0]?.provider ?? null, sentAt: sentAt(startKey(r.id)), gatewayPaid: sentAt(resultKey(r.id)) !== null })),
  };
}
