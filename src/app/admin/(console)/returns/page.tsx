import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { listReturns, RETURN_STATUS_LABEL, RETURN_STATUS_TONE } from "@/modules/returns/return.service";
import { Pager } from "../pager";

export const metadata: Metadata = { title: "Returns" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Returns({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "returns.manage")) return <AccessDenied permission="returns.manage" />;
  const filters = { status: first(sp.status), q: first(sp.q), page: Number(first(sp.page) ?? 1) || 1 };
  const result = await listReturns(actor, filters);
  const open = (result.counts.REQUESTED ?? 0) + (result.counts.APPROVED ?? 0) + (result.counts.RECEIVED ?? 0);
  return (
    <>
      <AdminPageHeader title="Returns" description={`${open} open · start a return from a delivered order's page.`} />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter returns">
          <label htmlFor="ret-q" className="sr-only">Search returns</label>
          <Input id="ret-q" name="q" defaultValue={filters.q ?? ""} placeholder="Return, order or customer" className="h-9 w-56" />
          <label htmlFor="ret-status" className="sr-only">Status</label>
          <Select id="ret-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-52">
            <option value="">All statuses</option>
            {Object.entries(RETURN_STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v} ({result.counts[k as keyof typeof result.counts] ?? 0})</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>
      <Card>
        {result.rows.length === 0 ? (
          <EmptyState title={filters.q || filters.status ? "No returns match" : "No returns yet"} description="Returns appear here when a customer asks for one or staff start one from an order." className="m-4" />
        ) : (
          <Table>
            <THead>
              <tr><Th>Return</Th><Th>Order</Th><Th>Customer</Th><Th>Units</Th><Th>Status</Th><Th>Refund / credit</Th><Th>Requested</Th></tr>
            </THead>
            <TBody>
              {result.rows.map((r) => (
                <Tr key={r.id}>
                  <Td><Link href={`/admin/returns/${r.id}`} className="font-medium hover:underline">{r.number}</Link></Td>
                  <Td><Link href={`/admin/orders/${r.order.id}`} className="hover:underline">{r.order.number}</Link></Td>
                  <Td>{r.order.contactName}</Td>
                  <Td className="tabular-nums">{r.items.reduce((n, i) => n + i.quantity, 0)}</Td>
                  <Td><Badge tone={RETURN_STATUS_TONE[r.status]}>{RETURN_STATUS_LABEL[r.status]}</Badge></Td>
                  <Td className="tabular-nums">{r.refundMinor ? formatMoney(r.refundMinor, r.order.currency) : "—"}</Td>
                  <Td className="text-muted-foreground">{formatDateTime(r.createdAt)} · {r.requestedBy === "CUSTOMER" ? "customer" : "staff"}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={result.page} pageCount={result.pageCount} params={{ q: filters.q, status: filters.status }} basePath="/admin/returns" />
      </Card>
    </>
  );
}

export default function ReturnsPage({ searchParams }: PageProps<"/admin/returns">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Returns searchParams={searchParams} />
    </Suspense>
  );
}
