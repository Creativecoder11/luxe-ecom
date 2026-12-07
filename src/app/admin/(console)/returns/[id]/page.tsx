import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { getReturn, RETURN_STATUS_LABEL, RETURN_STATUS_TONE } from "@/modules/returns/return.service";
import { InspectionForm, ReturnDecisionForm } from "../return-forms";

export const metadata: Metadata = { title: "Return" };

const CONDITION_LABEL = { RESALEABLE: "Resaleable", DAMAGED: "Damaged", MISSING: "Missing" } as const;
const RESOLUTION_LABEL = { REFUND: "Refund", STORE_CREDIT: "Store credit", EXCHANGE: "Exchange", NO_REFUND: "No refund" } as const;

async function ReturnDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireStaff();
  if (!can(actor, "returns.manage")) return <AccessDenied permission="returns.manage" />;
  const ret = await getReturn(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const currency = ret.order.currency;
  const label = (i: (typeof ret.items)[number]) => (i.orderItem.variantTitle ? `${i.orderItem.productTitle} (${i.orderItem.variantTitle})` : i.orderItem.productTitle);
  return (
    <>
      <AdminPageHeader
        title={ret.number}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={RETURN_STATUS_TONE[ret.status]}>{RETURN_STATUS_LABEL[ret.status]}</Badge>Order <Link href={`/admin/orders/${ret.order.id}`} className="underline">{ret.order.number}</Link> · {ORDER_STATUS_LABEL[ret.order.status]}</span>}
      />
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader><CardTitle>Items</CardTitle></CardHeader>
            <Table>
              <THead><tr><Th>Item</Th><Th>SKU</Th><Th>Qty</Th><Th>Condition</Th><Th>Restocked</Th></tr></THead>
              <TBody>
                {ret.items.map((i) => (
                  <Tr key={i.id}>
                    <Td>{label(i)}</Td>
                    <Td className="font-mono text-xs">{i.orderItem.sku}</Td>
                    <Td className="tabular-nums">{i.quantity} of {i.orderItem.quantity}</Td>
                    <Td>{i.condition ? CONDITION_LABEL[i.condition] : "Not inspected"}</Td>
                    <Td>{ret.status === "COMPLETED" ? (i.restock ? "Yes" : "No") : "—"}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </Card>

          {ret.status === "APPROVED" || ret.status === "RECEIVED" ? (
            <Card>
              <CardHeader><CardTitle>Inspect and complete</CardTitle></CardHeader>
              <div className="px-5 pb-5">
                <InspectionForm
                  returnId={ret.id}
                  items={ret.items.map((i) => ({ orderItemId: i.orderItemId, label: label(i), quantity: i.quantity }))}
                  suggestedRefundMinor={ret.suggestedRefund}
                  currency={currency}
                  canRefund={can(actor, "payments.refund")}
                />
              </div>
            </Card>
          ) : null}
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Request</CardTitle></CardHeader>
            <div className="space-y-1 px-5 pb-5 text-sm">
              <p className="font-medium">{ret.reason}</p>
              <p className="text-muted-foreground">{ret.requestedBy === "CUSTOMER" ? "Requested by the customer" : "Opened by staff"} · {formatDateTime(ret.createdAt)}</p>
              <p className="pt-2">{can(actor, "customers.view") ? <Link href={`/admin/crm/customers/${ret.order.customerId}`} className="font-medium hover:underline">{ret.order.contactName}</Link> : ret.order.contactName} ·<span className="font-mono">{ret.phoneDisplay}</span></p>
              {ret.order.deliveredAt ? <p className="text-muted-foreground">Delivered {formatDateTime(ret.order.deliveredAt)}</p> : null}
            </div>
          </Card>

          {ret.status === "REQUESTED" || ret.status === "APPROVED" ? (
            <Card>
              <CardHeader><CardTitle>Decision</CardTitle></CardHeader>
              <div className="px-5 pb-5">
                <ReturnDecisionForm returnId={ret.id} canApprove={ret.status === "REQUESTED"} canReceive={ret.status === "APPROVED"} />
              </div>
            </Card>
          ) : null}

          <Card>
            <CardHeader><CardTitle>Outcome</CardTitle></CardHeader>
            <div className="space-y-1 px-5 pb-5 text-sm">
              {ret.decidedAt ? <p className="text-muted-foreground">Decided {formatDateTime(ret.decidedAt)}</p> : <p className="text-muted-foreground">Awaiting a decision.</p>}
              {ret.receivedAt ? <p className="text-muted-foreground">Parcel received {formatDateTime(ret.receivedAt)}</p> : null}
              {ret.resolution ? <p>{RESOLUTION_LABEL[ret.resolution]}{ret.refundMinor ? ` · ${formatMoney(ret.refundMinor, currency)}` : ""}</p> : null}
              {ret.creditNote ? <p>Credit note <span className="font-medium">{ret.creditNote.number}</span>{ret.order.invoice ? <> against {can(actor, "invoices.view") ? <Link href={`/admin/invoices/${ret.order.invoice.id}`} className="underline">{ret.order.invoice.number}</Link> : ret.order.invoice.number}</> : null}</p> : null}
              {ret.status === "COMPLETED" && ret.refundMinor && !ret.creditNote ? <p className="text-muted-foreground">No credit note: the order had no invoice.</p> : null}
              {ret.resolution === "REFUND" && can(actor, "payments.view") ? <p><Link href={`/admin/payments/refunds?q=${encodeURIComponent(ret.order.number)}`} className="underline">Refunds of this order</Link></p> : null}
              {ret.resolutionNote ?<p className="pt-2 whitespace-pre-line">{ret.resolutionNote}</p> : null}
            </div>
          </Card>
          <Link href="/admin/returns" className="text-sm text-muted-foreground hover:underline">← All returns</Link>
        </div>
      </div>
    </>
  );
}

export default function ReturnPage({ params }: PageProps<"/admin/returns/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <ReturnDetail params={params} />
    </Suspense>
  );
}
