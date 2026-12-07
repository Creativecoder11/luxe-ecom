import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { EXCEPTION_KIND_LABEL, SHIPMENT_STATUS_LABEL, SHIPMENT_STATUS_TONE } from "@/modules/shipments/labels";
import { listShipmentExceptions } from "@/modules/shipments/shipment.service";
import { Pager } from "../../pager";
import { StuckCheckForm } from "../shipment-forms";

export const metadata: Metadata = { title: "Shipment exceptions" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Exceptions({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "couriers.view")) return <AccessDenied permission="couriers.view" />;
  const filters = { status: first(sp.status), kind: first(sp.kind), page: Number(first(sp.page) ?? 1) || 1 };
  const r = await listShipmentExceptions(actor, filters);
  const openTotal = Object.values(r.openByKind).reduce((n, v) => n + (v ?? 0), 0);
  return (
    <>
      <AdminPageHeader
        title="Shipment exceptions"
        description={`${openTotal} open. Failed deliveries, returns, damaged parcels and shipments without updates wait here for staff review. Nothing is cancelled or refunded automatically.`}
        actions={<Link href="/admin/couriers" className={buttonVariants({ variant: "outline", size: "sm" })}>All shipments</Link>}
      />
      {can(actor, "couriers.manage") ? <div className="mb-4"><StuckCheckForm /></div> : null}
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter exceptions">
          <label htmlFor="exc-status" className="sr-only">Status</label>
          <Select id="exc-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-40">
            <option value="">Open</option>
            <option value="RESOLVED">Resolved</option>
            <option value="ALL">All</option>
          </Select>
          <label htmlFor="exc-kind" className="sr-only">Problem</label>
          <Select id="exc-kind" name="kind" defaultValue={filters.kind ?? ""} className="h-9 w-60">
            <option value="">All problems</option>
            {Object.entries(EXCEPTION_KIND_LABEL).map(([k, label]) => <option key={k} value={k}>{label} ({r.openByKind[k as keyof typeof r.openByKind] ?? 0} open)</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title={filters.status ? "No exceptions match" : "No open exceptions"} description="Exceptions open when a delivery fails, a parcel returns, staff flag a problem, or a shipment has no update for the configured number of days." className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Problem</Th><Th>Shipment</Th><Th>Order</Th><Th>Shipment status</Th><Th>Opened</Th><Th>Last update</Th><Th>Review</Th></tr></THead>
            <TBody>
              {r.rows.map((e) => (
                <Tr key={e.id}>
                  <Td><p className="font-medium">{EXCEPTION_KIND_LABEL[e.kind]}</p>{e.note ? <p className="text-xs text-muted-foreground">{e.note}</p> : null}</Td>
                  <Td><Link href={`/admin/couriers/${e.shipment.id}`} className="font-mono hover:underline">{e.shipment.trackingCode ?? "—"}</Link><p className="text-xs text-muted-foreground">{e.shipment.provider.name}</p></Td>
                  <Td><Link href={`/admin/orders/${e.shipment.order.id}`} className="hover:underline">{e.shipment.order.number}</Link></Td>
                  <Td><Badge tone={SHIPMENT_STATUS_TONE[e.shipment.status]}>{SHIPMENT_STATUS_LABEL[e.shipment.status]}</Badge></Td>
                  <Td className="text-muted-foreground">{formatDateTime(e.openedAt)}</Td>
                  <Td className="text-muted-foreground">{e.shipment.lastEventAt ? formatDateTime(e.shipment.lastEventAt) : "—"}</Td>
                  <Td>{e.status === "OPEN" ? <Badge tone="danger">Open</Badge> : <><Badge tone="success">Resolved</Badge>{e.resolution ? <p className="text-xs text-muted-foreground">{e.resolution}</p> : null}</>}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ status: filters.status, kind: filters.kind }} basePath="/admin/couriers/exceptions" />
      </Card>
    </>
  );
}

export default function ExceptionsPage({ searchParams }: PageProps<"/admin/couriers/exceptions">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Exceptions searchParams={searchParams} />
    </Suspense>
  );
}
