import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState, Skeleton } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { getBusinessId } from "@/modules/business/context";
import { requireCustomer } from "@/modules/identity/session";
import { ORDER_STATUS_LABEL, ORDER_STATUS_TONE, PAYMENT_STATUS_LABEL } from "@/modules/orders/labels";
import { getWholesalePortal } from "@/modules/wholesale/portal.service";
import { ENTRY_KIND_LABEL, formatBig, QUOTE_STATUS_LABEL, QUOTE_STATUS_TONE } from "@/modules/wholesale/rules";
import { QuoteAnswerForm } from "./quote-answer-form";
import { QuoteRequestForm } from "./quote-request-form";

export const metadata: Metadata = { title: "Wholesale" };

async function WholesalePortal() {
  const user = await requireCustomer("/account/wholesale");
  // Only the signed-in customer's own active account; anyone else gets a 404.
  const portal = await getWholesalePortal(await getBusinessId(), user.id);
  if (!portal) notFound();
  const { account } = portal;
  const c = account.currency;
  const zero = BigInt(0);
  const left = account.creditLimitMinor - account.balanceMinor;
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold">{account.companyName}</h2>
        <p className="text-sm text-muted-foreground">{account.dealer ? `Dealer ${account.dealer.code} · ` : ""}Payment due {account.paymentTermsDays} days after the order{account.minOrderMinor > zero ? ` · Minimum order ${formatBig(account.minOrderMinor, c)}` : ""}</p>
      </div>
      <Card className="grid gap-4 p-5 sm:grid-cols-3">
        <div><p className="text-sm text-muted-foreground">{account.balanceMinor < zero ? "In your favour" : "Balance to pay"}</p><p className="text-xl font-semibold tabular-nums">{formatBig(account.balanceMinor < zero ? -account.balanceMinor : account.balanceMinor, c)}</p></div>
        <div><p className="text-sm text-muted-foreground">Overdue</p><p className="text-xl font-semibold tabular-nums">{formatBig(portal.overdueMinor, c)}</p></div>
        <div><p className="text-sm text-muted-foreground">Credit left</p><p className="text-xl font-semibold tabular-nums">{formatBig(left > zero ? left : zero, c)}</p></div>
      </Card>

      <Card>
        <CardHeader><CardTitle>Your price list</CardTitle><CardDescription>Enter quantities to request a quote. We confirm prices, delivery and VAT in the quote.</CardDescription></CardHeader>
        {portal.prices.length === 0 ? (
          <EmptyState title="No price list yet" description="Please contact us to set up your prices." className="m-4" />
        ) : (
          <QuoteRequestForm prices={portal.prices.map((p) => ({ variantId: p.variantId, sku: p.sku, label: p.label, price: formatMoney(p.amountMinor, c), breaks: p.breaks.map((b) => `from ${b.minQty}: ${formatMoney(b.amountMinor, c)}`) }))} />
        )}
      </Card>

      <Card>
        <CardHeader><CardTitle>Quotes</CardTitle><CardDescription>Accept or reject a quote before its valid-until day ends.</CardDescription></CardHeader>
        {portal.quotes.length === 0 ? (
          <EmptyState title="No quotes yet" className="m-4" />
        ) : (
          <ul className="divide-y divide-border">
            {portal.quotes.map((q) => (
              <li key={q.id} className="space-y-3 px-5 py-4 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="flex flex-wrap items-center gap-2"><span className="font-mono font-medium">{q.number}</span><Badge tone={q.expired ? "neutral" : QUOTE_STATUS_TONE[q.status]}>{q.expired ? "Expired" : q.status === "DRAFT" ? "Being prepared" : QUOTE_STATUS_LABEL[q.status]}</Badge></p>
                    <p className="text-xs text-muted-foreground">{formatDate(q.createdAt)}{q.validUntil ? ` · Valid until ${formatDate(q.validUntil)}` : ""}</p>
                  </div>
                  <p className="font-semibold tabular-nums">{q.status === "REQUESTED" || q.status === "DRAFT" ? <span className="font-normal text-muted-foreground">Not final</span> : formatMoney(q.totalMinor, q.currency)}</p>
                </div>
                {q.items.length ? (
                  <details open={q.canAnswer}>
                    <summary className="cursor-pointer text-muted-foreground">Show {q.items.length} product{q.items.length === 1 ? "" : "s"}</summary>
                    <ul className="mt-2 space-y-1">
                      {q.items.map((i) => (
                        <li key={i.sku} className="flex justify-between gap-3"><span className="min-w-0">{i.label} <span className="text-muted-foreground">{i.quantity} × {formatMoney(i.unitPriceMinor, q.currency)}</span></span><span className="tabular-nums">{formatMoney(i.lineTotalMinor, q.currency)}</span></li>
                      ))}
                    </ul>
                    <dl className="mt-2 ml-auto max-w-xs space-y-1 border-t border-border pt-2">
                      <div className="flex justify-between"><dt className="text-muted-foreground">Goods</dt><dd className="tabular-nums">{formatMoney(q.subtotalMinor, q.currency)}</dd></div>
                      <div className="flex justify-between"><dt className="text-muted-foreground">VAT</dt><dd className="tabular-nums">{formatMoney(q.taxMinor, q.currency)}</dd></div>
                      <div className="flex justify-between"><dt className="text-muted-foreground">Delivery</dt><dd className="tabular-nums">{q.shippingMinor > 0 ? formatMoney(q.shippingMinor, q.currency) : "Confirmed with the order"}</dd></div>
                      <div className="flex justify-between font-semibold"><dt>Total</dt><dd className="tabular-nums">{formatMoney(q.totalMinor, q.currency)}</dd></div>
                    </dl>
                  </details>
                ) : null}
                {q.canAnswer ? <QuoteAnswerForm key={q.version} quoteId={q.id} version={q.version} total={formatMoney(q.totalMinor, q.currency)} /> : null}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardHeader><CardTitle>Wholesale orders</CardTitle></CardHeader>
        {portal.orders.length === 0 ? (
          <EmptyState title="No wholesale orders yet" className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Order</Th><Th>Status</Th><Th>Payment</Th><Th className="text-right">Total</Th></tr></THead>
            <TBody>
              {portal.orders.map((o) => (
                <Tr key={o.id}>
                  <Td><Link href={`/account/orders/${encodeURIComponent(o.number)}`} className="font-mono hover:underline">{o.number}</Link><p className="text-xs text-muted-foreground">{formatDate(o.placedAt)}</p></Td>
                  <Td><Badge tone={ORDER_STATUS_TONE[o.status] ?? "neutral"}>{ORDER_STATUS_LABEL[o.status]}</Badge></Td>
                  <Td>{o.paymentMethod === "CREDIT" ? `On account${o.paymentStatus === "PAID" ? " · paid" : o.paymentStatus === "PENDING" ? " · not yet paid" : ""}` : PAYMENT_STATUS_LABEL[o.paymentStatus]}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(o.totalMinor, o.currency)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>

      <Card>
        <CardHeader><CardTitle>Account ledger</CardTitle><CardDescription>The latest 50 entries. Positive amounts are owed by you.</CardDescription></CardHeader>
        {portal.ledger.length === 0 ? (
          <EmptyState title="No entries yet" className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Date</Th><Th>Entry</Th><Th>Due</Th><Th className="text-right">Amount</Th><Th className="text-right">Balance</Th></tr></THead>
            <TBody>
              {portal.ledger.map((e) => (
                <Tr key={e.id}>
                  <Td className="whitespace-nowrap text-muted-foreground">{formatDate(e.createdAt)}</Td>
                  <Td>{ENTRY_KIND_LABEL[e.kind]}<p className="text-xs text-muted-foreground">{[e.order?.number, e.reference].filter(Boolean).join(" · ")}</p></Td>
                  <Td className="whitespace-nowrap text-muted-foreground">{e.dueOn ? formatDate(e.dueOn) : "—"}</Td>
                  <Td className="text-right tabular-nums">{formatBig(e.amountMinor, c)}</Td>
                  <Td className="text-right tabular-nums">{formatBig(e.balanceAfterMinor, c)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </div>
  );
}

export default function WholesalePortalPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
      <WholesalePortal />
    </Suspense>
  );
}
