import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { getShift } from "@/modules/pos/shift.service";
import { PrintButton } from "../../../orders/orders-client";
import { CloseShiftForm } from "../../pos-forms";

export const metadata: Metadata = { title: "POS shift" };

function Line({ label, children, strong }: { label: string; children: ReactNode; strong?: boolean }) {
  return <div className={strong ? "flex justify-between border-t border-border pt-2 font-semibold" : "flex justify-between"}><dt className={strong ? undefined : "text-muted-foreground"}>{label}</dt><dd className="tabular-nums">{children}</dd></div>;
}

async function ShiftDetail({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, actor] = await Promise.all([params, requireModule("pos")]);
  if (!can(actor, "pos.sell")) return <AccessDenied permission="pos.sell" />;
  const s = await getShift(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const open = s.status === "OPEN";
  return (
    <>
      <AdminPageHeader
        title={s.number}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={open ? "info" : "neutral"}>{open ? "Open" : "Closed"}</Badge> {s.register.location.name} · {s.register.name} · {s.cashierName}</span>}
        actions={<span className="flex gap-2 print:hidden"><PrintButton /><Link href="/admin/pos/shifts" className={buttonVariants({ variant: "outline", size: "sm" })}>All shifts</Link></span>}
      />
      <div className="grid items-start gap-6 xl:grid-cols-[1fr_24rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader><CardTitle>Sales</CardTitle></CardHeader>
            {s.posSales.length === 0 ? (
              <EmptyState title="No sales yet" className="border-0" />
            ) : (
              <Table>
                <THead><tr><Th>Receipt</Th><Th>Time</Th><Th>Customer</Th><Th>Status</Th><Th className="text-right">Total</Th></tr></THead>
                <TBody>
                  {s.posSales.map((p) => (
                    <Tr key={p.orderId}>
                      <Td><Link href={`/admin/pos/receipt/${p.orderId}`} className="font-mono font-medium hover:underline">{p.order.number}</Link></Td>
                      <Td className="text-muted-foreground">{formatDateTime(p.createdAt)}</Td>
                      <Td>{p.order.contactName}</Td>
                      <Td>{p.order.status === "DELIVERED" ? "Sold" : ORDER_STATUS_LABEL[p.order.status]}</Td>
                      <Td className="text-right tabular-nums">{formatMoney(p.order.totalMinor, p.order.currency)}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
          {s.refunds.length ? (
            <Card>
              <CardHeader><CardTitle>Refunds</CardTitle></CardHeader>
              <Table>
                <THead><tr><Th>Refund</Th><Th>Time</Th><Th>Receipt</Th><Th>Reason</Th><Th className="text-right">Amount</Th></tr></THead>
                <TBody>
                  {s.refunds.map((f) => (
                    <Tr key={f.id}>
                      <Td className="font-mono">{f.number}</Td>
                      <Td className="text-muted-foreground">{formatDateTime(f.createdAt)}</Td>
                      <Td><Link href={`/admin/pos/receipt/${f.order.id}`} className="font-mono hover:underline">{f.order.number}</Link></Td>
                      <Td>{f.reason}</Td>
                      <Td className="text-right tabular-nums">{formatMoney(f.amountMinor, f.currency)}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </Card>
          ) : null}
        </div>
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>{open ? "X report (so far)" : "Z report (final)"}</CardTitle></CardHeader>
            <dl className="space-y-2 px-5 pb-5 text-sm">
              <Line label="Opened">{formatDateTime(s.openedAt)}</Line>
              {s.closedAt ? <Line label="Closed">{formatDateTime(s.closedAt)}{s.closedByName ? ` · ${s.closedByName}` : ""}</Line> : null}
              <Line label="Receipts">{s.totals.saleCount}</Line>
              <Line label="Units sold">{s.totals.units}</Line>
              <Line label="Sales">{formatMoney(s.totals.salesMinor)}</Line>
              <Line label="VAT in sales">{formatMoney(s.totals.vatMinor)}</Line>
              <Line label={`Refunds (${s.totals.refundCount})`}>−{formatMoney(s.totals.refundsMinor)}</Line>
              <Line label="Net sales" strong>{formatMoney(s.totals.salesMinor - s.totals.refundsMinor)}</Line>
              <Line label="Opening cash">{formatMoney(s.openingFloatMinor)}</Line>
              <Line label="Cash received">{formatMoney(s.totals.tenderedMinor)}</Line>
              <Line label="Change given">−{formatMoney(s.totals.changeMinor)}</Line>
              <Line label="Expected cash" strong>{formatMoney(s.totals.expectedCashMinor)}</Line>
              {s.countedCashMinor !== null ? <Line label="Counted cash">{formatMoney(s.countedCashMinor)}</Line> : null}
              {s.differenceMinor !== null ? <Line label="Difference" strong><span className={s.differenceMinor ? "text-danger" : undefined}>{formatMoney(s.differenceMinor)}</span></Line> : null}
              {s.closeNote ? <p className="pt-2 text-muted-foreground">Note: {s.closeNote}</p> : null}
            </dl>
          </Card>
          {s.canClose ? (
            <Card className="print:hidden">
              <CardHeader><CardTitle>Close shift</CardTitle></CardHeader>
              <div className="px-5 pb-5"><CloseShiftForm shiftId={s.id} expectedMinor={s.totals.expectedCashMinor} /></div>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}

export default function ShiftPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <ShiftDetail params={params} />
    </Suspense>
  );
}
