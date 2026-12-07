import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Card } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import { recordPiiAccess } from "@/modules/audit/pii";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { getAdminOrder } from "@/modules/orders/admin-orders";
import { getStoreIdentity } from "@/modules/settings/identity.service";
import { PrintButton } from "../../orders-client";

export const metadata: Metadata = { title: "Packing slip" };

/** Printable pick and pack list: items and the delivery address, no prices. */
async function PackingSlip({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireStaff();
  if (!can(actor, "orders.view")) return <AccessDenied permission="orders.view" />;
  const [order, store] = await Promise.all([
    getAdminOrder(actor, id).catch((e: unknown) => {
      if (e instanceof NotFoundError) notFound();
      throw e;
    }),
    getStoreIdentity(actor.businessId),
  ]);
  after(() => recordPiiAccess(actor, "Order", order.id));
  const a = order.addressDisplay;
  const units = order.items.reduce((n, i) => n + i.quantity, 0);
  return (
    <>
      <div className="mb-4 flex items-center justify-between print:hidden">
        <Link href={`/admin/orders/${order.id}`} className="text-sm text-muted-foreground hover:underline">← Order {order.number}</Link>
        <PrintButton />
      </div>
      <Card className="mx-auto max-w-3xl p-5 sm:p-8 print:max-w-none print:border-0 print:p-0 print:shadow-none">
        <header className="flex flex-wrap items-start justify-between gap-6 border-b border-border pb-6">
          <div>
            <p className="text-2xl font-bold">{store.storeName}</p>
            {store.supportPhone ? <p className="text-sm text-muted-foreground">{store.supportPhone}</p> : null}
            {store.supportEmail ? <p className="text-sm text-muted-foreground">{store.supportEmail}</p> : null}
          </div>
          <div className="sm:text-right">
            <h1 className="text-xl font-semibold">Packing slip</h1>
            <p className="font-mono text-lg">{order.number}</p>
            <p className="text-sm text-muted-foreground">Placed {formatDate(order.placedAt)}</p>
          </div>
        </header>
        <section className="grid gap-4 py-6 text-sm sm:grid-cols-2">
          <div>
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Deliver to</p>
            <p className="mt-1 font-medium">{order.contactName}</p>
            <p>{order.contactPhoneDisplay}</p>
            <p className="text-muted-foreground">{a.addressLine}{a.area ? `, ${a.area}` : ""}</p>
            <p className="text-muted-foreground">{a.upazila}{a.districtName ? `, ${a.districtName}` : ""}</p>
          </div>
          <div className="sm:text-right">
            {order.courierName ? (
              <>
                <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Courier</p>
                <p className="mt-1">{order.courierName}</p>
                <p className="font-mono">{order.trackingCode}</p>
              </>
            ) : null}
          </div>
        </section>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground uppercase">
                <th scope="col" className="py-2 font-medium">Item</th>
                <th scope="col" className="py-2 font-medium">SKU</th>
                <th scope="col" className="py-2 text-right font-medium">Qty</th>
                <th scope="col" className="py-2 text-right font-medium">Packed</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((i) => (
                <tr key={i.id} className="border-b border-border/60">
                  <td className="py-2">{i.productTitle}{i.variantTitle ? <span className="text-muted-foreground"> · {i.variantTitle}</span> : null}</td>
                  <td className="py-2 font-mono text-xs">{i.sku}</td>
                  <td className="py-2 text-right tabular-nums">{i.quantity}</td>
                  <td className="py-2"><span className="ml-auto block size-4 rounded-sm border border-border-strong" aria-hidden="true" /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr><td className="pt-3 font-semibold" colSpan={2}>Total units</td><td className="pt-3 text-right font-semibold tabular-nums">{units}</td><td /></tr>
            </tfoot>
          </table>
        </div>
        {order.customerNote ? <p className="mt-6 text-sm"><span className="font-medium">Customer note:</span> {order.customerNote}</p> : null}
      </Card>
    </>
  );
}

export default function PackingSlipPage({ params }: PageProps<"/admin/orders/[id]/packing-slip">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <PackingSlip params={params} />
    </Suspense>
  );
}
