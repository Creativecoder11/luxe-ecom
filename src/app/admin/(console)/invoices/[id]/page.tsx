import { Download } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { getInvoice } from "@/modules/invoices/invoice.service";
import { PrintButton } from "../../orders/orders-client";

export const metadata: Metadata = { title: "Invoice" };

async function InvoiceDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireStaff();
  if (!can(actor, "invoices.view")) return <AccessDenied permission="invoices.view" />;
  const invoice = await getInvoice(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const s = invoice.snapshot;
  const m = (minor: number) => formatMoney(minor, s.currency, { showDecimals: true });
  const credited = invoice.creditNotes.reduce((n, c) => n + c.amountMinor, 0);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <nav aria-label="Related records" className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <Link href="/admin/invoices" className="hover:underline">← All invoices</Link>
          {can(actor, "orders.view") ? <Link href={`/admin/orders/${invoice.order.id}`} className="hover:underline">Order {invoice.order.number}</Link> : null}
          {can(actor, "customers.view") ? <Link href={`/admin/crm/customers/${invoice.order.customerId}`} className="hover:underline">Customer</Link> : null}
          {can(actor, "payments.view") ? <Link href={`/admin/payments?q=${encodeURIComponent(invoice.order.number)}`} className="hover:underline">Payments</Link> : null}
        </nav>
        <span className="flex gap-2">
          <a href={`/admin/invoices/${invoice.id}/pdf`} className={buttonVariants({ variant: "outline", size: "sm" })} download><Download /> Download PDF</a>
          <PrintButton />
        </span>
      </div>
      <Card className="mx-auto max-w-3xl p-4 sm:p-8 print:max-w-none print:border-0 print:p-0 print:shadow-none">
        <header className="flex flex-wrap items-start justify-between gap-6 border-b border-border pb-6">
          <div>
            <p className="text-2xl font-bold">{s.seller.name}</p>
            {s.seller.vatRegistrationNumber ? <p className="text-sm text-muted-foreground">BIN {s.seller.vatRegistrationNumber}</p> : null}
            {s.seller.phone ? <p className="text-sm text-muted-foreground">{s.seller.phone}</p> : null}
            {s.seller.email ? <p className="text-sm text-muted-foreground">{s.seller.email}</p> : null}
          </div>
          <div className="text-right">
            <h1 className="text-xl font-semibold">{s.seller.vatRegistrationNumber ? "Tax invoice" : "Invoice"}</h1>
            <p className="font-mono text-lg">{invoice.number}</p>
            <p className="text-sm text-muted-foreground">Issued {formatDate(invoice.issuedAt)}</p>
            <p className="text-sm text-muted-foreground">Order {s.orderNumber} · {formatDate(s.placedAt)}</p>
          </div>
        </header>
        <section className="grid gap-4 py-6 text-sm sm:grid-cols-2">
          <div>
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Bill to</p>
            <p className="mt-1 font-medium">{s.buyer.name}</p>
            <p>{s.buyer.phone}</p>
            {s.buyer.email ? <p>{s.buyer.email}</p> : null}
            <p className="text-muted-foreground">{s.buyer.address}</p>
          </div>
          <div className="sm:text-right">
            <p className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">Payment</p>
            <p className="mt-1">{s.paymentMethod === "COD" ? "Cash on Delivery" : s.paymentMethod}</p>
            <p className="text-muted-foreground">Prices {s.pricesIncludeTax ? "include" : "exclude"} VAT</p>
          </div>
        </section>
        <div className="overflow-x-auto print:overflow-visible">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground uppercase">
              <th className="py-2 font-medium">Item</th><th className="py-2 text-right font-medium">Qty</th><th className="py-2 text-right font-medium">Unit price</th><th className="py-2 text-right font-medium">VAT</th><th className="py-2 text-right font-medium">Amount</th>
            </tr>
          </thead>
          <tbody>
            {s.lines.map((l, i) => (
              <tr key={i} className="border-b border-border/60">
                <td className="py-2"><p>{l.description}</p><p className="font-mono text-xs text-muted-foreground">{l.sku}</p></td>
                <td className="py-2 text-right tabular-nums">{l.quantity}</td>
                <td className="py-2 text-right tabular-nums">{m(l.unitPriceMinor)}</td>
                <td className="py-2 text-right tabular-nums">{l.taxRateBasisPoints / 100}%</td>
                <td className="py-2 text-right tabular-nums">{m(l.unitPriceMinor * l.quantity)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        <dl className="ml-auto mt-4 w-full max-w-xs space-y-1 text-sm">
          <div className="flex justify-between"><dt>Subtotal</dt><dd className="tabular-nums">{m(s.subtotalMinor)}</dd></div>
          {s.discountMinor ? <div className="flex justify-between"><dt>Discount</dt><dd className="tabular-nums">−{m(s.discountMinor)}</dd></div> : null}
          <div className="flex justify-between"><dt>Delivery</dt><dd className="tabular-nums">{m(s.shippingMinor)}</dd></div>
          {s.codFeeMinor ? <div className="flex justify-between"><dt>COD fee</dt><dd className="tabular-nums">{m(s.codFeeMinor)}</dd></div> : null}
          <div className="flex justify-between text-muted-foreground"><dt>VAT {s.pricesIncludeTax ? "(included)" : ""}</dt><dd className="tabular-nums">{m(s.taxMinor)}</dd></div>
          <div className="flex justify-between border-t border-border pt-2 text-base font-semibold"><dt>Total</dt><dd className="tabular-nums">{m(s.totalMinor)}</dd></div>
          {credited ? <div className="flex justify-between text-danger"><dt>Credited</dt><dd className="tabular-nums">−{m(credited)}</dd></div> : null}
        </dl>
        {invoice.creditNotes.length ? (
          <section className="mt-8 border-t border-border pt-4 text-sm">
            <h2 className="font-semibold">Credit notes</h2>
            <ul className="mt-2 space-y-1">
              {invoice.creditNotes.map((c) => <li key={c.id}><span className="font-mono">{c.number}</span> · {m(c.amountMinor)} · {c.reason} · {formatDateTime(c.issuedAt)}{c.returnId && can(actor, "returns.manage") ? <Link href={`/admin/returns/${c.returnId}`} className="ml-1 underline print:hidden">Open return</Link> : null}</li>)}
            </ul>
          </section>
        ) : null}
        <p className="mt-8 text-xs text-muted-foreground">This invoice was issued from the order snapshot and cannot be changed. Corrections are made with credit notes.</p>
      </Card>
    </>
  );
}

export default function InvoicePage({ params }: PageProps<"/admin/invoices/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <InvoiceDetail params={params} />
    </Suspense>
  );
}
