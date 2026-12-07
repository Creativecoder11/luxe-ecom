import { randomBytes } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { getReceipt } from "@/modules/pos/sale.service";
import { PrintButton } from "../../../orders/orders-client";
import { ReturnSaleForm } from "../../pos-forms";

export const metadata: Metadata = { title: "Receipt" };

async function Receipt({ params }: { params: Promise<{ orderId: string }> }) {
  const [{ orderId }, actor] = await Promise.all([params, requireModule("pos")]);
  if (!can(actor, "pos.sell")) return <AccessDenied permission="pos.sell" />;
  const r = await getReceipt(actor, orderId).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const m = (minor: number) => formatMoney(minor, r.currency);
  return (
    <div className="grid items-start gap-6 xl:grid-cols-[auto_1fr]">
      <div>
        <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
          <Link href="/admin/pos" className={buttonVariants({ size: "sm" })}>Start new sale</Link>
          <PrintButton />
          <Link href={`/admin/pos/shifts/${r.shift.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>Open shift {r.shift.number}</Link>
        </div>
        <Card className="mx-auto w-full max-w-sm p-5 text-sm print:mx-0 print:max-w-[80mm] print:border-0 print:p-0 print:shadow-none">
          <header className="space-y-0.5 border-b border-dashed border-border pb-3 text-center">
            <h1 className="text-lg font-bold">{r.store.name || r.location.name}</h1>
            <p>{r.location.name}</p>
            {r.location.address ? <p className="text-xs text-muted-foreground">{r.location.address}</p> : null}
            {r.location.phone ?? r.store.phone ? <p className="text-xs text-muted-foreground">{r.location.phone ?? r.store.phone}</p> : null}
            {r.store.vatRegistrationNumber ? <p className="text-xs text-muted-foreground">BIN {r.store.vatRegistrationNumber}</p> : null}
          </header>
          <dl className="space-y-0.5 border-b border-dashed border-border py-3 text-xs">
            <div className="flex justify-between"><dt>Receipt</dt><dd className="font-mono">{r.number}</dd></div>
            <div className="flex justify-between"><dt>Date</dt><dd>{formatDateTime(r.placedAt)}</dd></div>
            <div className="flex justify-between"><dt>Register</dt><dd>{r.register} · {r.shift.number}</dd></div>
            <div className="flex justify-between"><dt>Cashier</dt><dd>{r.cashierName}</dd></div>
            <div className="flex justify-between"><dt>Customer</dt><dd>{r.customerName}{r.customerPhone ? ` · ${r.customerPhone}` : ""}</dd></div>
          </dl>
          <ul className="space-y-2 border-b border-dashed border-border py-3">
            {r.items.map((i) => (
              <li key={i.id}>
                <p>{i.label}</p>
                <div className="flex justify-between text-xs tabular-nums"><span>{i.quantity} × {m(i.unitPriceMinor)} <span className="font-mono text-muted-foreground">{i.sku}</span></span><span>{m(i.unitPriceMinor * i.quantity)}</span></div>
                {i.returned ? <p className="text-xs font-medium">Returned: {i.returned}</p> : null}
              </li>
            ))}
          </ul>
          <dl className="space-y-1 py-3 tabular-nums">
            <div className="flex justify-between"><dt>Subtotal</dt><dd>{m(r.subtotalMinor)}</dd></div>
            <div className="flex justify-between text-xs text-muted-foreground"><dt>VAT{r.pricesIncludeTax ? " (included)" : ""}</dt><dd>{m(r.taxMinor)}</dd></div>
            <div className="flex justify-between text-base font-bold"><dt>Total</dt><dd>{m(r.totalMinor)}</dd></div>
            <div className="flex justify-between"><dt>Cash received</dt><dd>{m(r.tenderedMinor)}</dd></div>
            <div className="flex justify-between"><dt>Change</dt><dd>{m(r.changeMinor)}</dd></div>
            {r.refunds.map((f) => <div key={f.id} className="flex justify-between font-medium"><dt>Refund {f.number}</dt><dd>−{m(f.amountMinor)}</dd></div>)}
          </dl>
        </Card>
      </div>
      {can(actor, "pos.manage") ? (
        <Card className="print:hidden">
          <CardHeader>
            <CardTitle>Return</CardTitle>
            <CardDescription>
              {r.canReturn
                ? "Take items back and refund the cash while this shift is open."
                : r.shift.open
                  ? "This sale is fully returned, or has a return in progress."
                  : "This shift is closed. Open a return from the order on the Returns page."}
            </CardDescription>
          </CardHeader>
          <div className="space-y-4 px-5 pb-5">
            <Badge tone={r.status === "DELIVERED" ? "success" : "warning"}>{ORDER_STATUS_LABEL[r.status]}</Badge>
            <ReturnSaleForm
              orderId={r.id}
              enabled={r.canReturn}
              items={r.items.filter((i) => i.returnable > 0).map((i) => ({ id: i.id, label: i.label, sku: i.sku, returnable: i.returnable }))}
              idempotencyKey={randomBytes(18).toString("base64url")}
            />
          </div>
        </Card>
      ) : null}
    </div>
  );
}

export default function ReceiptPage({ params }: { params: Promise<{ orderId: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Receipt params={params} />
    </Suspense>
  );
}
