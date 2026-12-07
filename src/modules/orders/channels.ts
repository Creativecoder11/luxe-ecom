import "server-only";
import type { OrderSource } from "@/generated/prisma/client";
import { db } from "@/lib/db/client";
import { assertCan, type StaffActor } from "@/modules/identity/actor";
import { orderScopeWhere } from "@/modules/identity/scope";

export interface ChannelStats {
  source: OrderSource;
  ordersAllTime: number;
  orders30Days: number;
  valueAllTimeMinor: number;
}

/** Non-cancelled orders per channel, all time and in the last 30 days. */
export async function getChannelStats(actor: StaffActor): Promise<Map<OrderSource, ChannelStats>> {
  assertCan(actor, "orders.view");
  const since = new Date(Date.now() - 30 * 86_400_000);
  const base = { AND: [await orderScopeWhere(actor)], businessId: actor.businessId, status: { not: "CANCELLED" as const } };
  const [all, recent] = await Promise.all([
    db.order.groupBy({ by: ["source"], where: base, _count: { _all: true }, _sum: { totalMinor: true } }),
    db.order.groupBy({ by: ["source"], where: { ...base, placedAt: { gte: since } }, _count: { _all: true } }),
  ]);
  const out = new Map<OrderSource, ChannelStats>();
  for (const a of all) out.set(a.source, { source: a.source, ordersAllTime: a._count._all, orders30Days: 0, valueAllTimeMinor: a._sum.totalMinor ?? 0 });
  for (const r of recent) {
    const s = out.get(r.source) ?? { source: r.source, ordersAllTime: 0, orders30Days: 0, valueAllTimeMinor: 0 };
    s.orders30Days = r._count._all;
    out.set(r.source, s);
  }
  return out;
}
