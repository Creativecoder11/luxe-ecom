import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { OUTSTANDING_PAYMENT } from "@/modules/payments/transitions";
import { listCourierSlaTargets } from "@/modules/shipments/sla-target.service";
import { assertReport } from "./access";
import { periodFor, ratioPercent, type RangeKey } from "./definitions";
import type { ReportResult } from "./report-definitions";
import type { ReportFilters } from "./report-filters";
import { NON_REVENUE, num, orderFilters, orderScopeSql, tenths, ts, within } from "./sql";

/** A parcel paused by an exception counts under the status it had before. */
const EFFECTIVE = Prisma.raw(`(CASE WHEN s.status::text = 'EXCEPTION' THEN COALESCE(s."statusBeforeException", s.status) ELSE s.status END)::text`);
const RTO = ["RTO_INITIATED", "RETURNED_TO_ORIGIN"];
const BOOKED_AT = 'COALESCE(s."bookedAt", s."createdAt")';
const OUTSTANDING = [...OUTSTANDING_PAYMENT] as string[];
// A NOT_BOOKED shipment is the marker of an API booking in progress, not a parcel, so it is never counted.
/** Delivery clock of the SLA target: pick-up, or booking when no pick-up was recorded. */
const SLA_START = Prisma.raw('COALESCE(s."pickedUpAt", s."bookedAt")');
const SLA_OPEN = ["BOOKED", "PICKED_UP", "IN_TRANSIT", "OUT_FOR_DELIVERY", "FAILED"];

interface SlaRow {
  id: string;
  timed: bigint;
  met: bigint;
  late: bigint;
}

/**
 * Delivered within target (parcels booked in the period) and parcels late now, for couriers with a target.
 * The targets are read through Prisma and passed in, so nothing here needs their table to exist.
 */
async function slaFigures(businessId: string, targets: ReadonlyMap<string, number>, f: { start: Date | null; end: Date }, filters: Prisma.Sql): Promise<SlaRow[]> {
  if (targets.size === 0) return [];
  const ids = [...targets.keys()];
  const days = ids.map((id) => String(targets.get(id)));
  const measured = Prisma.sql`s.status::text = 'DELIVERED' AND s."deliveredAt" >= ${SLA_START} ${within(BOOKED_AT, f.start, f.end)}`;
  return db.$queryRaw<SlaRow[]>`
    SELECT s."providerId" AS id,
           COUNT(*) FILTER (WHERE ${measured}) AS timed,
           COUNT(*) FILTER (WHERE ${measured} AND s."deliveredAt" <= ${SLA_START} + t.days::int * interval '1 day') AS met,
           COUNT(*) FILTER (WHERE ${EFFECTIVE} = ANY(${SLA_OPEN}) AND ${SLA_START} + t.days::int * interval '1 day' < ${ts(new Date())}::timestamp) AS late
    FROM shipments s
    JOIN orders o ON o.id = s."orderId"
    JOIN unnest(${ids}::text[], ${days}::text[]) AS t(id, days) ON t.id = s."providerId"
    WHERE s."businessId" = ${businessId} AND s."cancelledAt" IS NULL ${filters}
    GROUP BY 1`;
}

export async function getCourierReport(actor: StaffActor, f: ReportFilters): Promise<ReportResult> {
  assertReport(actor, "couriers");
  const { start, end } = f.period;
  const businessId = actor.businessId;
  const courier = f.courierId ? Prisma.sql`AND s."providerId" = ${f.courierId}` : Prisma.empty;
  const [scope, targets] = await Promise.all([orderScopeSql(actor), listCourierSlaTargets(actor)]);
  const byOrder = Prisma.sql`${orderFilters({ source: f.source })} ${scope}`;
  const [providers, parcels, exceptions, outstanding, remitted, charges, sla] = await Promise.all([
    db.courierProvider.findMany({ where: { businessId, ...(f.courierId ? { id: f.courierId } : {}) }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, active: true } }),
    db.$queryRaw<{ id: string; shipments: bigint; delivered: bigint; failed: bigint; rto: bigint; hours: number | null; timed: bigint; backfilled: bigint }[]>`
      SELECT s."providerId" AS id, COUNT(*) AS shipments,
             COUNT(*) FILTER (WHERE ${EFFECTIVE} = 'DELIVERED') AS delivered,
             COUNT(*) FILTER (WHERE ${EFFECTIVE} = 'FAILED') AS failed,
             COUNT(*) FILTER (WHERE ${EFFECTIVE} = ANY(${RTO})) AS rto,
             (AVG(EXTRACT(EPOCH FROM (s."deliveredAt" - s."bookedAt")) / 3600) FILTER (WHERE s.status::text = 'DELIVERED' AND s."deliveredAt" >= s."bookedAt"))::float8 AS hours,
             COUNT(*) FILTER (WHERE s.status::text = 'DELIVERED' AND s."deliveredAt" >= s."bookedAt") AS timed,
             COUNT(*) FILTER (WHERE s.backfilled) AS backfilled
      FROM shipments s JOIN orders o ON o.id = s."orderId"
      WHERE s."businessId" = ${businessId} AND s."cancelledAt" IS NULL AND s.status::text <> 'NOT_BOOKED' ${within(BOOKED_AT, start, end)} ${courier} ${byOrder}
      GROUP BY 1`,
    db.$queryRaw<{ id: string; k: bigint }[]>`
      SELECT s."providerId" AS id, COUNT(*) AS k
      FROM tracking_exceptions x JOIN shipments s ON s.id = x."shipmentId" JOIN orders o ON o.id = s."orderId"
      WHERE s."businessId" = ${businessId} AND x.status::text = 'OPEN' ${courier} ${byOrder}
      GROUP BY 1`,
    db.$queryRaw<{ id: string; amount: bigint | null }[]>`
      SELECT s."providerId" AS id, SUM(p."amountMinor") AS amount
      FROM payments p JOIN orders o ON o.id = p."orderId" JOIN shipments s ON s."orderId" = o.id AND s."cancelledAt" IS NULL
      WHERE s."businessId" = ${businessId} AND p.method::text = 'COD' AND p.status::text = ANY(${OUTSTANDING}) ${courier} ${byOrder}
      GROUP BY 1`,
    db.$queryRaw<{ id: string; amount: bigint | null }[]>`
      SELECT s."providerId" AS id, SUM(p."amountMinor") AS amount
      FROM payments p JOIN orders o ON o.id = p."orderId" JOIN shipments s ON s."orderId" = o.id AND s."cancelledAt" IS NULL
      WHERE s."businessId" = ${businessId} AND p.method::text = 'COD' AND p.status::text = 'REMITTED' ${within('p."remittedAt"', start, end)} ${courier} ${byOrder}
      GROUP BY 1`,
    db.$queryRaw<{ id: string; amount: bigint | null }[]>`
      SELECT s."providerId" AS id, SUM(c."amountMinor") AS amount
      FROM courier_charges c JOIN shipments s ON s.id = c."shipmentId" JOIN orders o ON o.id = s."orderId"
      WHERE s."businessId" = ${businessId} AND c."voidedAt" IS NULL ${within('c."createdAt"', start, end)} ${courier} ${byOrder}
      GROUP BY 1`,
    slaFigures(businessId, targets ?? new Map(), { start, end }, Prisma.sql`${courier} ${byOrder}`),
  ]);

  const amountBy = (rows: { id: string; amount: bigint | null }[]) => new Map(rows.map((r) => [r.id, num(r.amount)]));
  const outstandingBy = amountBy(outstanding);
  const remittedBy = amountBy(remitted);
  const chargesBy = amountBy(charges);
  const exceptionsBy = new Map(exceptions.map((e) => [e.id, num(e.k)]));
  const data = providers
    .map((p) => {
      const s = parcels.find((x) => x.id === p.id);
      const promise = sla.find((x) => x.id === p.id);
      return {
        target: targets?.get(p.id) ?? null,
        slaTimed: num(promise?.timed),
        slaMet: num(promise?.met),
        late: num(promise?.late),
        id: p.id,
        name: p.active ? p.name : `${p.name} (inactive)`,
        active: p.active,
        shipments: num(s?.shipments),
        delivered: num(s?.delivered),
        failed: num(s?.failed),
        rto: num(s?.rto),
        timed: num(s?.timed),
        hours: (s?.hours ?? 0) * num(s?.timed),
        backfilled: num(s?.backfilled),
        exceptions: exceptionsBy.get(p.id) ?? 0,
        outstanding: outstandingBy.get(p.id) ?? 0,
        remitted: remittedBy.get(p.id) ?? 0,
        charges: chargesBy.get(p.id) ?? 0,
      };
    })
    .filter((d) => d.active || d.shipments + d.exceptions + d.outstanding + d.remitted + d.charges + d.late > 0);
  const sum = (pick: (d: (typeof data)[number]) => number) => data.reduce((n, d) => n + pick(d), 0);
  const t = {
    shipments: sum((d) => d.shipments),
    delivered: sum((d) => d.delivered),
    failed: sum((d) => d.failed),
    rto: sum((d) => d.rto),
    timed: sum((d) => d.timed),
    hours: sum((d) => d.hours),
    exceptions: sum((d) => d.exceptions),
    outstanding: sum((d) => d.outstanding),
    remitted: sum((d) => d.remitted),
    charges: sum((d) => d.charges),
    target: null as number | null,
    slaTimed: sum((d) => d.slaTimed),
    slaMet: sum((d) => d.slaMet),
    late: sum((d) => d.late),
  };
  const withTarget = data.filter((d) => d.target !== null).length;
  /** No courier has a target: there is nothing to measure, which is not the same as zero. */
  const lateNow = withTarget > 0 ? t.late : null;
  const finished = (d: { delivered: number; failed: number; rto: number }) => d.delivered + d.failed + d.rto;
  const days = (d: { hours: number; timed: number }) => tenths(d.timed ? d.hours / d.timed / 24 : null);
  const cells = (d: typeof t) => ({
    shipments: d.shipments,
    delivered: d.delivered,
    failed: d.failed,
    rto: d.rto,
    success: ratioPercent(d.delivered, finished(d)),
    rtoRate: ratioPercent(d.rto, finished(d)),
    days: days(d),
    target: d.target,
    onTime: ratioPercent(d.slaMet, d.slaTimed),
    late: d.target === null ? null : d.late,
    exceptions: d.exceptions,
    outstanding: d.outstanding,
    remitted: d.remitted,
    charges: d.charges,
  });
  const backfilled = sum((d) => d.backfilled);
  return {
    metrics: [
      { metric: "shipments", value: t.shipments, format: "count" },
      { metric: "delivered", value: t.delivered, format: "count" },
      { metric: "deliveryFailed", value: t.failed, format: "count" },
      { metric: "rto", value: t.rto, format: "count" },
      { metric: "courierSuccess", value: ratioPercent(t.delivered, finished(t)), format: "percent" },
      { metric: "rtoRate", value: ratioPercent(t.rto, finished(t)), format: "percent" },
      { metric: "daysToDeliver", value: days(t), format: "days" },
      { metric: "slaMetRate", value: ratioPercent(t.slaMet, t.slaTimed), format: "percent", note: withTarget > 0 ? `${t.slaMet} of ${t.slaTimed} measured deliveries` : "No delivery target is set" },
      { metric: "lateParcels", value: lateNow, format: "count", note: withTarget > 0 ? undefined : "No delivery target is set" },
      { metric: "openExceptions", value: t.exceptions, format: "count" },
      { metric: "codOutstanding", value: t.outstanding, format: "money" },
      { metric: "codRemitted", value: t.remitted, format: "money" },
      { metric: "courierCharges", value: t.charges, format: "money" },
    ],
    charts: [],
    tables: [
      {
        key: "couriers",
        title: "By courier",
        columns: [
          { key: "name", label: "Courier", format: "text" },
          { key: "shipments", label: "Shipments", format: "count" },
          { key: "delivered", label: "Delivered", format: "count" },
          { key: "failed", label: "Failed", format: "count" },
          { key: "rto", label: "RTO", format: "count" },
          { key: "success", label: "Success", format: "percent" },
          { key: "rtoRate", label: "RTO rate", format: "percent" },
          { key: "days", label: "Average days", format: "days" },
          { key: "target", label: "Target", format: "days" },
          { key: "onTime", label: "Within target", format: "percent" },
          { key: "late", label: "Late open parcels", format: "count" },
          { key: "exceptions", label: "Open exceptions", format: "count" },
          { key: "outstanding", label: "COD outstanding", format: "money" },
          { key: "remitted", label: "COD remitted", format: "money" },
          { key: "charges", label: "Charges", format: "money" },
        ],
        rows: data.map((d) => ({ key: d.id, cells: { name: d.name, ...cells(d) } })),
        total: { name: "Total", ...cells(t), late: lateNow },
        emptyText: "No couriers yet.",
      },
    ],
    notes: [
      "Open exceptions, late open parcels and COD outstanding are as of now. Orders without a booked shipment are not included here.",
      withTarget > 0
        ? "Within target: pick-up (or booking when no pick-up was recorded) to delivery took no longer than the courier's target, counted in full days of 24 hours."
        : "No courier has a delivery target, so none is compared. Set one under Couriers.",
      ...(backfilled > 0 ? [`${backfilled} shipment${backfilled === 1 ? "" : "s"} in this period ${backfilled === 1 ? "was" : "were"} created from older order records, so ${backfilled === 1 ? "its" : "their"} dates come from the order history.`] : []),
    ],
  };
}

/** Dashboard: courier success, RTO rate and return rate for the period (definitions in report-definitions.ts). */
export async function getDeliveryRates(actor: StaffActor, range: RangeKey) {
  assertCan(actor, "reports.view");
  assertCan(actor, "couriers.view");
  const period = periodFor(range);
  const [parcelScope, orderScope] = await Promise.all([orderScopeSql(actor, 's."orderId"'), orderScopeSql(actor)]);
  const [[parcels], [orders]] = await Promise.all([
    db.$queryRaw<{ delivered: bigint; failed: bigint; rto: bigint }[]>`
      SELECT COUNT(*) FILTER (WHERE ${EFFECTIVE} = 'DELIVERED') AS delivered,
             COUNT(*) FILTER (WHERE ${EFFECTIVE} = 'FAILED') AS failed,
             COUNT(*) FILTER (WHERE ${EFFECTIVE} = ANY(${RTO})) AS rto
      FROM shipments s
      WHERE s."businessId" = ${actor.businessId} AND s."cancelledAt" IS NULL AND s.status::text <> 'NOT_BOOKED' ${within(BOOKED_AT, period.start, period.end)} ${parcelScope}`,
    db.$queryRaw<{ delivered: bigint; returned: bigint }[]>`
      SELECT COUNT(*) AS delivered,
             COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM return_requests r WHERE r."orderId" = o.id AND r.status = 'COMPLETED')) AS returned
      FROM orders o
      WHERE o."businessId" = ${actor.businessId} AND o.status::text <> ALL(${NON_REVENUE}) AND o."deliveredAt" IS NOT NULL ${within('o."placedAt"', period.start, period.end)} ${orderScope}`,
  ]);
  const delivered = num(parcels?.delivered);
  const rto = num(parcels?.rto);
  const finished = delivered + num(parcels?.failed) + rto;
  return {
    courierSuccessPercent: ratioPercent(delivered, finished),
    rtoPercent: ratioPercent(rto, finished),
    returnPercent: ratioPercent(num(orders?.returned), num(orders?.delivered)),
  };
}
