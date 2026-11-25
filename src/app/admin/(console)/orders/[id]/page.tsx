import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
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
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { getAdminOrder } from "@/modules/orders/admin-orders";
import { ORDER_STATUS_LABEL, ORDER_STATUS_TONE, PAYMENT_STATUS_LABEL, SOURCE_LABEL } from "@/modules/orders/labels";
import { staffTransitionsFrom } from "@/modules/orders/transitions";
import { availablePaymentOperations } from "@/modules/payments/transitions";
import { RETURN_STATUS_LABEL, RETURN_STATUS_TONE } from "@/modules/returns/return.service";
import { IssueInvoiceForm, NoteForm, PaymentForm, StatusChangeForm, TrackingForm } from "../order-forms";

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
  const a = order.addressDisplay;
  const next = staffTransitionsFrom(order.status).filter((s) => can(actor, s === "CANCELLED" ? "orders.cancel" : "orders.update"));
  const payOps = availablePaymentOperations(order.paymentStatus, order.status).filter((op) => can(actor, op === "remit" ? "payments.reconcile" : "payments.record"));
  const payment = order.payments[0];
  return (
    <>
      <AdminPageHeader
        title={order.number}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={ORDER_STATUS_TONE[order.status] ?? "neutral"}>{ORDER_STATUS_LABEL[order.status]}</Badge>{SOURCE_LABEL[order.source]} · {formatDateTime(order.placedAt)}</span>}
      />
      {sp.created ? <Alert tone="success" className="mb-6">Order {order.number} created. Stock is reserved.</Alert> : null}
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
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
          <Card>
            <CardHeader><CardTitle>Customer</CardTitle></CardHeader>
            <div className="space-y-1 px-5 pb-5 text-sm">
              <p className="font-medium">{order.contactName}</p>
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
              {order.trackingCode ? (
                <>
                  <p><span className="text-muted-foreground">Courier:</span> {order.courierName}</p>
                  <p><span className="text-muted-foreground">Tracking:</span> <span className="font-mono">{order.trackingCode}</span></p>
                  {order.shippedAt ? <p className="text-muted-foreground">Shipped {formatDateTime(order.shippedAt)}</p> : null}
                  {order.deliveredAt ? <p className="text-muted-foreground">Delivered {formatDateTime(order.deliveredAt)}</p> : null}
                  {can(actor, "orders.update") && WITH_COURIER.has(order.status) ? <TrackingForm orderId={order.id} courierName={order.courierName ?? ""} trackingCode={order.trackingCode} /> : null}
                </>
              ) : (
                <p className="text-muted-foreground">Not booked yet. Enter the courier and tracking code when you ship. Live courier APIs need provider credentials.</p>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle>Payment</CardTitle></CardHeader>
            <div className="space-y-2 px-5 pb-5 text-sm">
              <p>{PAYMENT_STATUS_LABEL[order.paymentStatus]}</p>
              {payment ? <p className="text-muted-foreground">{formatMoney(payment.amountMinor, order.currency)} cash on delivery</p> : null}
              {payment?.collectedAt ? <p className="text-muted-foreground">Collected {formatDateTime(payment.collectedAt)}</p> : null}
              {payment?.remittedAt ? <p className="text-muted-foreground">Remitted {formatDateTime(payment.remittedAt)}</p> : null}
              {payment?.reference ? <p className="text-muted-foreground">Ref: {payment.reference}</p> : null}
              <PaymentForm orderId={order.id} operations={payOps} />
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle>Invoice</CardTitle></CardHeader>
            <div className="space-y-2 px-5 pb-5 text-sm">
              {order.invoice ? (
                <Link href={`/admin/invoices/${order.invoice.id}`} className="font-medium hover:underline">{order.invoice.number} · {formatDateTime(order.invoice.issuedAt)}</Link>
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
          <Link href="/admin/orders" className="text-sm text-muted-foreground hover:underline">← All orders</Link>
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
