import { randomUUID } from "node:crypto";
import { Download, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm, type RecordField } from "@/components/admin/record-form";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { minorToInput } from "@/modules/catalog/admin-queries";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { ORDER_STATUS_LABEL, PAYMENT_METHOD_LABEL } from "@/modules/orders/labels";
import { getAccount, listPriceListOptions } from "@/modules/wholesale/account.service";
import { quoteWriter } from "@/modules/distribution/rep-scope";
import { getAging, getLedger, getStatement, listOpenCreditOrders, listUnallocatedPayments, statementRange } from "@/modules/wholesale/credit.service";
import { ACCOUNT_STATUS_LABEL, ACCOUNT_STATUS_TONE, AGING_BUCKETS, AGING_LABEL, displayMinor, ENTRY_KIND_LABEL, ENTRY_KIND_TONE, formatBig, QUOTE_STATUS_LABEL, QUOTE_STATUS_TONE } from "@/modules/wholesale/rules";
import { Pager } from "../../../pager";
import { accountPaymentAction, accountStatusAction, adjustmentAction, allocatePaymentAction, creditLimitAction, settleOrderAction, updateAccountAction } from "../../actions";
import { WholesaleNav } from "../../wholesale-nav";

export const metadata: Metadata = { title: "Wholesale account" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

type LedgerRow = Awaited<ReturnType<typeof getLedger>>["rows"][number];

function EntryRow({ e, orders }: { e: LedgerRow; orders: boolean }) {
  return (
    <Tr>
      <Td className="whitespace-nowrap text-muted-foreground">{formatDateTime(e.createdAt)}</Td>
      <Td>
        <Badge tone={ENTRY_KIND_TONE[e.kind]}>{ENTRY_KIND_LABEL[e.kind]}</Badge>
        <p className="mt-1 text-xs text-muted-foreground">{[e.method ? PAYMENT_METHOD_LABEL[e.method] : null, e.reference, e.note].filter(Boolean).join(" · ")}</p>
      </Td>
      <Td>{!e.order ? "—" : orders ? <Link href={`/admin/orders/${e.order.id}`} className="font-mono hover:underline">{e.order.number}</Link> : <span className="font-mono">{e.order.number}</span>}</Td>
      <Td className="whitespace-nowrap text-muted-foreground">{e.dueOn ? formatDate(e.dueOn) : "—"}</Td>
      <Td className="text-right tabular-nums">{formatBig(e.amountMinor, e.currency)}</Td>
      <Td className="text-right tabular-nums">{formatBig(e.balanceAfterMinor, e.currency)}</Td>
    </Tr>
  );
}

const LEDGER_HEAD = <THead><tr><Th>Date</Th><Th>Entry</Th><Th>Order</Th><Th>Due</Th><Th className="text-right">Amount</Th><Th className="text-right">Balance</Th></tr></THead>;

async function AccountDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await requireModule("wholesale");
  if (!can(actor, "wholesale.view")) return <AccessDenied permission="wholesale.view" />;
  const account = await getAccount(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const showStatement = first(sp.from) !== undefined || first(sp.to) !== undefined;
  const range = statementRange(first(sp.from), first(sp.to));
  const manage = can(actor, "wholesale.manage");
  const credit = can(actor, "wholesale.credit");
  const orders = can(actor, "orders.view");
  const [aging, openOrders, ledger, statement, lists, writer, unallocated] = await Promise.all([
    getAging(actor, id),
    listOpenCreditOrders(actor, id),
    showStatement ? null : getLedger(actor, id, Number(first(sp.page) ?? 1) || 1),
    showStatement ? getStatement(actor, id, range) : null,
    manage ? listPriceListOptions(actor) : [],
    quoteWriter(actor),
    credit ? listUnallocatedPayments(actor, id) : [],
  ]);
  const payable = openOrders.filter((o) => o.outstandingMinor > BigInt(0)).map((o) => ({ value: o.id, label: `${o.number}, ${formatBig(o.outstandingMinor, account.currency)} left` }));
  const c = account.currency;
  const zero = BigInt(0);
  const available = account.creditLimitMinor - account.balanceMinor;
  const termsFields: RecordField[] = [
    { kind: "hidden", name: "accountId", value: id },
    { kind: "text", name: "companyName", label: "Company or shop name", defaultValue: account.companyName, required: true, maxLength: 160 },
    { kind: "select", name: "priceListId", label: "Price list", defaultValue: account.priceListId ?? "", options: [{ value: "", label: "None (retail prices)" }, ...lists.map((l) => ({ value: l.id, label: l.name }))] },
    { kind: "text", name: "paymentTermsDays", label: "Payment terms (days)", defaultValue: String(account.paymentTermsDays), inputMode: "numeric" },
    { kind: "text", name: "minOrder", label: "Minimum order (৳)", defaultValue: minorToInput(displayMinor(account.minOrderMinor)), inputMode: "decimal" },
    { kind: "textarea", name: "note", label: "Note (staff only)", defaultValue: account.note ?? "", maxLength: 1000 },
  ];

  return (
    <>
      <AdminPageHeader
        title={account.companyName}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={ACCOUNT_STATUS_TONE[account.status]}>{ACCOUNT_STATUS_LABEL[account.status]}</Badge>
            {can(actor, "customers.view") ? <Link href={`/admin/crm/customers/${account.customer.id}`} className="hover:underline">{account.customer.name}</Link> : account.customer.name}
            <span>{account.phoneDisplay}</span>
            {account.dealer ? <span>Dealer {account.dealer.code}{account.dealer.salesRep ? ` · ${account.dealer.salesRep.user.name}` : ""}</span> : null}
          </span>
        }
        actions={<><WholesaleNav /><Link href={`/admin/wholesale/quotes?account=${id}`} className={buttonVariants({ variant: "outline" })}>All quotes</Link>{writer && account.status === "ACTIVE" ? <Link href={`/admin/wholesale/quotes/new?account=${id}`} className={buttonVariants()}><Plus /> New quote</Link> : null}</>}
      />
      {sp.created ? <Alert tone="success" className="mb-4">Account opened as pending. Activate it when it is ready to order.</Alert> : null}
      {!account.customer.userId ? <Alert tone="info" className="mb-4">This customer has no login, so they cannot use the wholesale portal.</Alert> : null}

      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-6">
          <Card className="grid gap-4 p-5 sm:grid-cols-3">
            <div><p className="text-sm text-muted-foreground">{account.balanceMinor < zero ? "In credit" : "Owed"}</p><p className="text-xl font-semibold tabular-nums">{formatBig(account.balanceMinor < zero ? -account.balanceMinor : account.balanceMinor, c)}</p></div>
            <div><p className="text-sm text-muted-foreground">Credit limit</p><p className="text-xl font-semibold tabular-nums">{formatBig(account.creditLimitMinor, c)}</p></div>
            <div><p className="text-sm text-muted-foreground">Credit left</p><p className="text-xl font-semibold tabular-nums">{formatBig(available > zero ? available : zero, c)}</p></div>
          </Card>

          <Card>
            <CardHeader><CardTitle>Aging</CardTitle><CardDescription>Open amounts by days past due. Payments cover their own order first, then the oldest charge.</CardDescription></CardHeader>
            <Table>
              <THead><tr>{AGING_BUCKETS.map((b) => <Th key={b} className="text-right">{AGING_LABEL[b]}</Th>)}<Th className="text-right">Unapplied credit</Th></tr></THead>
              <TBody><Tr>{AGING_BUCKETS.map((b) => <Td key={b} className="text-right tabular-nums">{formatBig(aging.buckets[b], c)}</Td>)}<Td className="text-right tabular-nums">{formatBig(aging.unappliedMinor, c)}</Td></Tr></TBody>
            </Table>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{showStatement ? "Statement" : "Ledger"}</CardTitle>
              <CardDescription>Positive amounts are owed by the account. Entries are never changed or deleted.</CardDescription>
            </CardHeader>
            <form className="flex flex-wrap items-end gap-2 px-5 pb-4 text-sm" aria-label="Statement period">
              <label className="flex flex-col gap-1"><span className="text-xs text-muted-foreground">From</span><Input type="date" name="from" defaultValue={range.from} className="h-9 w-40" /></label>
              <label className="flex flex-col gap-1"><span className="text-xs text-muted-foreground">To</span><Input type="date" name="to" defaultValue={range.to} className="h-9 w-40" /></label>
              <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Show statement</button>
              <a href={`/admin/wholesale/accounts/${id}/export?from=${range.from}&to=${range.to}`} className={buttonVariants({ variant: "outline", size: "sm" })} download><Download /> Download CSV</a>
              {showStatement ? <Link href={`/admin/wholesale/accounts/${id}`} className={buttonVariants({ variant: "ghost", size: "sm" })}>Show full ledger</Link> : null}
            </form>
            {statement ? (
              <>
                <p className="px-5 pb-3 text-sm">Opening balance on {formatDate(`${range.from}T00:00:00+06:00`)}: <span className="font-medium tabular-nums">{formatBig(statement.openingMinor, c)}</span></p>
                {statement.entries.length === 0 ? <EmptyState title="No entries in this period" className="m-4" /> : <Table>{LEDGER_HEAD}<TBody>{statement.entries.map((e) => <EntryRow key={e.id} e={e} orders={orders} />)}</TBody></Table>}
                <p className="border-t border-border px-5 py-3 text-sm">Closing balance on {formatDate(`${range.to}T00:00:00+06:00`)}: <span className="font-medium tabular-nums">{formatBig(statement.closingMinor, c)}</span></p>
                {statement.truncated ? <Alert tone="warning" className="m-4">Only the first entries of this period are shown. Choose a shorter period.</Alert> : null}
              </>
            ) : null}
            {ledger ? (
              <>
                {ledger.rows.length === 0 ? <EmptyState title="No entries yet" description="Orders on account, payments and adjustments appear here." className="m-4" /> : <Table>{LEDGER_HEAD}<TBody>{ledger.rows.map((e) => <EntryRow key={e.id} e={e} orders={orders} />)}</TBody></Table>}
                <Pager page={ledger.page} pageCount={ledger.pageCount} params={{}} basePath={`/admin/wholesale/accounts/${id}`} />
              </>
            ) : null}
          </Card>

          <Card>
            <CardHeader><CardTitle>Orders waiting for payment</CardTitle></CardHeader>
            {openOrders.length === 0 ? (
              <EmptyState title="No unpaid orders on account" className="m-4" />
            ) : (
              <Table>
                <THead><tr><Th>Order</Th><Th>Status</Th><Th className="text-right">Total</Th><Th className="text-right">Left to pay</Th>{credit ? <Th><span className="sr-only">Close</span></Th> : null}</tr></THead>
                <TBody>
                  {openOrders.map((o) => (
                    <Tr key={o.id}>
                      <Td>{orders ? <Link href={`/admin/orders/${o.id}`} className="font-mono hover:underline">{o.number}</Link> : <span className="font-mono">{o.number}</span>}<p className="text-xs text-muted-foreground">{formatDate(o.placedAt)}</p></Td>
                      <Td>{ORDER_STATUS_LABEL[o.status]}</Td>
                      <Td className="text-right tabular-nums">{formatMoney(o.totalMinor, c)}</Td>
                      <Td className="text-right tabular-nums">{formatBig(o.outstandingMinor, c)}</Td>
                      {credit ? (
                        <Td>
                          {o.outstandingMinor <= zero ? (
                            <RecordForm idPrefix={`settle-${o.id}`} action={settleOrderAction} fields={[{ kind: "hidden", name: "accountId", value: id }, { kind: "hidden", name: "orderId", value: o.id }]} submitLabel="Close payment" variant="outline" confirm="Nothing is left on this order. Its payment is closed: paid if a payment was allocated to it, otherwise void." />
                          ) : null}
                        </Td>
                      ) : null}
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>

          <Card>
            <CardHeader><CardTitle>Recent quotes</CardTitle></CardHeader>
            {account.quotes.length === 0 ? (
              <EmptyState title="No quotes yet" className="m-4" />
            ) : (
              <Table>
                <THead><tr><Th>Quote</Th><Th>Status</Th><Th className="text-right">Total</Th><Th>Created</Th></tr></THead>
                <TBody>
                  {account.quotes.map((q) => (
                    <Tr key={q.id}>
                      <Td><Link href={`/admin/wholesale/quotes/${q.id}`} className="font-mono hover:underline">{q.number}</Link></Td>
                      <Td><Badge tone={QUOTE_STATUS_TONE[q.status]}>{QUOTE_STATUS_LABEL[q.status]}</Badge></Td>
                      <Td className="text-right tabular-nums">{formatMoney(q.totalMinor, q.currency)}</Td>
                      <Td className="text-muted-foreground">{formatDate(q.createdAt)}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
        </div>

        <div className="space-y-6">
          {manage ? (
            <Card>
              <CardHeader><CardTitle>Status</CardTitle></CardHeader>
              <CardContent>
                {account.status === "ACTIVE" ? (
                  <RecordForm idPrefix="suspend" action={accountStatusAction} collapsedLabel="Suspend account" variant="danger" submitLabel="Suspend account" confirm="No new quotes or orders until it is active again. Payments can still be recorded." fields={[{ kind: "hidden", name: "accountId", value: id }, { kind: "hidden", name: "to", value: "SUSPENDED" }, { kind: "text", name: "reason", label: "Reason", required: true, maxLength: 300 }]} />
                ) : (
                  <RecordForm idPrefix="activate" action={accountStatusAction} submitLabel={account.status === "PENDING" ? "Activate account" : "Reactivate account"} fields={[{ kind: "hidden", name: "accountId", value: id }, { kind: "hidden", name: "to", value: "ACTIVE" }]} />
                )}
              </CardContent>
            </Card>
          ) : null}
          {credit ? (
            <Card>
              <CardHeader><CardTitle>Record a payment</CardTitle></CardHeader>
              <CardContent>
                <RecordForm
                  idPrefix="payment"
                  action={accountPaymentAction}
                  submitLabel="Record payment"
                  confirm="The payment lowers the balance and cannot be edited afterwards."
                  fields={[
                    { kind: "hidden", name: "accountId", value: id },
                    { kind: "hidden", name: "idempotencyKey", value: randomUUID() },
                    { kind: "text", name: "amount", label: "Amount (৳)", required: true, inputMode: "decimal" },
                    { kind: "select", name: "method", label: "Method", options: [{ value: "BANK", label: "Bank transfer" }, { value: "CASH", label: "Cash" }], defaultValue: "BANK" },
                    { kind: "text", name: "reference", label: "Reference", maxLength: 120 },
                    { kind: "select", name: "orderId", label: "Allocate to order", hint: "The order becomes paid when nothing is left on it.", options: [{ value: "", label: "No order (allocate later)" }, ...payable] },
                    { kind: "text", name: "note", label: "Note", maxLength: 300 },
                  ]}
                />
              </CardContent>
            </Card>
          ) : null}
          {unallocated.length ? (
            <Card>
              <CardHeader><CardTitle>Payments not on an order</CardTitle><CardDescription>Allocate them to an order. The balance stays the same; the ledger gets two entries that cancel out.</CardDescription></CardHeader>
              <CardContent className="space-y-4">
                {payable.length === 0 ? <p className="text-sm text-muted-foreground">No order has an amount to pay.</p> : null}
                {unallocated.map((p) => (
                  <div key={p.id} className="space-y-2">
                    <p className="text-sm"><span className="font-medium tabular-nums">{formatBig(p.leftMinor, c)}</span> left of {formatBig(-p.amountMinor, c)}<span className="block text-xs text-muted-foreground">{[formatDate(p.createdAt), p.method ? PAYMENT_METHOD_LABEL[p.method] : null, p.reference].filter(Boolean).join(" · ")}</span></p>
                    {payable.length ? (
                      <RecordForm
                        idPrefix={`alloc-${p.id}`}
                        action={allocatePaymentAction}
                        collapsedLabel="Allocate to an order"
                        submitLabel="Allocate payment"
                        confirm="The allocation cannot be edited afterwards. The order becomes paid when nothing is left on it."
                        fields={[
                          { kind: "hidden", name: "accountId", value: id },
                          { kind: "hidden", name: "paymentEntryId", value: p.id },
                          { kind: "hidden", name: "idempotencyKey", value: randomUUID() },
                          { kind: "select", name: "orderId", label: "Order", required: true, options: [{ value: "", label: "Choose an order" }, ...payable] },
                          { kind: "text", name: "amount", label: "Amount (৳)", required: true, inputMode: "decimal", defaultValue: minorToInput(displayMinor(p.leftMinor)) },
                        ]}
                      />
                    ) : null}
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}
          {credit ? (
            <Card>
              <CardHeader><CardTitle>Credit limit and adjustments</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <RecordForm idPrefix="limit" action={creditLimitAction} collapsedLabel="Change credit limit" submitLabel="Change limit" fields={[{ kind: "hidden", name: "accountId", value: id }, { kind: "text", name: "creditLimit", label: "Credit limit (৳)", defaultValue: minorToInput(displayMinor(account.creditLimitMinor)), required: true, inputMode: "decimal" }, { kind: "text", name: "reason", label: "Reason", required: true, maxLength: 300 }]} />
                <RecordForm
                  idPrefix="adjust"
                  action={adjustmentAction}
                  collapsedLabel="Adjust the balance"
                  submitLabel="Record adjustment"
                  confirm="The adjustment changes what the account owes and cannot be edited afterwards."
                  fields={[
                    { kind: "hidden", name: "accountId", value: id },
                    { kind: "hidden", name: "idempotencyKey", value: randomUUID() },
                    { kind: "select", name: "direction", label: "Change", options: [{ value: "increase", label: "Increase what is owed" }, { value: "decrease", label: "Decrease what is owed" }], defaultValue: "increase" },
                    { kind: "text", name: "amount", label: "Amount (৳)", required: true, inputMode: "decimal" },
                    { kind: "text", name: "reason", label: "Reason", required: true, maxLength: 300 },
                  ]}
                />
              </CardContent>
            </Card>
          ) : null}
          <Card>
            <CardHeader><CardTitle>Terms</CardTitle></CardHeader>
            <CardContent>
              {manage ? (
                <RecordForm idPrefix="terms" action={updateAccountAction} fields={termsFields} submitLabel="Save terms" />
              ) : (
                <dl className="space-y-2 text-sm">
                  <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Price list</dt><dd>{account.priceList?.name ?? "Retail prices"}</dd></div>
                  <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Payment terms</dt><dd>{account.paymentTermsDays} days</dd></div>
                  <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Minimum order</dt><dd className="tabular-nums">{formatBig(account.minOrderMinor, c)}</dd></div>
                </dl>
              )}
              <p className="mt-3 text-xs text-muted-foreground">Opened {formatDate(account.createdAt)}.</p>
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}

export default function AccountPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <AccountDetail params={params} searchParams={searchParams} />
    </Suspense>
  );
}
