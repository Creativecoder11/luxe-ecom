import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { getSettlements } from "@/modules/finance/register.service";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { filterParams, parsePeriod, type RawParams } from "@/modules/reports/report-filters";
import { REMITTANCE_STATUS_LABEL, REMITTANCE_STATUS_TONE } from "@/modules/shipments/remittance-rules";
import { ExportLimitNote, ExportLink, Figure, FinanceFilter, FinanceShell } from "../finance-shell";
import { PageLinks } from "../page-links";

export const metadata: Metadata = { title: "COD settlements" };

const BASE = "/admin/finance/settlements";
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
const pageNumber = (v: string | string[] | undefined) => Number(first(v) ?? 1) || 1;

async function Settlements({ searchParams }: { searchParams: Promise<RawParams> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "finance.view")) return <AccessDenied permission="finance.view" />;
  const now = new Date();
  const dates = filterParams(sp);
  const period = parsePeriod(dates, now);
  const pages = { remittances: pageNumber(sp.rpage), payments: pageNumber(sp.ppage) };
  const r = await getSettlements(actor, period, pages);
  const params: Record<string, string | undefined> = { period: dates.period, from: dates.from, to: dates.to };
  const exportHref = (register: string) => {
    if (!can(actor, "reports.export")) return null;
    const q = new URLSearchParams({ register });
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    return `/admin/finance/export?${q}`;
  };
  const openRemittance = can(actor, "couriers.reconcile");
  const openOrder = can(actor, "orders.view");

  return (
    <FinanceShell active={BASE} description="Read-only register of courier statements and COD payments. Reconcile statements under Couriers; record collection on each order." canReport={can(actor, "reports.view")}>
      <FinanceFilter period={period} now={now} basePath={BASE} />
      {r.assignedOnly ? <p className="mb-4 text-sm text-muted-foreground">Your assigned records only. Courier statements are hidden because they cover everyone&apos;s parcels.</p> : r.statementsHidden ? <p className="mb-4 text-sm text-muted-foreground">Courier statements are hidden because your account is limited to some retail locations and statements belong to none.</p> : null}
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Figure label="COD collected" value={formatMoney(r.totals.collectedMinor)} hint={`${period.label} · by collection date`} />
        <Figure label="COD remitted" value={formatMoney(r.totals.remittedMinor)} hint={`${period.label} · by remittance date`} />
        {r.statementsHidden ? null : (
          <>
            <Figure label="Received on statements" value={formatMoney(r.totals.receivedMinor)} hint={`reconciled statements · ${formatMoney(r.totals.chargesMinor)} charges deducted`} />
            <Figure label="Difference" value={formatMoney(r.totals.differenceMinor)} hint="received + charges − expected, reconciled statements" />
          </>
        )}
      </div>
      {r.statementsHidden ? null : <Card className="mb-4">
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-3">
          <CardTitle>Courier statements</CardTitle>
          <ExportLink href={r.remittances.total > 0 ? exportHref("remittances") : null} />
        </div>
        {r.remittances.rows.length === 0 ? (
          <EmptyState title="No statements in this period" className="m-4 mt-0" />
        ) : (
          <Table>
            <THead>
              <tr>
                <Th>Number</Th>
                <Th>Courier</Th>
                <Th>Statement</Th>
                <Th>Status</Th>
                <Th className="text-right">Expected</Th>
                <Th className="text-right">Received</Th>
                <Th className="text-right">Charges</Th>
                <Th className="text-right">Difference</Th>
              </tr>
            </THead>
            <TBody>
              {r.remittances.rows.map((x) => (
                <Tr key={x.id}>
                  <Td className="font-mono">{openRemittance ? <Link href={`/admin/couriers/remittances/${x.id}`} className="font-medium hover:underline">{x.number}</Link> : x.number}</Td>
                  <Td>{x.provider.name}</Td>
                  <Td><p>{x.statementRef}</p><p className="text-xs text-muted-foreground">{formatDate(x.statementDate)}</p></Td>
                  <Td><Badge tone={REMITTANCE_STATUS_TONE[x.status]}>{REMITTANCE_STATUS_LABEL[x.status] ?? x.status}</Badge></Td>
                  <Td className="text-right tabular-nums">{formatMoney(x.expectedMinor, x.currency)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(x.receivedMinor, x.currency)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(x.chargesMinor, x.currency)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(x.differenceMinor, x.currency)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        {can(actor, "reports.export") ? <ExportLimitNote total={r.remittances.total} /> : null}
        <PageLinks name="rpage" page={r.remittances.page} pageCount={r.remittances.pageCount} params={{ ...params, ppage: first(sp.ppage) }} basePath={BASE} />
      </Card>}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 p-5 pb-3">
          <CardTitle>COD payments collected or remitted</CardTitle>
          <ExportLink href={r.payments.total > 0 ? exportHref("cod-payments") : null} />
        </div>
        {r.payments.rows.length === 0 ? (
          <EmptyState title="No COD payments were collected or remitted in this period" className="m-4 mt-0" />
        ) : (
          <Table>
            <THead>
              <tr>
                <Th>Order</Th>
                <Th>Courier</Th>
                <Th>Status</Th>
                <Th className="text-right">Amount</Th>
                <Th>Collected</Th>
                <Th>Remitted</Th>
                <Th>Reference</Th>
              </tr>
            </THead>
            <TBody>
              {r.payments.rows.map((p) => (
                <Tr key={p.id}>
                  <Td>{openOrder ? <Link href={`/admin/orders/${p.order.id}`} className="font-medium hover:underline">{p.order.number}</Link> : p.order.number}</Td>
                  <Td>{p.order.courierName ?? "—"}</Td>
                  <Td><Badge tone={p.status === "REMITTED" ? "success" : "warning"}>{p.status === "REMITTED" ? "Remitted" : "Collected, not remitted"}</Badge></Td>
                  <Td className="text-right tabular-nums">{formatMoney(p.amountMinor, p.order.currency)}</Td>
                  <Td className="whitespace-nowrap text-muted-foreground">{p.collectedAt ? formatDate(p.collectedAt) : "—"}</Td>
                  <Td className="whitespace-nowrap text-muted-foreground">{p.remittedAt ? formatDate(p.remittedAt) : "—"}</Td>
                  <Td className="text-muted-foreground">{p.reference ?? "—"}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        {can(actor, "reports.export") ? <ExportLimitNote total={r.payments.total} /> : null}
        <PageLinks name="ppage" page={r.payments.page} pageCount={r.payments.pageCount} params={{ ...params, rpage: first(sp.rpage) }} basePath={BASE} />
      </Card>
    </FinanceShell>
  );
}

export default function SettlementsPage({ searchParams }: { searchParams: Promise<RawParams> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Settlements searchParams={searchParams} />
    </Suspense>
  );
}
