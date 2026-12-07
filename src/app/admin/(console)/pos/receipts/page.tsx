import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/display";
import { Input } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { listReceipts } from "@/modules/pos/sale.service";
import { Pager } from "../../pager";

export const metadata: Metadata = { title: "POS receipts" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Receipts({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("pos");
  if (!can(actor, "pos.sell")) return <AccessDenied permission="pos.sell" />;
  const sp = await searchParams;
  const filters = { q: first(sp.q), day: first(sp.day) };
  const r = await listReceipts(actor, { ...filters, page: Number(first(sp.page) ?? 1) || 1 });
  const filtered = Boolean(filters.q || filters.day);
  return (
    <>
      <AdminPageHeader
        title="POS receipts"
        description={can(actor, "pos.manage") ? "Every sale of your locations. Open one to print it again or to take goods back." : "Your sales. Open one to print it again."}
        actions={<><Link href="/admin/pos/shifts" className={buttonVariants({ variant: "outline" })}>Shifts</Link><Link href="/admin/pos" className={buttonVariants({ variant: "outline" })}>Open POS</Link></>}
      />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Find a receipt">
          <label htmlFor="rcp-q" className="sr-only">Search</label>
          <Input id="rcp-q" name="q" defaultValue={filters.q ?? ""} placeholder="Receipt number, name or full mobile number" className="h-9 w-full sm:w-80" />
          <label htmlFor="rcp-day" className="sr-only">Day</label>
          <Input id="rcp-day" name="day" type="date" defaultValue={filters.day ?? ""} className="h-9 w-44" />
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Find</button>
          {filtered ? <Link href="/admin/pos/receipts" className="px-2 text-muted-foreground hover:underline">Clear filters</Link> : null}
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title={filtered ? "No receipts match" : "No sales yet"} description={filtered ? "Change or clear the filters." : "Completed sales appear here."} className="border-0" />
        ) : (
          <Table>
            <THead><tr><Th>Receipt</Th><Th>Time</Th><Th>Customer</Th><Th>Register</Th><Th>Status</Th><Th className="text-right">Total</Th></tr></THead>
            <TBody>
              {r.rows.map((o) => (
                <Tr key={o.id}>
                  <Td><Link href={`/admin/pos/receipt/${o.id}`} className="font-mono font-medium hover:underline">{o.number}</Link></Td>
                  <Td className="whitespace-nowrap text-muted-foreground">{formatDateTime(o.placedAt)}</Td>
                  <Td>{o.contactName}</Td>
                  <Td>
                    {o.posSale ? (
                      <>
                        {o.posSale.shift.register.location.name}
                        <p className="text-xs text-muted-foreground">{o.posSale.shift.register.name} · <Link href={`/admin/pos/shifts/${o.posSale.shift.id}`} className="font-mono underline">{o.posSale.shift.number}</Link></p>
                      </>
                    ) : "—"}
                  </Td>
                  <Td>{o.status === "DELIVERED" ? "Sold" : ORDER_STATUS_LABEL[o.status]}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(o.totalMinor, o.currency)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={filters} basePath="/admin/pos/receipts" />
      </Card>
    </>
  );
}

export default function ReceiptsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Receipts searchParams={searchParams} />
    </Suspense>
  );
}
