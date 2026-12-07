import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { ORDER_STATUS_LABEL, PAYMENT_STATUS_LABEL } from "@/modules/orders/labels";
import { listGatewayStates } from "@/modules/payments/gateway-admin.service";
import { listPayments } from "@/modules/payments/payment.service";
import { PROVIDER_STATUS_LABEL, PROVIDER_STATUS_TONE } from "@/modules/shipments/labels";
import { Pager } from "../pager";

export const metadata: Metadata = { title: "Payments" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

/** COD lifecycle labels for this ledger (distinguishes collected from remitted, unlike the customer label). */
const LEDGER_LABEL: Record<string, string> = { ...PAYMENT_STATUS_LABEL, COD_COLLECTED: "Collected · not yet remitted", REMITTED: "Remitted to us" };

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <Card className="p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums">{value}</p>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </Card>
  );
}

async function Payments({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "payments.view")) return <AccessDenied permission="payments.view" />;
  const filters = { status: first(sp.status), q: first(sp.q), page: Number(first(sp.page) ?? 1) || 1 };
  const [r, gateways] = await Promise.all([listPayments(actor, filters), listGatewayStates(actor)]);
  return (
    <>
      <AdminPageHeader title="Payments" description="Cash on Delivery from shipment to remittance. Record collection on each order's page." actions={<>{can(actor, "payments.reconcile") ? <Link href="/admin/payments/gateway" className={buttonVariants({ variant: "outline" })}>Online payments</Link> : null}<Link href="/admin/payments/refunds" className={buttonVariants({ variant: "outline" })}>Refunds</Link></>} />
      <Card className="mb-4 space-y-2 p-4 text-sm">
        <p className="font-medium">Online gateways</p>
        <ul className="space-y-1">
          {gateways.map((g) => (
            <li key={g.code} className="flex flex-wrap items-center gap-2">
              <span>{g.name}</span>
              <Badge tone={PROVIDER_STATUS_TONE[g.status]}>{PROVIDER_STATUS_LABEL[g.status]}</Badge>
              <span className="text-xs text-muted-foreground">
                {g.reason ? `${g.reason} ` : ""}
                {g.missingEnv.length ? <>Missing: <span className="font-mono break-all">{g.missingEnv.join(", ")}</span>. </> : null}
                {g.lastCheckAt ? `Last check ${formatDateTime(g.lastCheckAt)}.` : "Never checked."}
              </span>
            </li>
          ))}
        </ul>
      </Card>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="COD outstanding" value={formatMoney(r.summary.outstandingMinor)} hint={`in the field · ${formatMoney(r.summary.unpaidMinor)} on unshipped orders`} />
        <Stat label="With the courier" value={formatMoney(r.summary.withCourierMinor)} hint="shipped, cash not collected yet" />
        <Stat label="Collected, not remitted" value={formatMoney(r.summary.collectedNotRemittedMinor)} hint="reconcile against courier statements" />
        <Stat label="Remitted" value={formatMoney(r.summary.remittedMinor)} hint={`${formatMoney(r.summary.failedMinor)} failed collection`} />
      </div>
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter payments">
          <label htmlFor="pay-q" className="sr-only">Search</label>
          <Input id="pay-q" name="q" defaultValue={filters.q ?? ""} placeholder="Order number or customer" className="h-9 w-56" />
          <label htmlFor="pay-status" className="sr-only">Status</label>
          <Select id="pay-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-60">
            <option value="">All statuses</option>
            {Object.keys(LEDGER_LABEL).map((s) => <option key={s} value={s}>{LEDGER_LABEL[s]} ({r.summary.counts[s as keyof typeof r.summary.counts] ?? 0})</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title={filters.q || filters.status ? "No payments match" : "No payments yet"} description={filters.q || filters.status ? "Try different filters." : "Each order's payment appears here once the order is placed."} className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Order</Th><Th>Customer</Th><Th>Order status</Th><Th>Payment</Th><Th>Amount</Th><Th>Collected</Th><Th>Remitted</Th><Th>Reference</Th></tr></THead>
            <TBody>
              {r.rows.map((p) => (
                <Tr key={p.id}>
                  <Td><Link href={`/admin/orders/${p.order.id}`} className="font-medium hover:underline">{p.order.number}</Link></Td>
                  <Td><p>{p.order.contactName}</p><p className="text-xs text-muted-foreground tabular-nums">{p.phoneDisplay}</p></Td>
                  <Td>{ORDER_STATUS_LABEL[p.order.status]}</Td>
                  <Td>{LEDGER_LABEL[p.status]}</Td>
                  <Td className="tabular-nums">{formatMoney(p.amountMinor, p.order.currency)}</Td>
                  <Td className="text-muted-foreground">{p.collectedAt ? formatDateTime(p.collectedAt) : "—"}</Td>
                  <Td className="text-muted-foreground">{p.remittedAt ? formatDateTime(p.remittedAt) : "—"}</Td>
                  <Td className="text-muted-foreground">{p.reference ?? "—"}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ q: filters.q, status: filters.status }} basePath="/admin/payments" />
      </Card>
    </>
  );
}

export default function PaymentsPage({ searchParams }: PageProps<"/admin/payments">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Payments searchParams={searchParams} />
    </Suspense>
  );
}
