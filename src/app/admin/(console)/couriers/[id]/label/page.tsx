import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert, Card } from "@/components/ui/display";
import { code128 } from "@/lib/code128";
import { NotFoundError } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { recordPiiAccess } from "@/modules/audit/pii";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { getAdminOrder } from "@/modules/orders/admin-orders";
import { getStoreIdentity } from "@/modules/settings/identity.service";
import { getShipment } from "@/modules/shipments/shipment.service";
import { PrintButton } from "../../../orders/orders-client";

export const metadata: Metadata = { title: "Parcel label" };

/** Our own label. No courier API here returns one, so it never claims to be the courier's. */
async function Label({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireStaff();
  if (!can(actor, "couriers.view")) return <AccessDenied permission="couriers.view" />;
  if (!can(actor, "orders.view")) return <AccessDenied permission="orders.view" />;
  const missing = (e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  };
  const s = await getShipment(actor, id).catch(missing);
  const [order, store] = await Promise.all([getAdminOrder(actor, s.order.id).catch(missing), getStoreIdentity(actor.businessId)]);
  after(() => recordPiiAccess(actor, "Order", order.id));
  const back = <Link href={`/admin/couriers/${s.id}`} className="text-sm text-muted-foreground hover:underline">← Shipment</Link>;
  if (s.cancelledAt || !s.trackingCode) return <><p className="mb-4">{back}</p><Alert tone="warning">{s.cancelledAt ? "This shipment was cancelled, so it has no label." : "A label needs a tracking code. Finish the booking first."}</Alert></>;
  const barcode = code128(s.trackingCode);
  const a = order.addressDisplay;
  const units = order.items.reduce((n, i) => n + i.quantity, 0);
  return (
    <>
      <div className="mb-4 flex items-center justify-between print:hidden">{back}<PrintButton /></div>
      {can(actor, "customers.pii") ? null : <Alert tone="info" className="mb-4 print:hidden">Contact details are masked for your role. Ask someone who may see them to print the label.</Alert>}
      <Card className="mx-auto w-full max-w-md p-5 text-sm print:mx-0 print:max-w-[100mm] print:border print:shadow-none">
        <header className="flex items-start justify-between gap-4 border-b border-border pb-3">
          <div>
            <p className="text-lg font-bold">{store.storeName}</p>
            {store.supportPhone ? <p className="text-xs">{store.supportPhone}</p> : null}
          </div>
          <div className="text-right">
            <h1 className="font-semibold">{s.provider.name}</h1>
            <p className="text-xs">{formatDate(s.bookedAt ?? s.createdAt)}</p>
          </div>
        </header>
        <div className="border-b border-border py-3 text-center">
          {barcode ? (
            <svg viewBox={`-10 0 ${barcode.width + 20} 48`} className="mx-auto h-16 w-full" role="img" aria-label={`Barcode ${s.trackingCode}`} preserveAspectRatio="none" shapeRendering="crispEdges">
              <rect x={-10} y={0} width={barcode.width + 20} height={48} fill="#fff" />
              {barcode.bars.map((b) => <rect key={b.x} x={b.x} y={0} width={b.width} height={48} fill="#000" />)}
            </svg>
          ) : null}
          <p className="mt-1 font-mono text-base break-all">{s.trackingCode}</p>
          {s.consignmentId ? <p className="text-xs">Consignment {s.consignmentId}</p> : null}
        </div>
        <section className="border-b border-border py-3">
          <p className="text-xs font-semibold uppercase">Deliver to</p>
          <p className="mt-1 text-base font-semibold">{order.contactName}</p>
          <p>{order.contactPhoneDisplay}</p>
          <p>{a.addressLine}{a.area ? `, ${a.area}` : ""}</p>
          <p>{a.upazila}{a.districtName ? `, ${a.districtName}` : ""}</p>
        </section>
        <dl className="flex items-end justify-between gap-4 pt-3">
          <div><dt className="text-xs">Order</dt><dd className="font-mono">{order.number}</dd></div>
          <div><dt className="text-xs">Units</dt><dd>{units}</dd></div>
          <div className="text-right"><dt className="text-xs">Cash to collect</dt><dd className="text-xl font-bold tabular-nums">{formatMoney(s.codAmountMinor, s.currency)}</dd></div>
        </dl>
      </Card>
      <p className="mt-3 text-center text-xs text-muted-foreground print:hidden">Printed by the store. Use the courier&apos;s own label where the courier requires it.</p>
    </>
  );
}

export default function LabelPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Label params={params} />
    </Suspense>
  );
}
