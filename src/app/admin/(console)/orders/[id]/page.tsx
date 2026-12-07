import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { OrderSummary } from "@/components/storefront/order-summary";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { recordPiiAccess } from "@/modules/audit/pii";
import { minorToInput } from "@/modules/catalog/admin-queries";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { getAdminOrder } from "@/modules/orders/admin-orders";
import { ORDER_STATUS_LABEL, ORDER_STATUS_TONE, PAYMENT_METHOD_LABEL, PAYMENT_STATUS_LABEL, SOURCE_LABEL } from "@/modules/orders/labels";
import { staffTransitionsFrom } from "@/modules/orders/transitions";
import { availablePaymentOperations } from "@/modules/payments/transitions";
import { RETURN_STATUS_LABEL, RETURN_STATUS_TONE } from "@/modules/returns/return.service";
import { SHIPMENT_STATUS_LABEL, SHIPMENT_STATUS_TONE } from "@/modules/shipments/labels";
import { listApiBookableProviders } from "@/modules/shipments/api-booking.service";
import { listBookableProviders } from "@/modules/shipments/providers";
import { SHIPMENT_DRIVEN_ORDER_STATUSES } from "@/modules/shipments/transitions";
import { ApiBookingForm } from "../../couriers/api-forms";
import { BookShipmentForm } from "../../couriers/shipment-forms";
import { IssueInvoiceForm, NoteForm, PaymentForm, ReReserveStockForm, StatusChangeForm, TrackingForm } from "../order-forms";
import { AdvanceSection } from "./advance-section";
import { ApiBookingAttempts, OnlinePaymentAttempts } from "./integration-attempts";
import { AssignmentCard, AttributionCard, RefundCard, RiskCard, WorkCard } from "./side-cards";

export const metadata: Metadata = { title: "Order" };

const WITH_COURIER = new Set(["SHIPPED", "OUT_FOR_DELIVERY", "DELIVERED", "DELIVERY_FAILED", "RETURN_REQUESTED", "RETURN_APPROVED", "RETURNED", "PARTIALLY_RETURNED"]);

async function OrderDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await requireStaff();
  if (!can(actor, "orders.view")) return <AccessDenied permission="orders.view" />;
  const order = await getAdminOrder(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  after(() => recordPiiAccess(actor, "Order", order.id));
  const a = order.addressDisplay;
  const shipment = order.shipments[0] ?? null;
  const manageCouriers = can(actor, "couriers.manage");
  // Shipping is a booking (Courier card); with a shipment, delivery statuses are shipment events (couriers.manage).
  const next = staffTransitionsFrom(order.status)
    .filter((s) => can(actor, s === "CANCELLED" ? "orders.cancel" : "orders.update"))
    .filter((s) => s !== "SHIPPED")
    .filter((s) => !(shipment && SHIPMENT_DRIVEN_ORDER_STATUSES.has(s)) || manageCouriers)
    // An expired reservation must be re-reserved before confirming (D-050).
    .filter((s) => !(s === "CONFIRMED" && order.reservationExpiredAt));
  const bookable = order.status === "PACKED" && !shipment && manageCouriers ? await listBookableProviders(actor) : null;
  const apiBookable = bookable ? await listApiBookableProviders(actor) : null;
  const payOps = availablePaymentOperations(order.paymentStatus, order.status).filter((op) => can(actor, op === "remit" ? "payments.reconcile" : "payments.record"));
  const payment = order.payments[0];
  return (
    <>
      <AdminPageHeader
        title={order.number}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={ORDER_STATUS_TONE[order.status] ?? "neutral"}>{ORDER_STATUS_LABEL[order.status]}</Badge>{SOURCE_LABEL[order.source]} · {formatDateTime(order.placedAt)}</span>}
        actions={<Link href={`/admin/orders/${order.id}/packing-slip`} className={buttonVariants({ variant: "outline", size: "sm" })}>Print packing slip</Link>}
      />
      {sp.created ? <Alert tone="success" className="mb-6">Order {order.number} created. Stock is reserved.</Alert> : null}
      {order.reservationExpiredAt && order.status === "PENDING_CONFIRMATION" ? (
        <Alert tone="warning" className="mb-6" title="Stock reservation expired">
          The order was not confirmed in time, so its reserved stock went back to available on {formatDateTime(order.reservationExpiredAt)}. The order is kept. Re-reserve the stock before confirming it, or cancel it if the customer no longer wants it.
          {can(actor, "orders.update") ? <ReReserveStockForm orderId={order.id} /> : null}
        </Alert>
      ) : null}
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-6">
          <Card className="p-5"><OrderSummary order={order} /></Card>

          <Card>
            <CardHeader><CardTitle>Next step</CardTitle></CardHeader>
            <div className="px-5 pb-5">
              {can(actor, "orders.update") || can(actor, "orders.cancel") ? (
                <StatusChangeForm orderId={order.id} next={next} courierName={order.courierName} trackingCode={order.trackingCode} />
              ) : (
                <p className="text-sm text-muted-foreground">You can view this order but not change it.</p>
              )}
              {order.status === "DELIVERED" || order.status === "PARTIALLY_RETURNED" ? (
                can(actor, "returns.manage") ? (
                  <Link href={`/admin/returns/new?order=${order.id}`} className={buttonVariants({ variant: "outline", size: "sm", className: "mt-3" })}>Start a return</Link>
                ) : null
              ) : null}
              {order.status === "RETURN_REQUESTED" || order.status === "RETURN_APPROVED" ? (
                <p className="mt-3 text-sm text-muted-foreground">A return is in progress; continue it from the return below.</p>
              ) : null}
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle>Internal notes</CardTitle></CardHeader>
            <div className="space-y-4 px-5 pb-5">
              {can(actor, "orders.update") ? <NoteForm orderId={order.id} /> : null}
              {order.notes.length ? (
                <ul className="space-y-3 text-sm">
                  {order.notes.map((n) => (
                    <li key={n.id} className="rounded-lg bg-surface-muted p-3">
                      <p className="whitespace-pre-line">{n.body}</p>
                      <p className="mt-1 text-xs text-muted-foreground">{n.authorName ?? "Staff"} · {formatDateTime(n.createdAt)}</p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No notes yet.</p>
              )}
            </div>
          </Card>
        </div>

        <div className="space-y-6">
          <AssignmentCard actor={actor} orderId={order.id} />
          <RiskCard actor={actor} orderId={order.id} />
          <Card>
            <CardHeader><CardTitle>Customer</CardTitle></CardHeader>
            <div className="space-y-1 px-5 pb-5 text-sm">
              <p className="font-medium">{can(actor, "customers.view") ? <Link href={`/admin/crm/customers/${order.customerId}`} className="hover:underline">{order.contactName}</Link> : order.contactName}</p>
              <p className="font-mono">{order.contactPhoneDisplay}</p>
              {order.contactEmailDisplay ? <p>{order.contactEmailDisplay}</p> : null}
              <p className="pt-2 text-muted-foreground">{a.addressLine}{a.area ? `, ${a.area}` : ""}</p>
              <p className="text-muted-foreground">{a.upazila}, {a.districtName} · {order.shippingZoneName}</p>
              {order.customerNote ? <p className="pt-2">Note: {order.customerNote}</p> : null}
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle>Courier</CardTitle></CardHeader>
            <div className="space-y-2 px-5 pb-5 text-sm">
              {shipment ? (
                <>
                  <p className="flex flex-wrap items-center gap-2">
                    <Badge tone={SHIPMENT_STATUS_TONE[shipment.status]}>{SHIPMENT_STATUS_LABEL[shipment.status]}</Badge>
                    {shipment._count.exceptions ? <Badge tone="danger">{shipment._count.exceptions} exception(s)</Badge> : null}
                  </p>
                  {shipment.status === "NOT_BOOKED" ? <p className="text-danger">This courier booking is not finished. Do not book again: open the shipment and finish it.</p> : null}
                  <p><span className="text-muted-foreground">Courier:</span> {shipment.provider.name}</p>
                  <p><span className="text-muted-foreground">Tracking:</span> <span className="font-mono break-all">{shipment.trackingCode ?? "—"}</span></p>
                  {shipment.consignmentId ? <p><span className="text-muted-foreground">Consignment:</span> <span className="font-mono">{shipment.consignmentId}</span></p> : null}
                  <p><span className="text-muted-foreground">COD to collect:</span> <span className="tabular-nums">{formatMoney(shipment.codAmountMinor, order.currency)}</span></p>
                  {shipment.lastEventAt ? <p className="text-muted-foreground">Last update {formatDateTime(shipment.lastEventAt)}</p> : null}
                  {can(actor, "couriers.view") ? <Link href={`/admin/couriers/${shipment.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>Open shipment</Link> : null}
                </>
              ) : order.trackingCode ? (
                <>
                  <p><span className="text-muted-foreground">Courier:</span> {order.courierName}</p>
                  <p><span className="text-muted-foreground">Tracking:</span> <span className="font-mono">{order.trackingCode}</span></p>
                  {order.shippedAt ? <p className="text-muted-foreground">Shipped {formatDateTime(order.shippedAt)}</p> : null}
                  {order.deliveredAt ? <p className="text-muted-foreground">Delivered {formatDateTime(order.deliveredAt)}</p> : null}
                  {can(actor, "orders.update") && WITH_COURIER.has(order.status) ? <TrackingForm orderId={order.id} courierName={order.courierName ?? ""} trackingCode={order.trackingCode} /> : null}
                </>
              ) : bookable ? (
                <>
                  {apiBookable?.length ? <ApiBookingForm orderId={order.id} providers={apiBookable} /> : null}
                  <p className="text-muted-foreground">{apiBookable?.length ? "Or book with the courier yourself, then enter the tracking code it gives you." : "Book with the courier, then enter the tracking code it gives you. Courier APIs are not connected, so booking is manual."}</p>
                  <BookShipmentForm orderId={order.id} providers={bookable} defaultCod={order.payments[0] && (order.payments[0].status === "COD_UNPAID" || order.payments[0].status === "COD_COLLECTION_PENDING") ? minorToInput(order.payments[0].amountMinor) : "0"} />
                </>
              ) : order.status === "PACKED" ? (
                <p className="text-muted-foreground">Ready to book. Booking a courier needs the couriers.manage permission.</p>
              ) : (
                <p className="text-muted-foreground">Not booked yet. Book a courier once the order is packed.</p>
              )}
              <ApiBookingAttempts actor={actor} orderId={order.id} />
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle>Payment</CardTitle></CardHeader>
            <div className="space-y-2 px-5 pb-5 text-sm">
              <p>{PAYMENT_STATUS_LABEL[order.paymentStatus]}</p>
              {payment ? <p className="text-muted-foreground">{formatMoney(payment.amountMinor, order.currency)} · {PAYMENT_METHOD_LABEL[payment.method]}</p> : null}
              {payment?.collectedAt ? <p className="text-muted-foreground">Collected {formatDateTime(payment.collectedAt)}</p> : null}
              {payment?.remittedAt ? <p className="text-muted-foreground">Remitted {formatDateTime(payment.remittedAt)}</p> : null}
              {payment?.reference ? <p className="text-muted-foreground">Ref: {payment.reference}</p> : null}
              {can(actor, "payments.view") ? <p><Link href={`/admin/payments?q=${encodeURIComponent(order.number)}`} className="underline">Open in payments</Link></p> : null}
              <PaymentForm orderId={order.id} operations={payOps} />
              <AdvanceSection actor={actor} order={order} />
              <OnlinePaymentAttempts actor={actor} orderId={order.id} currency={order.currency} />
            </div>
          </Card>

          <RefundCard actor={actor} orderId={order.id} currency={order.currency} />
          <AttributionCard orderId={order.id} />

          <Card>
            <CardHeader><CardTitle>Invoice</CardTitle></CardHeader>
            <div className="space-y-2 px-5 pb-5 text-sm">
              {order.invoice ? (
                can(actor, "invoices.view") ? (
                  <Link href={`/admin/invoices/${order.invoice.id}`} className="font-medium hover:underline">{order.invoice.number} · {formatDateTime(order.invoice.issuedAt)}</Link>
                ) : (
                  <p className="font-medium">{order.invoice.number} · {formatDateTime(order.invoice.issuedAt)}</p>
                )
              ) : order.status === "CANCELLED" ? (
                <p className="text-muted-foreground">Cancelled orders are not invoiced.</p>
              ) : can(actor, "invoices.issue") ? (
                <IssueInvoiceForm orderId={order.id} />
              ) : (
                <p className="text-muted-foreground">Not issued yet.</p>
              )}
            </div>
          </Card>

          {order.returns.length ? (
            <Card>
              <CardHeader><CardTitle>Returns</CardTitle></CardHeader>
              <ul className="space-y-2 px-5 pb-5 text-sm">
                {order.returns.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2">
                    {can(actor, "returns.manage") ? <Link href={`/admin/returns/${r.id}`} className="font-medium hover:underline">{r.number}</Link> : <span className="font-medium">{r.number}</span>}
                    <Badge tone={RETURN_STATUS_TONE[r.status]}>{RETURN_STATUS_LABEL[r.status]}</Badge>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          <Card>
            <CardHeader><CardTitle>History</CardTitle></CardHeader>
            <ol className="space-y-2 px-5 pb-5 text-sm">
              {order.history.map((h) => (
                <li key={h.id}><span className="font-medium">{ORDER_STATUS_LABEL[h.toStatus]}</span> <span className="text-muted-foreground">· {formatDateTime(h.createdAt)}{h.note ? ` · ${h.note}` : ""}</span></li>
              ))}
            </ol>
          </Card>
          <WorkCard actor={actor} orderId={order.id} />
          {can(actor, "audit.view") ? <Link href={`/admin/audit-logs?entityType=Order&entityId=${order.id}`} className="block text-sm text-muted-foreground hover:underline">Audit history</Link> : null}
          <Link href="/admin/orders" className="block text-sm text-muted-foreground hover:underline">← All orders</Link>
        </div>
      </div>
    </>
  );
}

export default function OrderPage({ params, searchParams }: PageProps<"/admin/orders/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <OrderDetail params={params} searchParams={searchParams} />
    </Suspense>
  );
}
