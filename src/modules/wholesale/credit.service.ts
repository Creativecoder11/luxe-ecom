import "server-only";
import { z } from "zod";
import type { CreditEntryKind, PaymentMethod, Prisma } from "@/generated/prisma/client";
import { toCsv } from "@/lib/csv";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { minorDigits, parseMajorToMinor } from "@/lib/money";
import { recordAudit } from "@/modules/audit/service";
import { accountScope, repScope } from "@/modules/distribution/rep-scope";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertBusinessWide } from "@/modules/finance/scope";
import { assertCan, type Actor, type StaffActor } from "@/modules/identity/actor";
// Type only: order-workflow calls reverseCreditForOrderTx.
import type { WorkflowActor } from "@/modules/orders/order-workflow";
import { addDays, ageEntries, agingEntry, ALLOCATION_KEY, businessDateKey, businessDayStart, dateKeyOf, displayMinor, ENTRY_KIND_LABEL, formatBig, parseDateKey, unallocatedMinor } from "./rules";

type Tx = Prisma.TransactionClient;
const MODULE = "wholesale";
const ZERO = BigInt(0);

export interface LockedAccount {
  id: string;
  customerId: string;
  status: string;
  currency: string;
  balanceMinor: bigint;
  creditLimitMinor: bigint;
  minOrderMinor: bigint;
  paymentTermsDays: number;
}

/**
 * Locks an account until the transaction ends, so balance, limit and ledger are read and written by
 * one transaction at a time. Transactions that also lock an existing order lock the order first.
 */
export async function lockAccountTx(tx: Tx, businessId: string, accountId: string): Promise<LockedAccount> {
  const rows = await tx.$queryRaw<LockedAccount[]>`
    SELECT "id", "customerId", "status"::text AS "status", "currency", "balanceMinor", "creditLimitMinor", "minOrderMinor", "paymentTermsDays"
    FROM "wholesale_accounts" WHERE "id" = ${accountId} AND "businessId" = ${businessId} FOR UPDATE`;
  const row = rows[0];
  if (!row) throw new NotFoundError("Wholesale account");
  return { ...row, balanceMinor: BigInt(row.balanceMinor), creditLimitMinor: BigInt(row.creditLimitMinor), minOrderMinor: BigInt(row.minOrderMinor), paymentTermsDays: Number(row.paymentTermsDays) };
}

interface EntryInput {
  kind: CreditEntryKind;
  /** Signed: what is added to the balance owed. */
  amountMinor: bigint;
  orderId?: string | null;
  method?: PaymentMethod | null;
  reference?: string | null;
  note?: string | null;
  dueOn?: Date | null;
  recordedById?: string | null;
  idempotencyKey: string;
}

/** Appends an entry and moves the balance (the account must be locked). A repeated key changes nothing. */
async function postEntryTx(tx: Tx, businessId: string, account: LockedAccount, e: EntryInput): Promise<{ id: string; balanceAfterMinor: bigint; existing: boolean }> {
  const previous = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: e.idempotencyKey }, select: { id: true, accountId: true, balanceAfterMinor: true } });
  if (previous) {
    if (previous.accountId !== account.id) throw new ConflictError("This entry was already recorded on another account. Reload and try again.");
    return { id: previous.id, balanceAfterMinor: previous.balanceAfterMinor, existing: true };
  }
  const balanceAfterMinor = account.balanceMinor + e.amountMinor;
  displayMinor(balanceAfterMinor); // refuses a balance no screen could show
  const entry = await tx.creditLedgerEntry.create({
    data: {
      businessId,
      accountId: account.id,
      kind: e.kind,
      currency: account.currency,
      amountMinor: e.amountMinor,
      balanceAfterMinor,
      orderId: e.orderId ?? null,
      method: e.method ?? null,
      reference: e.reference || null,
      note: e.note || null,
      dueOn: e.dueOn ?? null,
      recordedById: e.recordedById ?? null,
      idempotencyKey: e.idempotencyKey,
      // Written under the lock, so entries sort in the order they moved the balance.
      createdAt: new Date(),
    },
    select: { id: true },
  });
  await tx.wholesaleAccount.update({ where: { id: account.id }, data: { balanceMinor: balanceAfterMinor } });
  account.balanceMinor = balanceAfterMinor;
  return { id: entry.id, balanceAfterMinor, existing: false };
}

/** Charges a wholesale order to a locked account (the caller checked the limit). Due after the account's terms. */
export async function chargeOrderTx(tx: Tx, actor: StaffActor, account: LockedAccount, order: { id: string; number: string; totalMinor: number }) {
  if (order.totalMinor <= 0) return null;
  const dueKey = addDays(businessDateKey(), account.paymentTermsDays);
  const entry = await postEntryTx(tx, actor.businessId, account, {
    kind: "CHARGE",
    amountMinor: BigInt(order.totalMinor),
    orderId: order.id,
    note: `Order ${order.number}`,
    dueOn: parseDateKey(dueKey),
    recordedById: actor.userId,
    idempotencyKey: `charge:${order.id}`,
  });
  if (!entry.existing) {
    await recordAudit(tx, actor, { action: "credit.charged", entityType: "WholesaleAccount", entityId: account.id, after: { entryId: entry.id, orderNumber: order.number, amountMinor: order.totalMinor, dueOn: dueKey, balanceAfterMinor: entry.balanceAfterMinor } });
  }
  return entry;
}

/**
 * Credits back what a CREDIT order no longer owes (cancellation, return to origin, completed return).
 * `amountMinor` null = everything still charged for the order. Never more than the charge less what
 * was already credited back. `eventKey` makes a repeated call for the same event a no-op.
 * Runs inside the order's own transaction and even while the module is switched off: the balance
 * must stay right. Payments already made stay on the account (the balance may go below zero).
 */
export async function reverseCreditForOrderTx(tx: Tx, orderId: string, amountMinor: number | null, reason: string, who: WorkflowActor, eventKey = "cancelled") {
  const businessId = who.kind === "staff" ? who.actor.businessId : who.businessId;
  const charge = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: `charge:${orderId}` }, select: { accountId: true, businessId: true, amountMinor: true } });
  if (!charge || charge.businessId !== businessId) return null;
  const account = await lockAccountTx(tx, businessId, charge.accountId);
  const credited = await tx.creditLedgerEntry.aggregate({ where: { orderId, kind: "RETURN" }, _sum: { amountMinor: true } });
  const left = charge.amountMinor + (credited._sum.amountMinor ?? ZERO);
  const wanted = amountMinor === null ? left : BigInt(amountMinor);
  const credit = wanted < left ? wanted : left;
  if (credit <= ZERO) return null;
  const recordedById = who.kind === "staff" ? who.actor.userId : null;
  const entry = await postEntryTx(tx, businessId, account, { kind: "RETURN", amountMinor: -credit, orderId, note: reason.slice(0, 300), recordedById, idempotencyKey: `return:${orderId}:${eventKey}` });
  if (entry.existing) return entry;
  const audit = { action: "credit.order_reversed", entityType: "WholesaleAccount", entityId: account.id, after: { entryId: entry.id, orderId, amountMinor: credit.toString(), balanceAfterMinor: entry.balanceAfterMinor.toString() }, reason: reason.slice(0, 300) };
  if (who.kind === "staff") await recordAudit(tx, who.actor, audit);
  else await tx.auditLog.create({ data: { businessId, actorType: who.kind === "customer" ? "CUSTOMER" : "SYSTEM", actorId: who.kind === "customer" ? who.userId : null, ...audit } });
  return entry;
}

/**
 * A refund of a CREDIT order was paid out. What a return or cancellation credited to the account has
 * now been handed over, so it stops being account credit. Never more than was credited and not yet
 * paid out; a goodwill refund without such a credit changes nothing. Idempotent per refund, and it
 * runs while the module is off: the balance must stay right.
 */
export async function recordCreditPayoutTx(tx: Tx, actor: Actor, refund: { id: string; number: string; orderId: string; businessId: string; amountMinor: number }) {
  const charge = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: `charge:${refund.orderId}` }, select: { accountId: true, businessId: true } });
  if (!charge || charge.businessId !== refund.businessId) return null;
  const account = await lockAccountTx(tx, refund.businessId, charge.accountId);
  const credited = await tx.creditLedgerEntry.aggregate({ where: { orderId: refund.orderId, kind: "RETURN" }, _sum: { amountMinor: true } });
  const paidOut = await tx.creditLedgerEntry.aggregate({ where: { orderId: refund.orderId, kind: "ADJUSTMENT", idempotencyKey: { startsWith: "refund:" } }, _sum: { amountMinor: true } });
  const left = -(credited._sum.amountMinor ?? ZERO) - (paidOut._sum.amountMinor ?? ZERO);
  const wanted = BigInt(refund.amountMinor);
  const amount = wanted < left ? wanted : left;
  if (amount <= ZERO) return null;
  const entry = await postEntryTx(tx, refund.businessId, account, { kind: "ADJUSTMENT", amountMinor: amount, orderId: refund.orderId, note: `Refund ${refund.number} paid out`, recordedById: actor.kind === "staff" ? actor.userId : null, idempotencyKey: `refund:${refund.id}` });
  if (!entry.existing) {
    await recordAudit(tx, actor, { action: "credit.refund_paid_out", entityType: "WholesaleAccount", entityId: account.id, after: { entryId: entry.id, refund: refund.number, orderId: refund.orderId, amountMinor: amount.toString(), balanceAfterMinor: entry.balanceAfterMinor.toString() } });
  }
  return entry;
}

// ── Staff operations (wholesale.credit) ────────────────────────────────────

async function enter(actor: StaffActor, permission: "wholesale.view" | "wholesale.credit") {
  assertCan(actor, permission);
  await assertModuleEnabled(actor.businessId, MODULE);
  if (permission !== "wholesale.view") await assertBusinessWide(actor);
}

/** The account, if the actor may see it (sales reps: their own dealers only). */
async function visibleAccount(actor: StaffActor, accountId: string) {
  const account = await db.wholesaleAccount.findFirst({
    where: { id: accountId, businessId: actor.businessId, AND: [accountScope(await repScope(actor))] },
    select: { id: true, customerId: true, companyName: true, currency: true, balanceMinor: true },
  });
  if (!account) throw new NotFoundError("Wholesale account");
  return account;
}

const positiveAmount = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const minor = parseMajorToMinor(v);
    if (minor === null || minor <= 0) {
      ctx.addIssue({ code: "custom", message: "Enter an amount like 5000 or 5000.50" });
      return z.NEVER;
    }
    return BigInt(minor);
  });

const limitSchema = z.object({
  creditLimit: z
    .string()
    .trim()
    .transform((v, ctx) => {
      const minor = parseMajorToMinor(v);
      if (minor === null || minor < 0) {
        ctx.addIssue({ code: "custom", message: "Enter an amount like 50000, or 0 for no credit" });
        return z.NEVER;
      }
      return BigInt(minor);
    }),
  reason: z.string().trim().min(3, "Enter a reason").max(300),
});

export async function setCreditLimit(actor: StaffActor, accountId: string, raw: unknown) {
  await enter(actor, "wholesale.credit");
  const input = limitSchema.parse(raw);
  await visibleAccount(actor, accountId);
  await db.$transaction(async (tx) => {
    const account = await lockAccountTx(tx, actor.businessId, accountId);
    await tx.wholesaleAccount.update({ where: { id: account.id }, data: { creditLimitMinor: input.creditLimit } });
    await recordAudit(tx, actor, { action: "credit.limit_changed", entityType: "WholesaleAccount", entityId: account.id, before: { creditLimitMinor: account.creditLimitMinor }, after: { creditLimitMinor: input.creditLimit }, reason: input.reason });
  });
}

const paymentSchema = z.object({
  amount: positiveAmount,
  method: z.enum(["CASH", "BANK"], { message: "Choose cash or bank transfer" }),
  reference: z.string().trim().max(120).optional().default(""),
  note: z.string().trim().max(300).optional().default(""),
  orderId: z.string().trim().optional().default(""),
  idempotencyKey: z.uuid(),
});

interface LockedOrder {
  id: string;
  number: string;
  customerId: string;
  paymentMethod: string;
  paymentStatus: string;
  status: string;
}

/** Locks an account's CREDIT order (before the account, like a cancellation does). */
async function lockCreditOrderTx(tx: Tx, businessId: string, customerId: string, orderId: string): Promise<LockedOrder> {
  const rows = await tx.$queryRaw<LockedOrder[]>`
    SELECT "id", "number", "customerId", "paymentMethod"::text AS "paymentMethod", "paymentStatus"::text AS "paymentStatus", "status"::text AS "status"
    FROM "orders" WHERE "id" = ${orderId} AND "businessId" = ${businessId} FOR UPDATE`;
  const order = rows[0];
  if (!order || order.customerId !== customerId || order.paymentMethod !== "CREDIT") throw new ValidationError("Choose one of this account's credit orders.", { orderId: "Choose a credit order" });
  return order;
}

async function orderOutstandingTx(tx: Tx, accountId: string, orderId: string): Promise<bigint> {
  const sum = await tx.creditLedgerEntry.aggregate({ where: { accountId, orderId }, _sum: { amountMinor: true } });
  return sum._sum.amountMinor ?? ZERO;
}

async function closeOrderPaymentTx(tx: Tx, actor: StaffActor, order: LockedOrder, to: "PAID" | "VOID", reference: string | null) {
  const updated = await tx.order.updateMany({ where: { id: order.id, paymentStatus: "PENDING" }, data: { paymentStatus: to } });
  if (updated.count !== 1) throw new ConflictError("This order's payment was just changed. Reload and try again.");
  await tx.payment.updateMany({ where: { orderId: order.id, method: "CREDIT", status: "PENDING" }, data: { status: to, ...(to === "PAID" ? { collectedAt: new Date() } : {}), ...(reference ? { reference } : {}) } });
  await recordAudit(tx, actor, { action: to === "PAID" ? "payment.credit_paid" : "payment.credit_void", entityType: "Order", entityId: order.id, before: { paymentStatus: "PENDING" }, after: { paymentStatus: to, orderNumber: order.number } });
}

/**
 * Money received from an account. With an order chosen, the payment is allocated to it, and the order
 * is marked paid once nothing is left on it. Without one it only lowers the balance.
 */
export async function recordAccountPayment(actor: StaffActor, accountId: string, raw: unknown): Promise<{ orderPaid: boolean }> {
  await enter(actor, "wholesale.credit");
  const input = paymentSchema.parse(raw);
  const visible = await visibleAccount(actor, accountId);
  return db.$transaction(async (tx) => {
    const order = input.orderId ? await lockCreditOrderTx(tx, actor.businessId, visible.customerId, input.orderId) : null;
    const account = await lockAccountTx(tx, actor.businessId, accountId);
    const idempotencyKey = `payment:${accountId}:${input.idempotencyKey}`;
    // A repeat of a payment already recorded: nothing is written, and the answer says whether its order is now paid.
    if (await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey }, select: { id: true } })) return { orderPaid: order?.paymentStatus === "PAID" };
    if (order) {
      if (order.paymentStatus !== "PENDING") throw new ValidationError("This order is not waiting for payment.", { orderId: "Not waiting for payment" });
      const outstanding = await orderOutstandingTx(tx, account.id, order.id);
      if (input.amount > outstanding) throw new ValidationError(`Only ${formatBig(outstanding > ZERO ? outstanding : ZERO, account.currency)} is left on ${order.number}. Record the rest as a separate payment.`, { amount: "More than the order owes" });
    }
    const entry = await postEntryTx(tx, actor.businessId, account, { kind: "PAYMENT", amountMinor: -input.amount, orderId: order?.id ?? null, method: input.method, reference: input.reference, note: input.note, recordedById: actor.userId, idempotencyKey });
    await recordAudit(tx, actor, { action: "credit.payment_recorded", entityType: "WholesaleAccount", entityId: account.id, after: { entryId: entry.id, amountMinor: input.amount, method: input.method, reference: input.reference || null, orderNumber: order?.number ?? null, balanceAfterMinor: entry.balanceAfterMinor } });
    if (order && (await orderOutstandingTx(tx, account.id, order.id)) <= ZERO) {
      await closeOrderPaymentTx(tx, actor, order, "PAID", input.reference || null);
      return { orderPaid: true };
    }
    return { orderPaid: false };
  }, HEAVY_TRANSACTION);
}

/**
 * Closes the payment of a CREDIT order that returns (not a last payment) brought to zero: paid when
 * something was allocated to it, void when nothing was.
 */
export async function settleCreditOrder(actor: StaffActor, accountId: string, orderId: string) {
  await enter(actor, "wholesale.credit");
  const visible = await visibleAccount(actor, accountId);
  return db.$transaction(async (tx) => {
    const order = await lockCreditOrderTx(tx, actor.businessId, visible.customerId, orderId);
    const account = await lockAccountTx(tx, actor.businessId, accountId);
    if (order.paymentStatus !== "PENDING") throw new DomainError("This order is not waiting for payment.", "NOT_PENDING");
    if ((await orderOutstandingTx(tx, account.id, order.id)) > ZERO) throw new DomainError("This order still has an amount to pay.", "STILL_OWING");
    const paid = await tx.creditLedgerEntry.count({ where: { accountId: account.id, orderId: order.id, OR: [{ kind: "PAYMENT" }, { kind: "ADJUSTMENT", idempotencyKey: { startsWith: ALLOCATION_KEY } }] } });
    await closeOrderPaymentTx(tx, actor, order, paid > 0 ? "PAID" : "VOID", null);
  }, HEAVY_TRANSACTION);
}

const allocationSchema = z.object({
  paymentEntryId: z.string().min(1, "Choose a payment"),
  orderId: z.string().min(1, "Choose an order"),
  amount: positiveAmount,
  idempotencyKey: z.uuid(),
});

/** What was already moved from a payment to orders: the positive halves carry no order. */
async function allocatedFromTx(tx: Tx | typeof db, accountId: string, paymentEntryId: string): Promise<bigint> {
  const sum = await tx.creditLedgerEntry.aggregate({ where: { accountId, orderId: null, kind: "ADJUSTMENT", idempotencyKey: { startsWith: `${ALLOCATION_KEY}${paymentEntryId}:` } }, _sum: { amountMinor: true } });
  return sum._sum.amountMinor ?? ZERO;
}

/**
 * Allocates a payment recorded without an order to one of the account's CREDIT orders.
 *
 * Ledger entries can never be changed, so setting an order on the old payment is not possible. The
 * allocation is two ADJUSTMENT entries instead: +amount without an order (takes it out of the payment)
 * and −amount on the order (covers its charge). Together they are zero, so the balance does not move;
 * cash reports and accounting count only the PAYMENT entry, so no money is counted twice. Both keys
 * start with the payment's entry id, which is how the unallocated rest of that payment is found.
 */
export async function allocatePayment(actor: StaffActor, accountId: string, raw: unknown): Promise<{ orderPaid: boolean }> {
  await enter(actor, "wholesale.credit");
  const input = allocationSchema.parse(raw);
  const visible = await visibleAccount(actor, accountId);
  return db.$transaction(async (tx) => {
    const order = await lockCreditOrderTx(tx, actor.businessId, visible.customerId, input.orderId);
    const account = await lockAccountTx(tx, actor.businessId, accountId);
    const payment = await tx.creditLedgerEntry.findFirst({ where: { id: input.paymentEntryId, accountId: account.id, businessId: actor.businessId, kind: "PAYMENT", orderId: null }, select: { id: true, amountMinor: true, reference: true, createdAt: true } });
    if (!payment) throw new ValidationError("Choose a payment that is not on an order.", { paymentEntryId: "Choose a payment" });
    const key = `${ALLOCATION_KEY}${payment.id}:${input.idempotencyKey}`;
    // A repeat of an allocation already made: nothing is written, and the answer says whether its order is now paid.
    if (await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: `${key}:in` }, select: { id: true } })) return { orderPaid: order.paymentStatus === "PAID" };
    if (order.paymentStatus !== "PENDING") throw new ValidationError("This order is not waiting for payment.", { orderId: "Not waiting for payment" });
    const left = unallocatedMinor(payment.amountMinor, await allocatedFromTx(tx, account.id, payment.id));
    if (input.amount > left) throw new ValidationError(`Only ${formatBig(left, account.currency)} of this payment is not allocated.`, { amount: "More than is left of the payment" });
    const outstanding = await orderOutstandingTx(tx, account.id, order.id);
    if (input.amount > outstanding) throw new ValidationError(`Only ${formatBig(outstanding > ZERO ? outstanding : ZERO, account.currency)} is left on ${order.number}.`, { amount: "More than the order owes" });
    const charge = await tx.creditLedgerEntry.findUnique({ where: { idempotencyKey: `charge:${order.id}` }, select: { dueOn: true } });
    const common = { kind: "ADJUSTMENT" as const, reference: payment.reference, recordedById: actor.userId };
    const note = `payment of ${businessDateKey(payment.createdAt)} to ${order.number}`;
    // Same due date as the charge, so reports that age by date alone keep the order's own age.
    const taken = await postEntryTx(tx, actor.businessId, account, { ...common, amountMinor: input.amount, dueOn: charge?.dueOn ?? null, note: `Allocated from ${note}`, idempotencyKey: `${key}:out` });
    const applied = await postEntryTx(tx, actor.businessId, account, { ...common, amountMinor: -input.amount, orderId: order.id, note: `Allocation of ${note}`, idempotencyKey: `${key}:in` });
    await recordAudit(tx, actor, { action: "credit.payment_allocated", entityType: "WholesaleAccount", entityId: account.id, after: { paymentEntryId: payment.id, takenEntryId: taken.id, appliedEntryId: applied.id, amountMinor: input.amount, orderNumber: order.number } });
    if ((await orderOutstandingTx(tx, account.id, order.id)) <= ZERO) {
      await closeOrderPaymentTx(tx, actor, order, "PAID", payment.reference);
      return { orderPaid: true };
    }
    return { orderPaid: false };
  }, HEAVY_TRANSACTION);
}

/** Payments without an order that still have something left to allocate, oldest first. */
export async function listUnallocatedPayments(actor: StaffActor, accountId: string) {
  await enter(actor, "wholesale.credit");
  await visibleAccount(actor, accountId);
  const base = { accountId, businessId: actor.businessId, orderId: null };
  const [payments, allocations] = await Promise.all([
    db.creditLedgerEntry.findMany({ where: { ...base, kind: "PAYMENT" }, orderBy: { createdAt: "asc" }, select: { id: true, amountMinor: true, method: true, reference: true, createdAt: true } }),
    db.creditLedgerEntry.findMany({ where: { ...base, kind: "ADJUSTMENT", idempotencyKey: { startsWith: ALLOCATION_KEY } }, select: { amountMinor: true, idempotencyKey: true } }),
  ]);
  const allocated = new Map<string, bigint>();
  for (const a of allocations) {
    const paymentId = a.idempotencyKey.slice(ALLOCATION_KEY.length).split(":")[0] ?? "";
    allocated.set(paymentId, (allocated.get(paymentId) ?? ZERO) + a.amountMinor);
  }
  return payments.map((p) => ({ ...p, leftMinor: unallocatedMinor(p.amountMinor, allocated.get(p.id) ?? ZERO) })).filter((p) => p.leftMinor > ZERO);
}

const adjustmentSchema = z.object({
  direction: z.enum(["increase", "decrease"], { message: "Choose increase or decrease" }),
  amount: positiveAmount,
  reason: z.string().trim().min(3, "Enter a reason").max(300),
  idempotencyKey: z.uuid(),
});

/** Correction of what an account owes, always with a reason (opening balance, write-off, rounding…). */
export async function recordAdjustment(actor: StaffActor, accountId: string, raw: unknown) {
  await enter(actor, "wholesale.credit");
  const input = adjustmentSchema.parse(raw);
  await visibleAccount(actor, accountId);
  await db.$transaction(async (tx) => {
    const account = await lockAccountTx(tx, actor.businessId, accountId);
    const amountMinor = input.direction === "increase" ? input.amount : -input.amount;
    const entry = await postEntryTx(tx, actor.businessId, account, { kind: "ADJUSTMENT", amountMinor, note: input.reason, recordedById: actor.userId, idempotencyKey: `adjustment:${accountId}:${input.idempotencyKey}` });
    if (entry.existing) return;
    await recordAudit(tx, actor, { action: "credit.adjusted", entityType: "WholesaleAccount", entityId: account.id, after: { entryId: entry.id, amountMinor, balanceAfterMinor: entry.balanceAfterMinor }, reason: input.reason });
  }, HEAVY_TRANSACTION);
}

// ── Ledger, statement and aging ────────────────────────────────────────────

export const LEDGER_PAGE_SIZE = 50;
const STATEMENT_LIMIT = 10_000;

export async function getLedger(actor: StaffActor, accountId: string, page = 1) {
  await enter(actor, "wholesale.view");
  await visibleAccount(actor, accountId);
  const current = Math.max(1, Math.floor(page));
  const where = { accountId, businessId: actor.businessId };
  const [rows, total] = await Promise.all([
    db.creditLedgerEntry.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (current - 1) * LEDGER_PAGE_SIZE, take: LEDGER_PAGE_SIZE, include: { order: { select: { id: true, number: true } } } }),
    db.creditLedgerEntry.count({ where }),
  ]);
  return { rows, total, page: current, pageCount: Math.max(1, Math.ceil(total / LEDGER_PAGE_SIZE)) };
}

export async function getAging(actor: StaffActor, accountId: string) {
  await enter(actor, "wholesale.view");
  await visibleAccount(actor, accountId);
  const rows = await db.creditLedgerEntry.findMany({ where: { accountId, businessId: actor.businessId }, orderBy: { createdAt: "asc" }, select: { amountMinor: true, orderId: true, dueOn: true, createdAt: true, idempotencyKey: true } });
  return ageEntries(rows.map(agingEntry), businessDateKey());
}

/** Business dates, both inclusive. Defaults to the last 90 days; a reversed range is put in order. */
export function statementRange(from: string | undefined, to: string | undefined): { from: string; to: string } {
  const today = businessDateKey();
  const end = to && parseDateKey(to) ? to : today;
  const start = from && parseDateKey(from) ? from : addDays(end, -90);
  return start <= end ? { from: start, to: end } : { from: end, to: start };
}

export async function getStatement(actor: StaffActor, accountId: string, range: { from: string; to: string }) {
  await enter(actor, "wholesale.view");
  const account = await visibleAccount(actor, accountId);
  const start = businessDayStart(range.from);
  const end = businessDayStart(addDays(range.to, 1));
  const base = { accountId, businessId: actor.businessId };
  const [before, entries] = await Promise.all([
    db.creditLedgerEntry.aggregate({ where: { ...base, createdAt: { lt: start } }, _sum: { amountMinor: true } }),
    db.creditLedgerEntry.findMany({ where: { ...base, createdAt: { gte: start, lt: end } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: STATEMENT_LIMIT, include: { order: { select: { id: true, number: true } } } }),
  ]);
  const openingMinor = before._sum.amountMinor ?? ZERO;
  const closingMinor = entries.reduce((n, e) => n + e.amountMinor, openingMinor);
  return { account, openingMinor, closingMinor, entries, truncated: entries.length === STATEMENT_LIMIT };
}

/** Exact decimal text for a BigInt amount ("-1250.50"). */
function majorText(minor: bigint, currency: string): string {
  const digits = minorDigits(currency);
  const negative = minor < ZERO;
  const text = (negative ? -minor : minor).toString().padStart(digits + 1, "0");
  const value = digits === 0 ? text : `${text.slice(0, -digits)}.${text.slice(-digits)}`;
  return negative ? `-${value}` : value;
}

/** Positive amounts as plain text; negatives as numbers, so the formula guard does not turn them into text. */
function csvAmount(minor: bigint, currency: string): string | number {
  displayMinor(minor);
  const text = majorText(minor, currency);
  return minor < ZERO ? Number(text) : text;
}

export async function exportStatementCsv(actor: StaffActor, accountId: string, range: { from: string; to: string }) {
  assertCan(actor, "reports.export");
  const s = await getStatement(actor, accountId, range);
  const c = s.account.currency;
  const row = (date: string, type: string, amountMinor: bigint | null, balance: bigint, extra: { order?: string; due?: string; method?: string; reference?: string; note?: string } = {}) => ({ date, type, amountMinor, balance, ...extra });
  const rows = [
    row(range.from, "Opening balance", null, s.openingMinor),
    ...s.entries.map((e) => row(businessDateKey(e.createdAt), ENTRY_KIND_LABEL[e.kind], e.amountMinor, e.balanceAfterMinor, { order: e.order?.number, due: e.dueOn ? dateKeyOf(e.dueOn) : "", method: e.method ?? "", reference: e.reference ?? "", note: e.note ?? "" })),
    row(range.to, "Closing balance", null, s.closingMinor),
  ];
  const csv = toCsv(rows, [
    { header: "date", value: (r) => r.date },
    { header: "type", value: (r) => r.type },
    { header: "order", value: (r) => r.order },
    { header: "due", value: (r) => r.due },
    { header: "method", value: (r) => r.method },
    { header: "reference", value: (r) => r.reference },
    { header: "note", value: (r) => r.note },
    { header: "amount", value: (r) => (r.amountMinor === null ? "" : csvAmount(r.amountMinor, c)) },
    { header: "balance", value: (r) => csvAmount(r.balance, c) },
    { header: "currency", value: () => c },
  ]);
  await db.$transaction((tx) => recordAudit(tx, actor, { action: "credit.statement_exported", entityType: "WholesaleAccount", entityId: accountId, after: { from: range.from, to: range.to, rows: s.entries.length } }));
  return { csv, companyName: s.account.companyName };
}

/** CREDIT orders waiting for payment, with what is left on each (payment form and order list). */
export async function listOpenCreditOrders(actor: StaffActor, accountId: string) {
  await enter(actor, "wholesale.view");
  const account = await visibleAccount(actor, accountId);
  const orders = await db.order.findMany({
    where: { businessId: actor.businessId, customerId: account.customerId, paymentMethod: "CREDIT", paymentStatus: "PENDING" },
    orderBy: { placedAt: "asc" },
    take: 200,
    select: { id: true, number: true, status: true, totalMinor: true, placedAt: true },
  });
  const sums = await db.creditLedgerEntry.groupBy({ by: ["orderId"], where: { accountId, orderId: { in: orders.map((o) => o.id) } }, _sum: { amountMinor: true } });
  return orders.map((o) => ({ ...o, outstandingMinor: sums.find((s) => s.orderId === o.id)?._sum.amountMinor ?? ZERO }));
}
