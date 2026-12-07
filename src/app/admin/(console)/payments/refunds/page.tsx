import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { MigrationPending } from "@/components/admin/migration-pending";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { PAYMENT_METHOD_LABEL } from "@/modules/orders/labels";
import { REFUND_STATUS_LABEL, REFUND_STATUS_TONE } from "@/modules/payments/refund.rules";
import { listRefunds } from "@/modules/payments/refund.service";
import { Pager } from "../../pager";
import { RefundActions } from "./refund-forms";

export const metadata: Metadata = { title: "Refunds" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Refunds({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "payments.view")) return <AccessDenied permission="payments.view" />;
  if (!(await gate7TablesReady())) return <MigrationPending title="Refunds" />;
  const filters = { status: first(sp.status), q: first(sp.q), page: Number(first(sp.page) ?? 1) || 1 };
  const r = await listRefunds(actor, filters);
  const manage = can(actor, "payments.refund");
  return (
    <>
      <AdminPageHeader
        title="Refunds"
        description={`${formatMoney(r.pendingMinor)} waiting to be paid out. Request a refund on the order's page.`}
        actions={<Link href="/admin/payments" className={buttonVariants({ variant: "outline" })}>Payments</Link>}
      />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter refunds">
          <label htmlFor="rf-q" className="sr-only">Search</label>
          <Input id="rf-q" name="q" defaultValue={filters.q ?? ""} placeholder="Refund or order number" className="h-9 w-56" />
          <label htmlFor="rf-status" className="sr-only">Status</label>
          <Select id="rf-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-48">
            <option value="">All statuses</option>
            {(Object.keys(REFUND_STATUS_LABEL) as (keyof typeof REFUND_STATUS_LABEL)[]).map((s) => <option key={s} value={s}>{REFUND_STATUS_LABEL[s]} ({r.counts[s] ?? 0})</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title={filters.q || filters.status ? "No refunds match" : "No refunds yet"} description={filters.q || filters.status ? "Try different filters." : "Refunds requested on an order appear here."} className="m-4" />
        ) : (
          <Table>
            <THead>
              <tr>
                <Th>Refund</Th><Th>Order</Th><Th>Status</Th><Th className="text-right">Amount</Th><Th>Method</Th><Th>Reason</Th><Th>Requested</Th><Th>Paid out</Th>
                {manage ? <Th>Actions</Th> : null}
              </tr>
            </THead>
            <TBody>
              {r.rows.map((f) => (
                <Tr key={f.id}>
                  <Td className="font-medium whitespace-nowrap">{f.number}</Td>
                  <Td>
                    <Link href={`/admin/orders/${f.order.id}`} className="font-medium whitespace-nowrap hover:underline">{f.order.number}</Link>
                    <p className="text-xs text-muted-foreground">{f.order.contactName}{f.return ? <> · {can(actor, "returns.manage") ? <Link href={`/admin/returns/${f.return.id}`} className="underline">{f.return.number}</Link> : f.return.number}</> : null}</p>
                  </Td>
                  <Td><Badge tone={REFUND_STATUS_TONE[f.status]}>{REFUND_STATUS_LABEL[f.status]}</Badge></Td>
                  <Td className="text-right tabular-nums">{formatMoney(f.amountMinor, f.currency)}</Td>
                  <Td>{PAYMENT_METHOD_LABEL[f.method]}{f.providerRef ? <p className="font-mono text-xs text-muted-foreground">{f.providerRef}</p> : null}</Td>
                  <Td className="max-w-64">{f.reason}{f.failure ? <p className="text-xs text-danger">{f.failure}</p> : null}</Td>
                  <Td className="text-xs whitespace-nowrap text-muted-foreground">{formatDateTime(f.createdAt)}{f.requestedBy ? <p>{f.requestedBy}</p> : null}</Td>
                  <Td className="text-xs whitespace-nowrap text-muted-foreground">{f.completedAt ? formatDateTime(f.completedAt) : "—"}{f.completedBy ? <p>{f.completedBy}</p> : null}</Td>
                  {manage ? <Td>{f.status === "PENDING" ? <RefundActions refundId={f.id} number={f.number} amount={formatMoney(f.amountMinor, f.currency)} method={f.method} /> : null}</Td> : null}
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ q: filters.q, status: filters.status }} basePath="/admin/payments/refunds" />
      </Card>
    </>
  );
}

export default function RefundsPage({ searchParams }: PageProps<"/admin/payments/refunds">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Refunds searchParams={searchParams} />
    </Suspense>
  );
}
