import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { ORDER_STATUS_LABEL, PAYMENT_STATUS_LABEL } from "@/modules/orders/labels";
import { EVENT_SOURCE_LABEL, EXCEPTION_KIND_LABEL, PROVIDER_STATUS_LABEL, PROVIDER_STATUS_TONE, SHIPMENT_STATUS_LABEL, SHIPMENT_STATUS_TONE } from "@/modules/shipments/labels";
import { CHARGE_KIND_LABEL } from "@/modules/shipments/remittance-rules";
import { listShipmentCharges } from "@/modules/shipments/remittance.service";
import { getShipment } from "@/modules/shipments/shipment.service";
import { nextShipmentStatuses } from "@/modules/shipments/transitions";
import { getShipmentApiState } from "@/modules/shipments/api-booking.service";
import { cancellationPath } from "@/modules/shipments/cancellation.rules";
import { CancelWithCourierForm, ResolveBookingForm } from "../api-forms";
import { CourierChargeForm, VoidChargeForm } from "../remittance-forms";
import { CorrectTrackingForm, OpenExceptionForm, ResolveExceptionForm, ShipmentEventForm } from "../shipment-forms";

export const metadata: Metadata = { title: "Shipment" };

async function ShipmentDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireStaff();
  if (!can(actor, "couriers.view")) return <AccessDenied permission="couriers.view" />;
  const s = await getShipment(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const manage = can(actor, "couriers.manage");
  const reconcile = can(actor, "couriers.reconcile");
  const charges = reconcile ? await listShipmentCharges(actor, s.id) : [];
  const next = s.cancelledAt ? [] : nextShipmentStatuses(s.status, s.statusBeforeException);
  // An API booking without a recorded result (api-booking.service.ts).
  const unfinished = s.status === "NOT_BOOKED" && !s.cancelledAt;
  const api = await getShipmentApiState(actor, s.id);
  const cancelPath = s.cancelledAt ? null : cancellationPath(s.status, s.statusBeforeException);
  // A cancelled order cannot be shipped, so a confirmed booking of it can only be cancelled.
  const canRecordBooking = !s.trackingCode || s.order.status === "PACKED";
  const finished = s.cancelledAt !== null || s.status === "DELIVERED" || s.status === "RETURNED_TO_ORIGIN";
  const open = s.exceptions.filter((e) => e.status === "OPEN");
  const resolved = s.exceptions.filter((e) => e.status === "RESOLVED");
  const who = (actorId: string | null) => (actorId ? (s.actorNames[actorId] ?? "Staff") : "System");
  return (
    <>
      <AdminPageHeader
        title={`Shipment ${s.trackingCode ?? ""}`.trim()}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={SHIPMENT_STATUS_TONE[s.status]}>{SHIPMENT_STATUS_LABEL[s.status]}</Badge>
            {s.provider.name} · Order <Link href={`/admin/orders/${s.order.id}`} className="underline">{s.order.number}</Link> · {ORDER_STATUS_LABEL[s.order.status]}
          </span>
        }
        actions={s.trackingCode && !s.cancelledAt && can(actor, "orders.view") ? <Link href={`/admin/couriers/${s.id}/label`} className={buttonVariants({ variant: "outline", size: "sm" })}>Print label</Link> : undefined}
      />
      {s.cancelledAt ? (
        <Alert tone="warning" className="mb-6" title={`Cancelled ${formatDateTime(s.cancelledAt)}`}>
          {s.cancelReason ?? "No reason recorded."} Nothing more can be recorded on this shipment. <Link href={`/admin/orders/${s.order.id}`} className="underline">Open the order</Link>
        </Alert>
      ) : null}
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-6">
          {manage && unfinished ? (
            <Card>
              <CardHeader><CardTitle>Finish this booking</CardTitle></CardHeader>
              <div className="px-5 pb-5">
                <p className="mb-3 text-sm text-muted-foreground">
                  {s.trackingCode
                    ? `${s.provider.name} confirmed this booking with tracking code ${s.trackingCode}, but it is not recorded on the order yet. Nothing is sent to the courier again.`
                    : `A booking was sent to ${s.provider.name} and its result is not known. Check the courier's panel, then say what you found. The order cannot be booked again until then.`}
                </p>
                {canRecordBooking ? (
                  <ResolveBookingForm shipmentId={s.id} orderId={s.order.id} trackingCode={s.trackingCode ?? ""} consignmentId={s.consignmentId ?? ""} />
                ) : (
                  <p className="text-sm">The order is now {ORDER_STATUS_LABEL[s.order.status]?.toLowerCase()}, so this booking cannot be recorded. Cancel it with the courier, then record the cancellation under Courier.</p>
                )}
              </div>
            </Card>
          ) : null}
          {manage && s.status !== "NOT_BOOKED" && !s.cancelledAt ? (
            <Card>
              <CardHeader><CardTitle>Record a tracking update</CardTitle></CardHeader>
              <div className="px-5 pb-5">
                <p className="mb-3 text-sm text-muted-foreground">Enter what the courier reported (app, SMS or call). Delivery, failure and return update the order, its stock and its COD payment.</p>
                <ShipmentEventForm shipmentId={s.id} next={next} initialKey={randomUUID()} />
              </div>
            </Card>
          ) : null}

          <Card>
            <CardHeader><CardTitle>Timeline</CardTitle></CardHeader>
            <ol className="space-y-3 px-5 pb-5 text-sm">
              {s.events.map((e) => (
                <li key={e.id} className="rounded-lg bg-surface-muted p-3">
                  <p className="flex flex-wrap items-center gap-2">
                    <Badge tone={SHIPMENT_STATUS_TONE[e.status]}>{SHIPMENT_STATUS_LABEL[e.status]}</Badge>
                    <span className="text-muted-foreground">{formatDateTime(e.occurredAt)}{e.location ? ` · ${e.location}` : ""}</span>
                  </p>
                  {e.note ? <p className="mt-1 whitespace-pre-line">{e.note}</p> : null}
                  {e.providerStatusRaw ? <p className="mt-1 font-mono text-xs text-muted-foreground">Courier: {e.providerStatusRaw}</p> : null}
                  <p className="mt-1 text-xs text-muted-foreground">{EVENT_SOURCE_LABEL[e.source]} · {who(e.actorId)}{e.recordedAt.getTime() - e.occurredAt.getTime() > 60_000 ? ` · recorded ${formatDateTime(e.recordedAt)}` : ""}</p>
                </li>
              ))}
            </ol>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Courier</CardTitle></CardHeader>
            <div className="space-y-2 px-5 pb-5 text-sm">
              <p><span className="text-muted-foreground">Courier:</span> {s.provider.name}</p>
              <p><span className="text-muted-foreground">Tracking:</span> <span className="font-mono">{s.trackingCode ?? "—"}</span></p>
              <p><span className="text-muted-foreground">Consignment:</span> <span className="font-mono">{s.consignmentId ?? "—"}</span></p>
              <p><span className="text-muted-foreground">COD to collect:</span> <span className="tabular-nums">{formatMoney(s.codAmountMinor, s.currency)}</span></p>
              <p><span className="text-muted-foreground">Quoted charge:</span> <span className="tabular-nums">{s.chargeMinor === null ? "—" : formatMoney(s.chargeMinor, s.currency)}</span></p>
              {s.bookedAt ? <p className="text-muted-foreground">Booked {formatDateTime(s.bookedAt)}</p> : null}
              {s.deliveredAt ? <p className="text-muted-foreground">Delivered {formatDateTime(s.deliveredAt)}</p> : null}
              {s.returnedAt ? <p className="text-muted-foreground">Returned {formatDateTime(s.returnedAt)}</p> : null}
              {s.backfilled ? <p className="text-muted-foreground">Imported from the order record when shipments were introduced.</p> : null}
              {manage && s.status !== "NOT_BOOKED" && !s.cancelledAt ? <CorrectTrackingForm shipmentId={s.id} trackingCode={s.trackingCode ?? ""} consignmentId={s.consignmentId ?? ""} /> : null}
              {manage && cancelPath ? (
                <CancelWithCourierForm shipmentId={s.id} courier={s.provider.name} path={cancelPath} api={s.status === "BOOKED" && api.cancelKind ? { kind: api.cancelKind, note: api.cancelNote } : null} />
              ) : finished ? null : cancelPath ? (
                <p className="text-xs text-muted-foreground">Cancelling with the courier needs the couriers.manage permission.</p>
              ) : (
                <p className="text-xs text-muted-foreground">The courier has the parcel, so it can no longer be cancelled. Record a failed delivery or a return instead.</p>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle>API connection</CardTitle></CardHeader>
            <div className="space-y-2 px-5 pb-5 text-sm">
              <p><Badge tone={PROVIDER_STATUS_TONE[api.status]}>{PROVIDER_STATUS_LABEL[api.status]}</Badge></p>
              {api.reason ? <p className="text-muted-foreground">{api.reason}</p> : null}
              {api.missingEnv.length ? <p className="text-muted-foreground">Missing: <span className="font-mono text-xs break-all">{api.missingEnv.join(", ")}</span></p> : null}
              {api.hasAdapter ? <p className="text-muted-foreground">{api.lastCheckAt ? `Last check ${formatDateTime(api.lastCheckAt)}` : "Never checked."}{api.verifiedAt ? ` · last success ${formatDateTime(api.verifiedAt)}` : ""}</p> : null}
              {api.lastCheckError ? <p className="text-danger">{api.lastCheckError}</p> : null}
              {api.hasAdapter ? <p className="text-muted-foreground">Cancelling: {api.cancelNote}</p> : null}
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle>Order</CardTitle></CardHeader>
            <div className="space-y-1 px-5 pb-5 text-sm">
              <Link href={`/admin/orders/${s.order.id}`} className="font-medium hover:underline">{s.order.number}</Link>
              <p>{ORDER_STATUS_LABEL[s.order.status]}</p>
              <p className="text-muted-foreground">{PAYMENT_STATUS_LABEL[s.order.paymentStatus]}</p>
              <p className="pt-2">{s.order.contactName}</p>
              <p className="font-mono">{s.phoneDisplay}</p>
              {s.order.shippingZoneName ? <p className="text-muted-foreground">{s.order.shippingZoneName}</p> : null}
            </div>
          </Card>

          <Card>
            <CardHeader><CardTitle>Exceptions</CardTitle></CardHeader>
            <div className="space-y-3 px-5 pb-5 text-sm">
              {open.length === 0 ? <p className="text-muted-foreground">No open exceptions.</p> : null}
              {open.map((e) => (
                <div key={e.id} className="rounded-lg border border-danger/40 p-3">
                  <p className="font-medium">{EXCEPTION_KIND_LABEL[e.kind]}</p>
                  {e.note ? <p className="text-muted-foreground">{e.note}</p> : null}
                  <p className="text-xs text-muted-foreground">Opened {formatDateTime(e.openedAt)} · {who(e.openedById)}</p>
                  {manage ? <ResolveExceptionForm exceptionId={e.id} /> : null}
                </div>
              ))}
              {manage ? <OpenExceptionForm shipmentId={s.id} /> : null}
              {resolved.length ? (
                <ul className="space-y-2 border-t border-border pt-3">
                  {resolved.map((e) => (
                    <li key={e.id}>
                      <p>{EXCEPTION_KIND_LABEL[e.kind]} <span className="text-muted-foreground">· resolved {e.resolvedAt ? formatDateTime(e.resolvedAt) : ""} · {who(e.resolvedById)}</span></p>
                      {e.resolution ? <p className="text-xs text-muted-foreground">{e.resolution}</p> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </Card>
          {reconcile ? (
            <Card>
              <CardHeader><CardTitle>Courier charges</CardTitle></CardHeader>
              <div className="space-y-3 px-5 pb-5 text-sm">
                {charges.length === 0 ? <p className="text-muted-foreground">No charges recorded. Charges deducted on a courier statement are added when it is reconciled.</p> : null}
                <ul className="space-y-2">
                  {charges.map((c) => (
                    <li key={c.id} className={c.voidedAt ? "text-muted-foreground line-through" : undefined}>
                      {CHARGE_KIND_LABEL[c.kind]} · <span className="tabular-nums">{formatMoney(c.amountMinor, c.currency)}</span> · {formatDateTime(c.createdAt)}
                      {c.note ? <span className="block text-xs text-muted-foreground no-underline">{c.note}</span> : null}
                      {c.voidedAt ? <span className="block text-xs no-underline">Voided: {c.voidReason}</span> : <VoidChargeForm chargeId={c.id} />}
                    </li>
                  ))}
                </ul>
                <CourierChargeForm shipmentId={s.id} initialKey={randomUUID()} />
              </div>
            </Card>
          ) : null}
          <Link href="/admin/couriers" className="text-sm text-muted-foreground hover:underline">← All shipments</Link>
        </div>
      </div>
    </>
  );
}

export default function ShipmentPage({ params }: PageProps<"/admin/couriers/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <ShipmentDetail params={params} />
    </Suspense>
  );
}
