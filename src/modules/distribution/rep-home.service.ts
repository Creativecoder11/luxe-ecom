import "server-only";
import type { CommissionStatus, QuoteStatus } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { assertModuleEnabled, isModuleEnabled } from "@/modules/features/flags";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { ageEntries, agingEntry, businessDateKey, businessDayStart, quotePastValidity } from "@/modules/wholesale/rules";
import { quoteWriter } from "./rep-scope";
import { isoWeekday } from "./rules";

/** Months shown on the commissions table, this one included. */
const COMMISSION_MONTHS = 12;
const OPEN_QUOTES: QuoteStatus[] = ["REQUESTED", "DRAFT", "SENT", "ACCEPTED"];

/** "YYYY-MM-01" of the business month `back` months before today's. */
function monthStart(todayKey: string, back: number): string {
  const [y = 0, m = 1] = todayKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 - back, 1)).toISOString().slice(0, 10);
}

/**
 * A sales rep's own working page: always the signed-in person's rep record, whatever else they may
 * see. Null when they are not linked to one. Money and quotes need wholesale to be on and visible.
 */
export async function getRepHome(actor: StaffActor) {
  assertCan(actor, "distribution.view");
  await assertModuleEnabled(actor.businessId, "sales-reps");
  const rep = await db.salesRep.findFirst({ where: { userId: actor.userId, businessId: actor.businessId }, select: { id: true, code: true, isActive: true, commissionBasisPoints: true } });
  if (!rep) return null;
  const [wholesaleOn, dealersOn, writer] = await Promise.all([isModuleEnabled(actor.businessId, "wholesale"), isModuleEnabled(actor.businessId, "dealers"), quoteWriter(actor)]);
  const wholesale = wholesaleOn && can(actor, "wholesale.view");
  const businessId = actor.businessId;
  const today = businessDateKey();
  const firstMonth = monthStart(today, COMMISSION_MONTHS - 1);

  const [dealers, routes, quoteGroups, openQuotes, commissionRows] = await Promise.all([
    db.dealer.findMany({
      where: { businessId, salesRepId: rep.id },
      orderBy: { account: { companyName: "asc" } },
      select: {
        id: true,
        code: true,
        status: true,
        account: { select: { id: true, companyName: true, status: true, currency: true, balanceMinor: true, creditLimitMinor: true, creditLedgerEntries: { select: { amountMinor: true, orderId: true, dueOn: true, createdAt: true, idempotencyKey: true } } } },
      },
    }),
    dealersOn
      ? db.distributionRoute.findMany({
          where: { businessId, salesRepId: rep.id, isActive: true, weekdays: { has: isoWeekday(today) } },
          orderBy: { code: "asc" },
          select: { id: true, code: true, name: true, routeDealers: { where: { dealer: { salesRepId: rep.id, status: { not: "SUSPENDED" } } }, orderBy: [{ sortOrder: "asc" }, { dealerId: "asc" }], select: { dealerId: true } } },
        })
      : [],
    wholesale ? db.quote.groupBy({ by: ["status"], where: { businessId, salesRepId: rep.id }, _count: { _all: true }, _sum: { totalMinor: true } }) : [],
    wholesale
      ? db.quote.findMany({
          where: { businessId, status: { in: OPEN_QUOTES }, OR: [{ salesRepId: rep.id }, { account: { dealer: { salesRepId: rep.id } } }] },
          orderBy: { createdAt: "asc" },
          take: 30,
          select: { id: true, number: true, status: true, totalMinor: true, currency: true, validUntil: true, createdAt: true, account: { select: { companyName: true } } },
        })
      : [],
    // Business months (Asia/Dhaka, UTC+6); timestamps are stored in UTC.
    db.$queryRaw<{ month: string; status: CommissionStatus; amount: bigint; entries: bigint }[]>`
      SELECT to_char("createdAt" + interval '6 hours', 'YYYY-MM') AS "month", "status"::text AS "status", SUM("amountMinor")::bigint AS "amount", COUNT(*)::bigint AS "entries"
      FROM "commission_entries"
      WHERE "businessId" = ${businessId} AND "salesRepId" = ${rep.id} AND "createdAt" >= ${businessDayStart(firstMonth)}
      GROUP BY 1, 2`,
  ]);

  const dealerRows = dealers.map((d) => ({
    id: d.id,
    code: d.code,
    status: d.status,
    accountId: d.account.id,
    companyName: d.account.companyName,
    accountStatus: d.account.status,
    currency: d.account.currency,
    balanceMinor: d.account.balanceMinor,
    creditLimitMinor: d.account.creditLimitMinor,
    overdueMinor: d.account.balanceMinor > BigInt(0) ? ageEntries(d.account.creditLedgerEntries.map(agingEntry), today).overdueMinor : BigInt(0),
  }));
  const byId = new Map(dealerRows.map((d) => [d.id, d]));

  const months = Array.from({ length: COMMISSION_MONTHS }, (_, i) => monthStart(today, i).slice(0, 7));
  const amountOf = (month: string, status: CommissionStatus) => Number(commissionRows.find((r) => r.month === month && r.status === status)?.amount ?? 0);
  return {
    rep,
    today,
    wholesale,
    dealersOn,
    canQuote: wholesale && writer !== null,
    dealers: dealerRows,
    totals: { balanceMinor: dealerRows.reduce((n, d) => n + (d.balanceMinor > BigInt(0) ? d.balanceMinor : BigInt(0)), BigInt(0)), overdueMinor: dealerRows.reduce((n, d) => n + d.overdueMinor, BigInt(0)) },
    routes: routes.map((r) => ({ id: r.id, code: r.code, name: r.name, dealers: r.routeDealers.flatMap((x) => byId.get(x.dealerId) ?? []) })),
    quoteTotals: quoteGroups.map((g) => ({ status: g.status, count: g._count._all, totalMinor: g._sum.totalMinor ?? 0 })),
    openQuotes: openQuotes.map((q) => ({ ...q, past: (q.status === "SENT" || q.status === "ACCEPTED") && quotePastValidity(q.validUntil, today) })),
    commissions: months
      .map((month) => ({ month, accruedMinor: amountOf(month, "ACCRUED"), approvedMinor: amountOf(month, "APPROVED"), paidMinor: amountOf(month, "PAID"), reversedMinor: amountOf(month, "REVERSED") }))
      .filter((m, i) => i === 0 || m.accruedMinor || m.approvedMinor || m.paidMinor || m.reversedMinor),
  };
}
