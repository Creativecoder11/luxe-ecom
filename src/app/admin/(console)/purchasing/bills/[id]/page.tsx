import { randomBytes } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert, Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { PAYMENT_METHOD_LABEL } from "@/modules/orders/labels";
import { BILL_STATUS_LABEL, BILL_STATUS_TONE, businessDate } from "@/modules/purchasing/bill-rules";
import { getBill } from "@/modules/purchasing/bill.service";
import { SupplierPaymentForm, VoidBillForm } from "../bill-forms";

export const metadata: Metadata = { title: "Supplier bill" };

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

async function BillDetail({ params, searchParams }: Props) {
  const [{ id }, sp, actor] = await Promise.all([params, searchParams, requireModule("payables")]);
  if (!can(actor, "payables.view")) return <AccessDenied permission="payables.view" />;
  const b = await getBill(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const manage = can(actor, "payables.manage");
  const m = (minor: number) => formatMoney(minor, b.currency);
  return (
    <>
      <AdminPageHeader
        title={b.number}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={BILL_STATUS_TONE[b.status]}>{BILL_STATUS_LABEL[b.status]}</Badge> {b.supplierName} · bill {b.supplierRef}{b.daysLate ? <Badge tone="danger">{b.daysLate} day(s) late</Badge> : null}</span>}
      />
      {sp.created ? <Alert tone="success" className="mb-4">Bill recorded.</Alert> : null}
      <div className="grid gap-6 xl:grid-cols-[1fr_24rem]">
        <div className="space-y-6">
          <Card className="p-5">
            <dl className="grid gap-4 text-sm sm:grid-cols-3">
              <div><dt className="text-muted-foreground">Amount</dt><dd className="text-lg font-semibold tabular-nums">{m(b.amountMinor)}</dd></div>
              <div><dt className="text-muted-foreground">Paid</dt><dd className="text-lg font-semibold tabular-nums">{m(b.paidMinor)}</dd></div>
              <div><dt className="text-muted-foreground">Balance</dt><dd className="text-lg font-semibold tabular-nums">{m(b.balanceMinor)}</dd></div>
              <div><dt className="text-muted-foreground">Bill date</dt><dd>{formatDate(b.billDate)}</dd></div>
              <div><dt className="text-muted-foreground">Due</dt><dd>{formatDate(b.dueDate ?? b.billDate)}</dd></div>
              <div><dt className="text-muted-foreground">Recorded</dt><dd>{formatDateTime(b.createdAt)}{b.createdByName ? ` by ${b.createdByName}` : ""}</dd></div>
            </dl>
            {b.note ? <p className="mt-4 text-sm text-muted-foreground">Note: {b.note}</p> : null}
            {b.voidReason ? <p className="mt-4 text-sm text-danger">Voided: {b.voidReason}</p> : null}
          </Card>
          {b.purchaseOrder ? (
            <Card className="p-5">
              <h2 className="font-semibold">
                Compared with{" "}
                {can(actor, "purchasing.view") ? <Link href={`/admin/purchasing/${b.purchaseOrder.id}`} className="font-mono hover:underline">{b.purchaseOrder.number}</Link> : <span className="font-mono">{b.purchaseOrder.number}</span>}
              </h2>
              <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
                <div><dt className="text-muted-foreground">Goods received</dt><dd className="font-medium tabular-nums">{m(b.purchaseOrder.receivedMinor)}</dd></div>
                <div><dt className="text-muted-foreground">Billed (all bills)</dt><dd className="font-medium tabular-nums">{m(b.purchaseOrder.billedMinor)}</dd></div>
                <div><dt className="text-muted-foreground">Difference</dt><dd className={b.purchaseOrder.differenceMinor > 0 ? "font-medium tabular-nums text-danger" : "font-medium tabular-nums"}>{m(b.purchaseOrder.differenceMinor)}</dd></div>
              </dl>
              <p className="mt-2 text-xs text-muted-foreground">Received value is the quantity received at purchase order cost. Void bills are not counted.</p>
            </Card>
          ) : null}
          <Card>
            <CardHeader><CardTitle>Payments</CardTitle></CardHeader>
            {b.payments.length === 0 ? (
              <EmptyState title="No payments yet" className="border-0" />
            ) : (
              <Table>
                <THead><tr><Th>Date</Th><Th>Method</Th><Th>Reference</Th><Th>Recorded by</Th><Th className="text-right">Amount</Th></tr></THead>
                <TBody>
                  {b.payments.map((p) => (
                    <Tr key={p.id}>
                      <Td>{formatDate(p.paidOn)}</Td>
                      <Td>{PAYMENT_METHOD_LABEL[p.method]}</Td>
                      <Td>{p.reference ?? "—"}</Td>
                      <Td className="text-muted-foreground">{p.recordedByName ?? "—"}</Td>
                      <Td className="text-right tabular-nums">{m(p.amountMinor)}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
        </div>
        <div className="space-y-6">
          {b.isOpen && manage ? (
            <Card>
              <CardHeader><CardTitle>Record a payment</CardTitle></CardHeader>
              <div className="px-5 pb-5"><SupplierPaymentForm billId={b.id} balance={b.balanceText} today={businessDate()} idempotencyKey={randomBytes(18).toString("base64url")} /></div>
            </Card>
          ) : null}
          {b.canVoid && manage ? <VoidBillForm billId={b.id} /> : null}
          <Link href="/admin/purchasing/bills" className="block text-sm text-muted-foreground hover:underline">← All bills</Link>
        </div>
      </div>
    </>
  );
}

export default function BillPage({ params, searchParams }: Props) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <BillDetail params={params} searchParams={searchParams} />
    </Suspense>
  );
}
