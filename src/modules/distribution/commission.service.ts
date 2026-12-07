import "server-only";
import { z } from "zod";
import type { CommissionStatus, OrderStatus, Prisma } from "@/generated/prisma/client";
import { toCsv } from "@/lib/csv";
import { db, HEAVY_TRANSACTION } from "@/lib/db/client";
import { ConflictError, DomainError, NotFoundError, ValidationError } from "@/lib/errors";
import { minorDigits } from "@/lib/money";
import { approvalRequired, assertApprovedTx } from "@/modules/approvals/requirement";
import { recordAudit } from "@/modules/audit/service";
import { assertModuleEnabled } from "@/modules/features/flags";
import { assertBusinessWide } from "@/modules/finance/scope";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { businessDateKey } from "@/modules/wholesale/rules";
import { commissionScope, repScope } from "./rep-scope";
import { basisPointsToPercent, canMoveCommission, COMMISSION_APPROVABLE, COMMISSION_LOST, COMMISSION_REVERSIBLE, COMMISSION_STATUS_LABEL, commissionAmount, commissionBase, commissionBaseAfterReturns } from "./rules";

const MODULE = "sales-reps";
export const COMMISSIONS_PAGE_SIZE = 50;
/** Orders handled by one run; the next run continues. */
const RUN_LIMIT = 500;

async function enter(actor: StaffActor, permission: "distribution.view" | "commissions.approve") {
  assertCan(actor, permission);
  await assertModuleEnabled(actor.businessId, MODULE);
  if (permission !== "distribution.view") await assertBusinessWide(actor);
}

/** Order fields the commission base is worked out from, with the units given back for money or credit. */
const BASE_SELECT = {
  subtotalMinor: true,
  discountMinor: true,
  taxMinor: true,
  pricesIncludeTax: true,
  items: { select: { quantity: true, lineTotalMinor: true, returnItems: { where: { returnRequest: { status: "COMPLETED", resolution: { in: ["REFUND", "STORE_CREDIT"] } } }, select: { quantity: true } } } },
} satisfies Prisma.OrderSelect;

type BaseOrder = Prisma.OrderGetPayload<{ select: typeof BASE_SELECT }>;

/** Base for what the customer kept. An exchange or a return without a refund does not lower it. */
function currentBase(o: BaseOrder): number {
  return commissionBaseAfterReturns(commissionBase(o), o.items.map((i) => ({ lineTotalMinor: i.lineTotalMinor, quantity: i.quantity, returned: i.returnItems.reduce((n, r) => n + r.quantity, 0) })));
}

/**
 * Accrues commission on delivered wholesale orders whose quote has a sales rep (each order once: the
 * order id is unique), lowers unpaid entries of partly returned orders to what the customer kept, and
 * reverses entries whose order was cancelled or fully returned since. The rep's rate at accrual is
 * stored on the entry. A paid entry is never lowered for a partial return (the list flags what to recover), but it
 * is reversed, reference kept, when its order is cancelled or fully returned. A rep made inactive later still earns
 * on orders their quotes won; no rule says otherwise.
 */
export async function accrueCommissions(actor: StaffActor): Promise<{ accrued: number; reduced: number; reversed: number; more: boolean }> {
  await enter(actor, "commissions.approve");
  return db.$transaction(async (tx) => {
    const orders = await tx.order.findMany({
      where: { businessId: actor.businessId, source: "WHOLESALE", status: { in: [...COMMISSION_APPROVABLE] }, commissionEntry: null, quote: { is: { salesRepId: { not: null } } } },
      orderBy: { deliveredAt: "asc" },
      take: RUN_LIMIT,
      select: { id: true, number: true, ...BASE_SELECT, quote: { select: { salesRep: { select: { id: true, commissionBasisPoints: true } } } } },
    });
    const rows = orders.flatMap((o) => {
      const rep = o.quote?.salesRep;
      if (!rep) return [];
      const baseMinor = currentBase(o);
      return [{ businessId: actor.businessId, salesRepId: rep.id, orderId: o.id, baseMinor, basisPoints: rep.commissionBasisPoints, amountMinor: commissionAmount(baseMinor, rep.commissionBasisPoints) }];
    });
    const created = rows.length ? await tx.commissionEntry.createMany({ data: rows, skipDuplicates: true }) : { count: 0 };

    const partly = await tx.commissionEntry.findMany({
      where: { businessId: actor.businessId, status: { in: ["ACCRUED", "APPROVED"] }, order: { status: "PARTIALLY_RETURNED" } },
      select: { id: true, status: true, baseMinor: true, basisPoints: true, amountMinor: true, order: { select: { number: true, ...BASE_SELECT } } },
    });
    let reduced = 0;
    for (const e of partly) {
      const baseMinor = currentBase(e.order);
      if (baseMinor === e.baseMinor) continue;
      const amountMinor = commissionAmount(baseMinor, e.basisPoints);
      const updated = await tx.commissionEntry.updateMany({ where: { id: e.id, status: e.status, baseMinor: e.baseMinor }, data: { baseMinor, amountMinor } });
      if (updated.count !== 1) continue;
      reduced += 1;
      await recordAudit(tx, actor, { action: "commission.reduced", entityType: "CommissionEntry", entityId: e.id, before: { status: e.status, baseMinor: e.baseMinor, amountMinor: e.amountMinor }, after: { baseMinor, amountMinor, orderNumber: e.order.number }, reason: "Part of the order was returned" });
    }

    const lost = await tx.commissionEntry.findMany({ where: { businessId: actor.businessId, status: { not: "REVERSED" }, order: { status: { in: [...COMMISSION_LOST] } } }, take: RUN_LIMIT, select: { id: true, status: true, amountMinor: true, order: { select: { number: true, status: true } } } });
    let reversed = 0;
    for (const e of lost) {
      const updated = await tx.commissionEntry.updateMany({ where: { id: e.id, status: e.status }, data: { status: "REVERSED" } });
      if (updated.count !== 1) continue;
      reversed += 1;
      await recordAudit(tx, actor, { action: "commission.reversed", entityType: "CommissionEntry", entityId: e.id, before: { status: e.status, amountMinor: e.amountMinor }, after: { status: "REVERSED" }, reason: `${e.order.number} ${ORDER_STATUS_LABEL[e.order.status] ?? e.order.status}` });
    }
    if (created.count || reversed) await recordAudit(tx, actor, { action: "commission.accrued", entityType: "CommissionEntry", after: { accrued: created.count, reversed, orders: orders.map((o) => o.number) } });
    return { accrued: created.count, reduced, reversed, more: orders.length === RUN_LIMIT || lost.length === RUN_LIMIT };
  }, HEAVY_TRANSACTION);
}

const moveSchema = z.object({
  to: z.enum(["APPROVED", "PAID", "REVERSED"]),
  reference: z.string().trim().max(120).optional().default(""),
  reason: z.string().trim().max(300).optional().default(""),
});

export async function moveCommission(actor: StaffActor, id: string, raw: unknown) {
  await enter(actor, "commissions.approve");
  const input = moveSchema.parse(raw);
  if (input.to === "PAID" && !input.reference) throw new ValidationError("Enter the payment reference.", { reference: "Enter a reference" });
  if (input.to === "REVERSED" && !input.reason) throw new ValidationError("Enter why the commission is reversed.", { reason: "Enter a reason" });
  const required = input.to === "APPROVED" && (await approvalRequired(actor.businessId, "CommissionEntry"));
  await db.$transaction(async (tx) => {
    // Locked, so an amount updated at this moment is not approved on the approval of the old one.
    await tx.$queryRaw`SELECT "id" FROM "commission_entries" WHERE "id" = ${id} AND "businessId" = ${actor.businessId} FOR UPDATE`;
    const entry = await tx.commissionEntry.findFirst({ where: { id, businessId: actor.businessId }, include: { salesRep: { select: { userId: true } }, order: { select: { number: true, status: true, ...BASE_SELECT } } } });
    if (!entry) throw new NotFoundError("Commission");
    if (input.to !== "REVERSED" && entry.salesRep?.userId === actor.userId) throw new DomainError("You cannot approve or pay your own commission.", "SELF_APPROVAL");
    if (!canMoveCommission(entry.status, input.to)) throw new DomainError(`A commission that is "${COMMISSION_STATUS_LABEL[entry.status]}" cannot become "${COMMISSION_STATUS_LABEL[input.to]}".`, "INVALID_TRANSITION");
    await assertApprovedTx(tx, required, actor.businessId, "CommissionEntry", entry);
    const orderLabel = ORDER_STATUS_LABEL[entry.order.status] ?? entry.order.status;
    if (input.to === "REVERSED") {
      if (!COMMISSION_REVERSIBLE.includes(entry.order.status)) throw new DomainError("Only commissions of cancelled or returned orders can be reversed.", "NOT_REVERSIBLE");
    } else if (!COMMISSION_APPROVABLE.includes(entry.order.status)) {
      throw new DomainError(`Order ${entry.order.number} is "${orderLabel}", so its commission cannot be ${input.to === "PAID" ? "paid" : "approved"} now.`, "ORDER_NOT_DELIVERED");
    } else if (entry.order.status === "PARTIALLY_RETURNED" && currentBase(entry.order) !== entry.baseMinor) {
      throw new DomainError(`Part of order ${entry.order.number} was returned since. Update commissions first, then check the new amount.`, "COMMISSION_OUTDATED");
    }
    const data: Prisma.CommissionEntryUpdateManyMutationInput = { status: input.to };
    if (input.to === "APPROVED") data.approvedById = actor.userId;
    if (input.to === "PAID") {
      data.paidAt = new Date();
      data.paidReference = input.reference;
    }
    const updated = await tx.commissionEntry.updateMany({ where: { id, status: entry.status }, data });
    if (updated.count !== 1) throw new ConflictError("This commission was just changed by someone else. Reload and try again.");
    await recordAudit(tx, actor, { action: `commission.${input.to.toLowerCase()}`, entityType: "CommissionEntry", entityId: id, before: { status: entry.status }, after: { status: input.to, amountMinor: entry.amountMinor, orderNumber: entry.order.number, reference: input.reference || null }, reason: input.reason || null });
  });
}

const STATUSES: readonly CommissionStatus[] = ["ACCRUED", "APPROVED", "PAID", "REVERSED"];

export interface CommissionFilters {
  status?: string;
  repId?: string;
}

async function commissionWhere(actor: StaffActor, filters: CommissionFilters) {
  const status = STATUSES.find((s) => s === filters.status);
  const visible: Prisma.CommissionEntryWhereInput = { businessId: actor.businessId, AND: [commissionScope(await repScope(actor))] };
  const where: Prisma.CommissionEntryWhereInput = { ...visible, ...(status ? { status } : {}), ...(filters.repId ? { salesRepId: filters.repId } : {}) };
  return { visible, where };
}

/** How far a stored amount is above what the customer's kept goods are worth now (0 when it is right). */
function excessMinor(e: { amountMinor: number; basisPoints: number; order: BaseOrder & { status: OrderStatus } }): number {
  if (e.order.status !== "PARTIALLY_RETURNED") return 0;
  return Math.max(0, e.amountMinor - commissionAmount(currentBase(e.order), e.basisPoints));
}

const EXPORT_LIMIT = 10_000;

export async function exportCommissionsCsv(actor: StaffActor, filters: CommissionFilters): Promise<{ csv: string }> {
  assertCan(actor, "reports.export");
  await enter(actor, "distribution.view");
  const { where } = await commissionWhere(actor, filters);
  const rows = await db.commissionEntry.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: EXPORT_LIMIT,
    include: { salesRep: { select: { code: true, user: { select: { name: true } } } }, order: { select: { number: true, status: true, currency: true, deliveredAt: true, ...BASE_SELECT } } },
  });
  const major = (minor: number, currency: string) => (minor / 10 ** minorDigits(currency)).toFixed(minorDigits(currency));
  const csv = toCsv(rows, [
    { header: "accrued", value: (r) => businessDateKey(r.createdAt) },
    { header: "rep", value: (r) => r.salesRep.user.name },
    { header: "rep_code", value: (r) => r.salesRep.code },
    { header: "order", value: (r) => r.order.number },
    { header: "order_status", value: (r) => ORDER_STATUS_LABEL[r.order.status] },
    { header: "delivered", value: (r) => (r.order.deliveredAt ? businessDateKey(r.order.deliveredAt) : "") },
    { header: "base", value: (r) => major(r.baseMinor, r.order.currency) },
    { header: "rate_percent", value: (r) => basisPointsToPercent(r.basisPoints) },
    { header: "commission", value: (r) => major(r.amountMinor, r.order.currency) },
    { header: "to_recover", value: (r) => major(r.status === "PAID" ? excessMinor(r) : 0, r.order.currency) },
    { header: "currency", value: (r) => r.order.currency },
    { header: "status", value: (r) => COMMISSION_STATUS_LABEL[r.status] },
    { header: "paid", value: (r) => (r.paidAt ? businessDateKey(r.paidAt) : "") },
    { header: "reference", value: (r) => r.paidReference },
  ]);
  await db.$transaction((tx) => recordAudit(tx, actor, { action: "commissions.exported", entityType: "CommissionEntry", after: { rows: rows.length } }));
  return { csv };
}

export async function listCommissions(actor: StaffActor, filters: CommissionFilters & { page?: number }) {
  await enter(actor, "distribution.view");
  const page = Math.max(1, Math.floor(filters.page ?? 1));
  const { visible, where } = await commissionWhere(actor, filters);
  const [rows, total, sums, paidPartly] = await Promise.all([
    db.commissionEntry.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * COMMISSIONS_PAGE_SIZE,
      take: COMMISSIONS_PAGE_SIZE,
      include: { salesRep: { select: { code: true, user: { select: { name: true } } } }, order: { select: { id: true, number: true, status: true, currency: true, deliveredAt: true, ...BASE_SELECT } } },
    }),
    db.commissionEntry.count({ where }),
    db.commissionEntry.groupBy({ by: ["status"], where: visible, _sum: { amountMinor: true } }),
    db.commissionEntry.findMany({ where: { ...visible, status: "PAID", order: { status: "PARTIALLY_RETURNED" } }, select: { amountMinor: true, basisPoints: true, order: { select: { status: true, ...BASE_SELECT } } } }),
  ]);
  const toRecover = paidPartly.map(excessMinor).filter((n) => n > 0);
  const sum = (s: CommissionStatus) => sums.find((x) => x.status === s)?._sum.amountMinor ?? 0;
  return {
    rows: rows.map((r) => ({
      ...r,
      /** Paid: to recover from the rep. Unpaid: what the next update takes off. */
      excessMinor: r.status === "REVERSED" ? 0 : excessMinor(r),
      canApprove: canMoveCommission(r.status, "APPROVED") && COMMISSION_APPROVABLE.includes(r.order.status),
      canPay: canMoveCommission(r.status, "PAID") && COMMISSION_APPROVABLE.includes(r.order.status),
      canReverse: canMoveCommission(r.status, "REVERSED") && COMMISSION_REVERSIBLE.includes(r.order.status),
    })),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / COMMISSIONS_PAGE_SIZE)),
    recover: { count: toRecover.length, amountMinor: toRecover.reduce((n, x) => n + x, 0) },
    totals: { accruedMinor: sum("ACCRUED"), approvedMinor: sum("APPROVED"), paidMinor: sum("PAID"), reversedMinor: sum("REVERSED") },
  };
}
