import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm, type RecordField } from "@/components/admin/record-form";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { DISTRICTS } from "@/lib/bd-geo";
import { NotFoundError } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { minorToInput } from "@/modules/catalog/admin-queries";
import { listRepOptions } from "@/modules/distribution/rep.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { getQuote, getQuoteFormData } from "@/modules/wholesale/quote.service";
import { addDays, businessDateKey, canMoveQuote, dateKeyOf, formatBig, priceSourceLabel, QUOTE_STATUS_LABEL, QUOTE_STATUS_TONE } from "@/modules/wholesale/rules";
import { convertQuoteAction, moveQuoteAction } from "../../actions";
import { WholesaleNav } from "../../wholesale-nav";
import { QuoteForm } from "../quote-form";

export const metadata: Metadata = { title: "Quote" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function QuoteDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await requireModule("wholesale");
  if (!can(actor, "wholesale.view")) return <AccessDenied permission="wholesale.view" />;
  const quote = await getQuote(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const manage = can(actor, "wholesale.manage");
  // Reps edit, send and record answers for their own dealers; converting stays with managers.
  const write = quote.canWrite;
  const editable = write && quote.status === "DRAFT";
  const [formData, reps] = editable ? await Promise.all([getQuoteFormData(actor), manage ? listRepOptions(actor) : []]) : [null, []];
  const c = quote.currency;
  const today = businessDateKey();
  const hidden = (to: string): RecordField[] => [{ kind: "hidden", name: "quoteId", value: id }, { kind: "hidden", name: "to", value: to }];
  const left = quote.account.creditLimitMinor - quote.account.balanceMinor;
  const address = quote.contact.address;
  const convertFields: RecordField[] = [
    { kind: "hidden", name: "quoteId", value: id },
    { kind: "select", name: "paymentMethod", label: "Payment", defaultValue: "CREDIT", options: [{ value: "CREDIT", label: "On account" }, { value: "COD", label: "Cash on Delivery" }], hint: `${formatBig(left > BigInt(0) ? left : BigInt(0), c)} of credit left; due ${quote.account.paymentTermsDays} days after the order.` },
    { kind: "text", name: "recipientName", label: "Receiver", defaultValue: address?.recipientName ?? quote.contact.name, required: true, maxLength: 120 },
    { kind: "tel", name: "phone", label: "Receiver's mobile", hint: `Empty uses the customer's number (${quote.contact.phoneDisplay}).` },
    { kind: "select", name: "district", label: "District", defaultValue: address?.district ?? "", required: true, options: [{ value: "", label: "Choose a district" }, ...DISTRICTS.map((d) => ({ value: d.code, label: `${d.name} (${d.division})` }))] },
    { kind: "text", name: "upazila", label: "Upazila or thana", defaultValue: address?.upazila ?? "", required: true, maxLength: 80 },
    { kind: "text", name: "area", label: "Area", defaultValue: address?.area ?? "", maxLength: 120 },
    { kind: "text", name: "addressLine", label: "Address", defaultValue: address?.addressLine ?? "", required: true, wide: true, maxLength: 300 },
    { kind: "text", name: "deliveryFee", label: "Delivery fee (৳)", defaultValue: quote.shippingMinor > 0 ? minorToInput(quote.shippingMinor) : "", inputMode: "decimal", hint: "Empty uses the zone's fee for the weight." },
    { kind: "textarea", name: "note", label: "Order note", maxLength: 500, wide: true },
  ];

  return (
    <>
      <AdminPageHeader
        title={quote.number}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={QUOTE_STATUS_TONE[quote.status]}>{QUOTE_STATUS_LABEL[quote.status]}</Badge>
            {quote.past ? <Badge tone="warning">Past its date</Badge> : null}
            <Link href={`/admin/wholesale/accounts/${quote.account.id}`} className="hover:underline">{quote.account.companyName}</Link>
            {quote.salesRep ? <span>Rep: {quote.salesRep.user.name}</span> : null}
            {quote.validUntil ? <span>Valid until {formatDate(quote.validUntil)}</span> : null}
          </span>
        }
        actions={<WholesaleNav />}
      />
      {sp.created ? <Alert tone="success" className="mb-4">Draft created. Check the prices, then mark it as sent.</Alert> : null}
      {sp.converted && quote.order ? <Alert tone="success" className="mb-4">Order {quote.order.number} was created and its stock is reserved.</Alert> : null}

      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <Table>
              <THead><tr><Th>Product</Th><Th>Price from</Th><Th className="text-right">Quantity</Th><Th className="text-right">Unit price</Th><Th className="text-right">Line</Th></tr></THead>
              <TBody>
                {quote.items.map((i) => (
                  <Tr key={i.variantId}>
                    <Td><p>{i.label}</p><p className="font-mono text-xs text-muted-foreground">{i.sku}</p>{i.available ? null : <Badge tone="danger">No longer sold</Badge>}</Td>
                    <Td>{i.source ? <Badge tone={i.source.source === "RETAIL" ? "warning" : "neutral"}>{priceSourceLabel(i.source)}</Badge> : <span className="text-xs text-muted-foreground">Quoted price (prices changed since)</span>}</Td>
                    <Td className="text-right tabular-nums">{i.quantity}</Td>
                    <Td className="text-right tabular-nums">{formatMoney(i.unitPriceMinor, c)}</Td>
                    <Td className="text-right tabular-nums">{formatMoney(i.lineTotalMinor, c)}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
            <dl className="ml-auto max-w-xs space-y-1 border-t border-border p-5 text-sm">
              <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Goods</dt><dd className="tabular-nums">{formatMoney(quote.subtotalMinor, c)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted-foreground">VAT</dt><dd className="tabular-nums">{formatMoney(quote.taxMinor, c)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Delivery</dt><dd className="tabular-nums">{formatMoney(quote.shippingMinor, c)}</dd></div>
              <div className="flex justify-between gap-4 font-semibold"><dt>Total</dt><dd className="tabular-nums">{formatMoney(quote.totalMinor, c)}</dd></div>
            </dl>
            <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
              {quote.account.priceList ? `Price list: ${quote.account.priceList.name}. Products not on it use their retail price.` : "No price list is assigned: retail prices apply."}
              {quote.account.minOrderMinor > BigInt(0) ? ` Minimum order ${formatBig(quote.account.minOrderMinor, c)} before delivery.` : ""}
            </p>
            {quote.note ? <p className="border-t border-border px-5 py-3 text-sm whitespace-pre-wrap">{quote.note}</p> : null}
          </Card>

          {write && !manage && quote.status === "ACCEPTED" ? <Alert tone="info">The quote is accepted. A manager creates the order from it.</Alert> : null}
          {manage && quote.status === "ACCEPTED" && !quote.past ? (
            <Card>
              <CardHeader><CardTitle>Create the order</CardTitle><CardDescription>Uses the quoted prices. VAT, delivery, minimum order, credit limit and stock are checked now.</CardDescription></CardHeader>
              <CardContent>
                <RecordForm idPrefix="convert" action={convertQuoteAction} fields={convertFields} columns={2} submitLabel="Create order" pendingLabel="Creating…" confirm="The order is confirmed, its stock is reserved and, on account, the amount is charged to the account." />
              </CardContent>
            </Card>
          ) : null}

          {editable && formData ? (
            <section aria-label="Edit draft" className="space-y-3">
              <h2 className="text-lg font-semibold">Edit draft</h2>
              <QuoteForm
                asRep={formData.asRep}
                accounts={[]}
                variants={[...formData.variants, ...quote.items.filter((i) => !formData.variants.some((v) => v.id === i.variantId)).map((i) => ({ id: i.variantId, label: `${i.label} (${i.sku})` }))]}
                reps={reps}
                today={today}
                initial={{ quoteId: id, accountId: quote.account.id, salesRepId: quote.salesRepId ?? "", validUntil: quote.validUntil ? dateKeyOf(quote.validUntil) : "", deliveryFee: quote.shippingMinor > 0 ? minorToInput(quote.shippingMinor) : "", note: quote.note ?? "", items: quote.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })) }}
              />
            </section>
          ) : null}
        </div>

        <div className="space-y-6">
          {quote.order ? (
            <Card>
              <CardHeader><CardTitle>Order</CardTitle></CardHeader>
              <CardContent>{can(actor, "orders.view") ? <Link href={`/admin/orders/${quote.order.id}`} className="font-mono font-medium hover:underline">{quote.order.number}</Link> : <span className="font-mono font-medium">{quote.order.number}</span>}</CardContent>
            </Card>
          ) : null}
          {write && !quote.order && (canMoveQuote(quote.status, "SENT") || canMoveQuote(quote.status, "REJECTED")) ? (
            <Card>
              <CardHeader><CardTitle>Next step</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                {quote.status === "REQUESTED" ? <RecordForm idPrefix="draft" action={moveQuoteAction} submitLabel="Prepare as draft" fields={hidden("DRAFT")} /> : null}
                {canMoveQuote(quote.status, "SENT") ? (
                  <RecordForm idPrefix="send" action={moveQuoteAction} submitLabel="Mark as sent" confirm="Prices are worked out again and then frozen. Nothing is emailed: share the quote with the customer yourself." fields={[...hidden("SENT"), { kind: "date", name: "validUntil", label: "Valid until", required: true, min: today, defaultValue: quote.validUntil && dateKeyOf(quote.validUntil) >= today ? dateKeyOf(quote.validUntil) : addDays(today, 14) }]} />
                ) : null}
                {canMoveQuote(quote.status, "ACCEPTED") && !quote.past ? <RecordForm idPrefix="accept" action={moveQuoteAction} submitLabel="Record acceptance" fields={hidden("ACCEPTED")} /> : null}
                {quote.status === "SENT" ? <RecordForm idPrefix="redraft" action={moveQuoteAction} submitLabel="Return to draft" variant="outline" fields={hidden("DRAFT")} /> : null}
                {canMoveQuote(quote.status, "EXPIRED") && quote.past ? <RecordForm idPrefix="expire" action={moveQuoteAction} submitLabel="Mark as expired" variant="outline" confirm="An expired quote cannot be reopened." fields={hidden("EXPIRED")} /> : null}
                {canMoveQuote(quote.status, "REJECTED") ? <RecordForm idPrefix="reject" action={moveQuoteAction} collapsedLabel="Reject quote" submitLabel="Reject quote" variant="danger" confirm="A rejected quote cannot be reopened." fields={[...hidden("REJECTED"), { kind: "text", name: "reason", label: "Reason", required: true, maxLength: 300 }]} /> : null}
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}

export default function QuotePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <QuoteDetail params={params} searchParams={searchParams} />
    </Suspense>
  );
}
