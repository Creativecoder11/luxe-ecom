import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { minorToInput } from "@/modules/catalog/admin-queries";
import { can } from "@/modules/identity/actor";
import { isAssignedOnly } from "@/modules/identity/scope";
import { requireStaff } from "@/modules/identity/session";
import { requireNoLocationLimit } from "@/modules/features/guard";
import { PAYMENT_STATUS_LABEL } from "@/modules/orders/labels";
import { CHARGE_KIND_LABEL, REMITTANCE_RESULT_LABEL, REMITTANCE_RESULT_TONE, REMITTANCE_STATUS_LABEL, REMITTANCE_STATUS_TONE } from "@/modules/shipments/remittance-rules";
import { getRemittance } from "@/modules/shipments/remittance.service";
import { ScopeHidden } from "../../../finance/finance-shell";
import { ReceivedForm, ReconcileForm, RemittanceLineForm, RemoveLineButton, VoidRemittanceForm } from "../../remittance-forms";

export const metadata: Metadata = { title: "COD remittance" };

async function RemittanceDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireStaff();
  await requireNoLocationLimit(actor);
  if (!can(actor, "couriers.reconcile")) return <AccessDenied permission="couriers.reconcile" />;
  if (await isAssignedOnly(actor)) return <><AdminPageHeader title="COD remittance" /><ScopeHidden /></>;
  const r = await getRemittance(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const m = (minor: number) => formatMoney(minor, r.currency);
  const draft = r.status === "DRAFT";
  const mismatched = r.items.filter((i) => i.result !== "MATCHED").length;
  const summary = `${r.items.length - mismatched} matched line(s) will be remitted${mismatched ? `; ${mismatched} line(s) stay as discrepancies` : ""}. Difference ${m(r.differenceMinor)}.`;
  return (
    <>
      <AdminPageHeader
        title={r.number}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={REMITTANCE_STATUS_TONE[r.status]}>{REMITTANCE_STATUS_LABEL[r.status]}</Badge>{r.provider.name} · statement {r.statementRef} · {formatDate(r.statementDate)}</span>}
      />
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          {draft ? (
            <Card>
              <CardHeader><CardTitle>Add a parcel from the statement</CardTitle></CardHeader>
              <div className="px-5 pb-5"><RemittanceLineForm remittanceId={r.id} /></div>
            </Card>
          ) : null}
          <Card>
            <CardHeader><CardTitle>Statement lines</CardTitle></CardHeader>
            {r.items.length === 0 ? (
              <EmptyState title="No lines yet" description="Add each parcel on the courier's statement with the COD it says it collected." className="m-4" />
            ) : (
              <Table>
                <THead><tr><Th>Tracking</Th><Th>Order</Th><Th>Expected</Th><Th>Collected</Th><Th>Charge</Th><Th>Result</Th>{draft ? <Th><span className="sr-only">Remove</span></Th> : null}</tr></THead>
                <TBody>
                  {r.items.map((i) => (
                    <Tr key={i.id}>
                      <Td className="font-mono">{i.shipment ? <Link href={`/admin/couriers/${i.shipment.id}`} className="hover:underline">{i.trackingCode}</Link> : i.trackingCode}</Td>
                      <Td>{i.shipment ? <><Link href={`/admin/orders/${i.shipment.order.id}`} className="hover:underline">{i.shipment.order.number}</Link><p className="text-xs text-muted-foreground">{PAYMENT_STATUS_LABEL[i.shipment.order.paymentStatus]}</p></> : <span className="text-muted-foreground">Not ours</span>}</Td>
                      <Td className="tabular-nums">{m(i.expectedMinor)}</Td>
                      <Td className="tabular-nums">{m(i.collectedMinor)}</Td>
                      <Td className="tabular-nums">{m(i.chargeMinor)}</Td>
                      <Td><Badge tone={REMITTANCE_RESULT_TONE[i.result]}>{REMITTANCE_RESULT_LABEL[i.result]}</Badge>{i.settledAt ? <p className="text-xs text-muted-foreground">Remitted {formatDateTime(i.settledAt)}</p> : null}</Td>
                      {draft ? <Td><RemoveLineButton lineId={i.id} /></Td> : null}
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
          {r.charges.length ? (
            <Card>
              <CardHeader><CardTitle>Charges recorded</CardTitle></CardHeader>
              <ul className="space-y-1 px-5 pb-5 text-sm">
                {r.charges.map((c) => <li key={c.id}>{CHARGE_KIND_LABEL[c.kind]} · <span className="tabular-nums">{m(c.amountMinor)}</span>{c.voidedAt ? <span className="text-muted-foreground"> · voided: {c.voidReason}</span> : null}</li>)}
              </ul>
            </Card>
          ) : null}
        </div>
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Totals</CardTitle></CardHeader>
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 px-5 pb-5 text-sm tabular-nums">
              <dt className="text-muted-foreground">Expected COD (ours)</dt><dd>{m(r.totals.expectedMinor)}</dd>
              <dt className="text-muted-foreground">Collected (courier)</dt><dd>{m(r.totals.collectedMinor)}</dd>
              <dt className="text-muted-foreground">Charges deducted</dt><dd>{m(r.totals.chargesMinor)}</dd>
              <dt className="text-muted-foreground">Net due per statement</dt><dd>{m(r.totals.netDueMinor)}</dd>
              <dt className="text-muted-foreground">Received</dt><dd>{m(r.receivedMinor)}</dd>
              <dt className="font-medium">Difference</dt><dd className={r.differenceMinor === 0 ? "font-medium" : "font-medium text-danger"}>{m(r.differenceMinor)}</dd>
            </dl>
            <p className="px-5 pb-5 text-xs text-muted-foreground">Difference = received + charges − expected. Zero means the cash and the charges account exactly for the COD we expected.{r.payoutGapMinor !== 0 ? ` The courier paid ${m(Math.abs(r.payoutGapMinor))} ${r.payoutGapMinor < 0 ? "less" : "more"} than its own statement says.` : ""}</p>
          </Card>
          {draft ? (
            <Card>
              <CardHeader><CardTitle>Reconcile</CardTitle></CardHeader>
              <div className="space-y-4 px-5 pb-5">
                <ReceivedForm remittanceId={r.id} received={minorToInput(r.receivedMinor)} />
                {r.items.length ? <ReconcileForm remittanceId={r.id} summary={summary} /> : null}
                <VoidRemittanceForm remittanceId={r.id} />
              </div>
            </Card>
          ) : (
            <Card>
              <CardHeader><CardTitle>History</CardTitle></CardHeader>
              <div className="space-y-1 px-5 pb-5 text-sm text-muted-foreground">
                <p>Created {formatDateTime(r.createdAt)}</p>
                {r.reconciledAt ? <p>Reconciled {formatDateTime(r.reconciledAt)}</p> : null}
                {r.voidedAt ? <p>Voided {formatDateTime(r.voidedAt)}: {r.voidReason}</p> : null}
                <p>Final: corrections are entered as a new statement.</p>
              </div>
            </Card>
          )}
          <Link href="/admin/couriers/remittances" className="text-sm text-muted-foreground hover:underline">← All remittances</Link>
        </div>
      </div>
    </>
  );
}

export default function RemittancePage({ params }: PageProps<"/admin/couriers/remittances/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <RemittanceDetail params={params} />
    </Suspense>
  );
}
