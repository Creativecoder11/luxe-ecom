import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { getDealer } from "@/modules/distribution/dealer.service";
import { quoteWriter } from "@/modules/distribution/rep-scope";
import { listRepOptions } from "@/modules/distribution/rep.service";
import { weekdayList } from "@/modules/distribution/rules";
import { isModuleEnabled } from "@/modules/features/flags";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { ORDER_STATUS_LABEL, ORDER_STATUS_TONE, PAYMENT_STATUS_LABEL } from "@/modules/orders/labels";
import { ACCOUNT_STATUS_LABEL, ACCOUNT_STATUS_TONE, formatBig, QUOTE_STATUS_LABEL, QUOTE_STATUS_TONE } from "@/modules/wholesale/rules";
import { dealerRepAction, dealerStatusAction } from "../actions";

export const metadata: Metadata = { title: "Dealer" };

async function DealerDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireModule("dealers");
  if (!can(actor, "distribution.view")) return <AccessDenied permission="distribution.view" />;
  const dealer = await getDealer(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const manage = can(actor, "distribution.manage");
  // Money and quotes belong to wholesale: its permission and switch decide whether they are shown.
  const [reps, wholesaleOn, writer] = await Promise.all([manage ? listRepOptions(actor) : [], isModuleEnabled(actor.businessId, "wholesale"), quoteWriter(actor)]);
  const wholesale = wholesaleOn && can(actor, "wholesale.view");
  const c = dealer.account.currency;
  const current = dealer.salesRep;
  return (
    <>
      <AdminPageHeader
        title={dealer.account.companyName}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={ACCOUNT_STATUS_TONE[dealer.status]}>{ACCOUNT_STATUS_LABEL[dealer.status]}</Badge><span className="font-mono">{dealer.code}</span><span>{dealer.contact.name} · {dealer.contact.phone}</span></span>}
        actions={
          wholesale ? (
            <>
              <Link href={`/admin/wholesale/accounts/${dealer.account.id}`} className={buttonVariants({ variant: "outline" })}>Open wholesale account</Link>
              <Link href={`/admin/wholesale/quotes?account=${dealer.account.id}`} className={buttonVariants({ variant: "outline" })}>All quotes</Link>
              {writer && dealer.account.status === "ACTIVE" && (writer.all || dealer.salesRepId === writer.repId) ? <Link href={`/admin/wholesale/quotes/new?account=${dealer.account.id}`} className={buttonVariants()}>New quote</Link> : null}
            </>
          ) : null
        }
      />
      {dealer.account.status === "ACTIVE" ? null : <Alert tone="warning" className="mb-4">The wholesale account is {ACCOUNT_STATUS_LABEL[dealer.account.status].toLowerCase()}, so this dealer cannot order.</Alert>}
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-6">
          {wholesale ? (
            <Card className="grid gap-4 p-5 sm:grid-cols-2">
              <div><p className="text-sm text-muted-foreground">Balance owed</p><p className="text-xl font-semibold tabular-nums">{formatBig(dealer.account.balanceMinor, c)}</p></div>
              <div><p className="text-sm text-muted-foreground">Credit limit</p><p className="text-xl font-semibold tabular-nums">{formatBig(dealer.account.creditLimitMinor, c)}</p></div>
            </Card>
          ) : null}
          <Card>
            <CardHeader><CardTitle>Routes</CardTitle></CardHeader>
            {dealer.routeDealers.length === 0 ? (
              <EmptyState title="Not on a route" description="Add the dealer to a route on the routes page." className="m-4" />
            ) : (
              <Table>
                <THead><tr><Th>Route</Th><Th>Days</Th><Th className="text-right">Stop</Th></tr></THead>
                <TBody>
                  {dealer.routeDealers.map((x) => (
                    <Tr key={x.route.id}>
                      <Td>{x.route.name} <span className="font-mono text-xs text-muted-foreground">{x.route.code}</span>{x.route.isActive ? null : <Badge className="ml-2">Inactive</Badge>}</Td>
                      <Td>{weekdayList(x.route.weekdays) || "—"}</Td>
                      <Td className="text-right tabular-nums">{x.sortOrder + 1}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
          {wholesale ? (
            <Card>
              <CardHeader><CardTitle>Recent quotes</CardTitle></CardHeader>
              {dealer.account.quotes.length === 0 ? (
                <EmptyState title="No quotes yet" className="m-4" />
              ) : (
                <Table>
                  <THead><tr><Th>Quote</Th><Th>Status</Th><Th className="text-right">Total</Th><Th>Created</Th></tr></THead>
                  <TBody>
                    {dealer.account.quotes.map((q) => (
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
          ) : null}
          {wholesale ? (
            <Card id="orders" className="scroll-mt-20">
              <CardHeader><CardTitle>Recent wholesale orders</CardTitle></CardHeader>
              {dealer.orders.length === 0 ? (
                <EmptyState title="No orders yet" description="Orders created from this dealer's quotes appear here." className="m-4" />
              ) : (
                <Table>
                  <THead><tr><Th>Order</Th><Th>Status</Th><Th>Payment</Th><Th className="text-right">Total</Th></tr></THead>
                  <TBody>
                    {dealer.orders.map((o) => (
                      <Tr key={o.id}>
                        <Td>{can(actor, "orders.view") ? <Link href={`/admin/orders/${o.id}`} className="font-mono hover:underline">{o.number}</Link> : <span className="font-mono">{o.number}</span>}<p className="text-xs text-muted-foreground">{formatDate(o.placedAt)}</p></Td>
                        <Td><Badge tone={ORDER_STATUS_TONE[o.status] ?? "neutral"}>{ORDER_STATUS_LABEL[o.status]}</Badge></Td>
                        <Td>{PAYMENT_STATUS_LABEL[o.paymentStatus]}</Td>
                        <Td className="text-right tabular-nums">{formatMoney(o.totalMinor, o.currency)}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              )}
            </Card>
          ) : null}
        </div>
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Sales rep</CardTitle></CardHeader>
            <CardContent>
              {manage && reps.length ? (
                <RecordForm
                  idPrefix="rep"
                  action={dealerRepAction}
                  submitLabel="Save rep"
                  fields={[
                    { kind: "hidden", name: "dealerId", value: id },
                    { kind: "select", name: "salesRepId", label: "Sales rep", defaultValue: current?.id ?? "", hint: "The rep sees this dealer, and new quotes credit the rep.", options: [{ value: "", label: "None" }, ...(current && !reps.some((x) => x.id === current.id) ? [{ value: current.id, label: `${current.user.name} (inactive)` }] : []), ...reps.map((x) => ({ value: x.id, label: x.label }))] },
                  ]}
                />
              ) : (
                <p className="text-sm">{current ? `${current.user.name} (${current.code})` : "None"}</p>
              )}
            </CardContent>
          </Card>
          {manage ? (
            <Card>
              <CardHeader><CardTitle>Status</CardTitle></CardHeader>
              <CardContent>
                {dealer.status === "ACTIVE" ? (
                  <RecordForm idPrefix="suspend" action={dealerStatusAction} collapsedLabel="Suspend dealer" variant="danger" submitLabel="Suspend dealer" confirm="The dealer is marked suspended. Their wholesale account keeps its own status." fields={[{ kind: "hidden", name: "dealerId", value: id }, { kind: "hidden", name: "to", value: "SUSPENDED" }, { kind: "text", name: "reason", label: "Reason", required: true, maxLength: 300 }]} />
                ) : (
                  <RecordForm idPrefix="activate" action={dealerStatusAction} submitLabel={dealer.status === "PENDING" ? "Activate dealer" : "Reactivate dealer"} fields={[{ kind: "hidden", name: "dealerId", value: id }, { kind: "hidden", name: "to", value: "ACTIVE" }]} />
                )}
              </CardContent>
            </Card>
          ) : null}
          <Link href="/admin/dealers" className="text-sm text-muted-foreground hover:underline">← All dealers</Link>
        </div>
      </div>
    </>
  );
}

export default function DealerPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <DealerDetail params={params} />
    </Suspense>
  );
}
