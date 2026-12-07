import "server-only";
import { toCsv } from "@/lib/csv";
import { db } from "@/lib/db/client";
import { minorDigits } from "@/lib/money";
import { maskPhone } from "@/lib/phone";
import { recordAudit } from "@/modules/audit/service";
import { assertCan, can, type StaffActor } from "@/modules/identity/actor";
import { customerScopeWhere, orderScopeWhere } from "@/modules/identity/scope";
import { customerWhere, type CustomerFilters } from "./customer-360";
import { maskEmail } from "./rules";

export const CUSTOMERS_EXPORT_LIMIT = 5000;

/** CSV of the customers matching the list filters (newest first). Contact details are masked without customers.pii. */
export async function exportCustomersCsv(actor: StaffActor, filters: CustomerFilters): Promise<{ csv: string; rowCount: number }> {
  assertCan(actor, "customers.view");
  assertCan(actor, "customers.export");
  const pii = can(actor, "customers.pii");
  // Limited staff export only their customers, with figures from the orders in their scope.
  const [customerScope, orderScope] = await Promise.all([customerScopeWhere(actor), orderScopeWhere(actor)]);
  const rows = await db.customer.findMany({
    where: { AND: [customerWhere(actor, filters), customerScope] },
    orderBy: { createdAt: "desc" },
    take: CUSTOMERS_EXPORT_LIMIT,
    select: {
      id: true, name: true, phoneE164: true, email: true, type: true, createdAt: true,
      tags: { select: { tag: { select: { name: true } } } },
      orders: { where: orderScope, orderBy: { placedAt: "desc" }, take: 1, select: { placedAt: true } },
      consents: { where: { purpose: "MARKETING", granted: true }, select: { channel: true } },
    },
  });
  const sales = await db.order.groupBy({
    by: ["customerId"],
    where: { AND: [{ businessId: actor.businessId, customerId: { in: rows.map((r) => r.id) }, status: { notIn: ["DRAFT", "CANCELLED"] } }, orderScope] },
    _count: { _all: true },
    _sum: { totalMinor: true },
  });
  const byCustomer = new Map(sales.map((s) => [s.customerId, s]));
  const major = (minor: number) => (minor / 10 ** minorDigits("BDT")).toFixed(minorDigits("BDT"));
  const csv = toCsv(rows, [
    { header: "name", value: (c) => c.name },
    { header: "phone", value: (c) => (pii ? c.phoneE164 : maskPhone(c.phoneE164)) },
    { header: "email", value: (c) => (c.email ? (pii ? c.email : maskEmail(c.email)) : null) },
    { header: "type", value: (c) => (c.type === "WHOLESALE" ? "Wholesale" : "Retail") },
    { header: "tags", value: (c) => c.tags.map((t) => t.tag.name).join("; ") },
    { header: "orders", value: (c) => byCustomer.get(c.id)?._count._all ?? 0 },
    { header: "spent_bdt", value: (c) => major(byCustomer.get(c.id)?._sum.totalMinor ?? 0) },
    { header: "last_order_at", value: (c) => c.orders[0]?.placedAt ?? null },
    { header: "marketing_consent", value: (c) => c.consents.map((x) => x.channel).join("; ") },
    { header: "created_at", value: (c) => c.createdAt },
  ]);
  // An export leaves the system, so it is always on record.
  await db.$transaction((tx) => recordAudit(tx, actor, { action: "customer.exported", entityType: "Customer", after: { rows: rows.length, unmasked: pii, filtered: Boolean(filters.q || filters.tag) } }));
  return { csv, rowCount: rows.length };
}
