import { FileText, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, EmptyState } from "@/components/ui/display";
import { Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { LC_WARNING_DAYS, TRADE_DIRECTION, TRADE_STATUS } from "@/modules/trade/rules";
import { listExpiringLcs, listShipments } from "@/modules/trade/trade.service";
import { Pager } from "../pager";

export const metadata: Metadata = { title: "Import / LC" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Shipments({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("import-export");
  const sp = await searchParams;
  if (!can(actor, "trade.view")) return <AccessDenied permission="trade.view" />;
  const filters = { direction: first(sp.direction), status: first(sp.status) };
  const [result, expiring] = await Promise.all([listShipments(actor, { ...filters, page: Number(first(sp.page) ?? 1) || 1 }), listExpiringLcs(actor)]);
  return (
    <>
      <AdminPageHeader
        title="Import / export and LC"
        description="Tracks shipments, documents, LC references and landed cost. These are your own records, not bank or customs certification."
        actions={
          <>
            <Link href="/admin/import-export/lc" className={buttonVariants({ variant: "outline" })}><FileText /> LC references</Link>
            {can(actor, "trade.manage") ? <Link href="/admin/import-export/new" className={buttonVariants()}><Plus /> New shipment</Link> : null}
          </>
        }
      />
      {expiring.length ? (
        <Alert tone="warning" className="mb-4" title={`${expiring.length} LC reference(s) expired or expire within ${LC_WARNING_DAYS} days`}>
          <ul className="mt-1 space-y-0.5">
            {expiring.map((l) => (
              <li key={l.id}>
                {l.lcNumber} · {l.bankName} · {l.expiry === "expired" ? "expired" : "expires"} {l.expiresOn ? formatDate(l.expiresOn) : ""}
                {l.shipment ? <> · <Link href={`/admin/import-export/${l.shipment.id}`} className="underline">{l.shipment.number}</Link></> : null}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" aria-label="Filter shipments">
          <label htmlFor="tr-direction" className="sr-only">Direction</label>
          <Select id="tr-direction" name="direction" defaultValue={filters.direction ?? ""} className="h-9 w-44">
            <option value="">Imports and exports</option>
            {Object.entries(TRADE_DIRECTION).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </Select>
          <label htmlFor="tr-status" className="sr-only">Status</label>
          <Select id="tr-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-44">
            <option value="">All statuses</option>
            {Object.entries(TRADE_STATUS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>
      <Card>
        {result.rows.length === 0 ? (
          <EmptyState title="No shipments" description={filters.direction || filters.status ? "Change the filters." : "Create a shipment to track its documents and costs."} className="border-0" />
        ) : (
          <Table>
            <THead><tr><Th>Number</Th><Th>Direction</Th><Th>Counterparty</Th><Th>Purchase order</Th><Th>Expected</Th><Th className="text-right">Goods value</Th><Th>Landed cost</Th><Th>Status</Th></tr></THead>
            <TBody>
              {result.rows.map((s) => (
                <Tr key={s.id}>
                  <Td><Link href={`/admin/import-export/${s.id}`} className="font-medium hover:underline">{s.number}</Link></Td>
                  <Td>{TRADE_DIRECTION[s.direction]}</Td>
                  <Td>{s.supplier?.name ?? s.counterparty ?? "—"}</Td>
                  <Td>{s.purchaseOrder?.number ?? "—"}</Td>
                  <Td className="whitespace-nowrap">{s.expectedOn ? formatDate(s.expectedOn) : "—"}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(s.goodsValueMinor, s.currency)}</Td>
                  <Td>{s.direction === "EXPORT" ? "—" : s.landedAppliedAt ? "Applied" : "Not applied"}</Td>
                  <Td><Badge tone={TRADE_STATUS[s.status].tone}>{TRADE_STATUS[s.status].label}</Badge></Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={result.page} pageCount={result.pageCount} params={filters} basePath="/admin/import-export" />
      </Card>
    </>
  );
}

export default function ImportExportPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Shipments searchParams={searchParams} />
    </Suspense>
  );
}
