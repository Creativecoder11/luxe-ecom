import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Card, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { getPurchaseCosts } from "@/modules/finance/register.service";
import { can } from "@/modules/identity/actor";
import { isAssignedOnly, scopedLocationIds, scopedWarehouseIds } from "@/modules/identity/scope";
import { requireStaff } from "@/modules/identity/session";
import { filterParams, parsePeriod, type RawParams } from "@/modules/reports/report-filters";
import { Pager } from "../../pager";
import { ExportLimitNote, ExportLink, Figure, FinanceFilter, FinanceShell, ScopeHidden } from "../finance-shell";

export const metadata: Metadata = { title: "Purchase cost" };

const BASE = "/admin/finance/purchases";
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Purchases({ searchParams }: { searchParams: Promise<RawParams> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "finance.view")) return <AccessDenied permission="finance.view" />;
  const [assignedOnly, warehouses, locations] = await Promise.all([isAssignedOnly(actor), scopedWarehouseIds(actor), scopedLocationIds(actor)]);
  const shell = { active: BASE, description: "Goods received at purchase cost. Supplier payments are not recorded here.", canReport: can(actor, "reports.view") } as const;
  if (assignedOnly || locations) return <FinanceShell {...shell}><ScopeHidden reason={locations && !assignedOnly ? "Purchases belong to no retail location, so they are hidden from accounts limited to some locations." : undefined} /></FinanceShell>;
  const now = new Date();
  const dates = filterParams(sp);
  const period = parsePeriod(dates, now);
  const r = await getPurchaseCosts(actor, period, Number(first(sp.page) ?? 1) || 1);
  const params: Record<string, string | undefined> = { period: dates.period, from: dates.from, to: dates.to };
  const q = new URLSearchParams({ register: "purchases" });
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const openOrder = can(actor, "purchasing.view");

  return (
    <FinanceShell {...shell}>
      {warehouses ? <p className="mb-4 text-sm text-muted-foreground">Receipts of the warehouses your account may use only.</p> : null}
      <FinanceFilter period={period} now={now} basePath={BASE} />
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <Figure label="Purchases received" value={formatMoney(r.costMinor)} hint={`${period.label} · ${r.units} units on ${r.total} receipts`} />
      </div>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-3">
          <CardTitle>Goods receipts</CardTitle>
          <ExportLink href={can(actor, "reports.export") && r.total > 0 ? `/admin/finance/export?${q}` : null} />
        </div>
        {r.rows.length === 0 ? (
          <EmptyState title="No goods were received in this period" className="m-4 mt-0" />
        ) : (
          <Table>
            <THead>
              <tr>
                <Th>Receipt</Th>
                <Th>Received</Th>
                <Th>Supplier</Th>
                <Th>Purchase order</Th>
                <Th>Location</Th>
                <Th className="text-right">Units</Th>
                <Th className="text-right">Cost</Th>
              </tr>
            </THead>
            <TBody>
              {r.rows.map((g) => (
                <Tr key={g.id}>
                  <Td className="font-mono">{g.number}</Td>
                  <Td className="whitespace-nowrap">{formatDate(g.receivedAt)}</Td>
                  <Td>{g.purchaseOrder?.supplier.name ?? "—"}</Td>
                  <Td>
                    {g.purchaseOrder ? (
                      openOrder ? <Link href={`/admin/purchasing/${g.purchaseOrder.id}`} className="font-mono hover:underline">{g.purchaseOrder.number}</Link> : <span className="font-mono">{g.purchaseOrder.number}</span>
                    ) : (
                      "—"
                    )}
                  </Td>
                  <Td>{g.warehouse.name}</Td>
                  <Td className="text-right tabular-nums">{g.units}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(g.costMinor)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        {can(actor, "reports.export") ? <ExportLimitNote total={r.total} /> : null}
        <Pager page={r.page} pageCount={r.pageCount} params={params} basePath={BASE} />
      </Card>
    </FinanceShell>
  );
}

export default function PurchaseCostPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Purchases searchParams={searchParams} />
    </Suspense>
  );
}
