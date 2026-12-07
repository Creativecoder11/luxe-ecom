import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { SHIPMENT_STATUS_LABEL, SHIPMENT_STATUS_TONE } from "@/modules/shipments/labels";
import { listBookableProviders } from "@/modules/shipments/providers";
import { listShipments } from "@/modules/shipments/shipment.service";
import { SHIPMENT_STATUSES } from "@/modules/shipments/transitions";
import { Pager } from "../pager";

export const metadata: Metadata = { title: "Shipments" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Shipments({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "couriers.view")) return <AccessDenied permission="couriers.view" />;
  const filters = { q: first(sp.q), status: first(sp.status), provider: first(sp.provider), view: first(sp.view), page: Number(first(sp.page) ?? 1) || 1 };
  const [r, providers] = await Promise.all([listShipments(actor, filters), listBookableProviders(actor)]);
  return (
    <>
      <AdminPageHeader
        title="Shipments"
        description={`${r.withCourier} with the courier · ${r.openExceptions} open exception(s). Book a shipment from a packed order's page. Updates are entered by staff unless the courier's API is connected (see Couriers).`}
        actions={
          <>
            <Link href="/admin/couriers/exceptions" className={buttonVariants({ variant: "outline", size: "sm" })}>Exceptions ({r.openExceptions})</Link>
            {can(actor, "couriers.reconcile") ? <Link href="/admin/couriers/remittances" className={buttonVariants({ variant: "outline", size: "sm" })}>COD remittances</Link> : null}
            <Link href="/admin/couriers/providers" className={buttonVariants({ variant: "outline", size: "sm" })}>Couriers</Link>
          </>
        }
      />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter shipments">
          <label htmlFor="shp-q" className="sr-only">Search</label>
          <Input id="shp-q" name="q" defaultValue={filters.q ?? ""} placeholder="Tracking code, consignment or order" className="h-9 w-64" />
          <label htmlFor="shp-status" className="sr-only">Status</label>
          <Select id="shp-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-52">
            <option value="">All statuses</option>
            {SHIPMENT_STATUSES.filter((s) => s !== "NOT_BOOKED").map((s) => <option key={s} value={s}>{SHIPMENT_STATUS_LABEL[s]} ({r.counts[s] ?? 0})</option>)}
          </Select>
          <label htmlFor="shp-provider" className="sr-only">Courier</label>
          <Select id="shp-provider" name="provider" defaultValue={filters.provider ?? ""} className="h-9 w-48">
            <option value="">All couriers</option>
            {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <label htmlFor="shp-view" className="sr-only">Show</label>
          <Select id="shp-view" name="view" defaultValue={filters.view ?? ""} className="h-9 w-48">
            <option value="">All shipments</option>
            <option value="open">With the courier</option>
            <option value="exceptions">With an open exception</option>
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title="No shipments match" description="Shipments appear here when a packed order is booked with a courier." className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Tracking</Th><Th>Order</Th><Th>Customer</Th><Th>Courier</Th><Th>Status</Th><Th>COD</Th><Th>Last update</Th></tr></THead>
            <TBody>
              {r.rows.map((s) => (
                <Tr key={s.id}>
                  <Td><Link href={`/admin/couriers/${s.id}`} className="font-mono font-medium hover:underline">{s.trackingCode ?? "—"}</Link>{s.backfilled ? <p className="text-xs text-muted-foreground">Imported</p> : null}</Td>
                  <Td><Link href={`/admin/orders/${s.order.id}`} className="hover:underline">{s.order.number}</Link><p className="text-xs text-muted-foreground">{ORDER_STATUS_LABEL[s.order.status]}</p></Td>
                  <Td><p>{s.order.contactName}</p><p className="text-xs text-muted-foreground tabular-nums">{s.phoneDisplay}</p></Td>
                  <Td>{s.provider.name}</Td>
                  <Td>
                    <span className="flex flex-wrap items-center gap-1">
                      <Badge tone={SHIPMENT_STATUS_TONE[s.status]}>{SHIPMENT_STATUS_LABEL[s.status]}</Badge>
                      {s._count.exceptions ? <Badge tone="danger">{s._count.exceptions} exception(s)</Badge> : null}
                    </span>
                  </Td>
                  <Td className="tabular-nums">{formatMoney(s.codAmountMinor, s.currency)}</Td>
                  <Td className="text-muted-foreground">{s.lastEventAt ? formatDateTime(s.lastEventAt) : "—"}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ q: filters.q, status: filters.status, provider: filters.provider, view: filters.view }} basePath="/admin/couriers" />
      </Card>
    </>
  );
}

export default function ShipmentsPage({ searchParams }: PageProps<"/admin/couriers">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Shipments searchParams={searchParams} />
    </Suspense>
  );
}
