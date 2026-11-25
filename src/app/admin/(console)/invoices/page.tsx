import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Card, EmptyState } from "@/components/ui/display";
import { Input } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { listInvoices } from "@/modules/invoices/invoice.service";
import { Pager } from "../pager";

export const metadata: Metadata = { title: "Invoices" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Invoices({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "invoices.view")) return <AccessDenied permission="invoices.view" />;
  const filters = { q: first(sp.q), page: Number(first(sp.page) ?? 1) || 1 };
  const r = await listInvoices(actor, filters);
  return (
    <>
      <AdminPageHeader title="Invoices" description="Sequential and immutable. Issue an invoice from an order's page; refunds on returns add credit notes." />
      <Card className="mb-4 p-3">
        <form className="flex items-center gap-2 text-sm" role="search" aria-label="Search invoices">
          <label htmlFor="inv-q" className="sr-only">Search</label>
          <Input id="inv-q" name="q" defaultValue={filters.q ?? ""} placeholder="Invoice or order number" className="h-9 w-56" />
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Search</button>
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title={filters.q ? "No invoices match" : "No invoices yet"} description={filters.q ? undefined : "Open an order and choose Issue invoice."} className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Invoice</Th><Th>Order</Th><Th>Customer</Th><Th>Total</Th><Th>Credited</Th><Th>Issued</Th></tr></THead>
            <TBody>
              {r.rows.map((i) => {
                const credited = i.creditNotes.reduce((n, c) => n + c.amountMinor, 0);
                return (
                  <Tr key={i.id}>
                    <Td><Link href={`/admin/invoices/${i.id}`} className="font-medium hover:underline">{i.number}</Link></Td>
                    <Td><Link href={`/admin/orders/${i.order.id}`} className="hover:underline">{i.order.number}</Link></Td>
                    <Td>{i.order.contactName}</Td>
                    <Td className="tabular-nums">{formatMoney(i.totalMinor, i.order.currency)}</Td>
                    <Td className="tabular-nums">{credited ? formatMoney(credited, i.order.currency) : "—"}</Td>
                    <Td className="text-muted-foreground">{formatDateTime(i.issuedAt)}</Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ q: filters.q }} basePath="/admin/invoices" />
      </Card>
    </>
  );
}

export default function InvoicesPage({ searchParams }: PageProps<"/admin/invoices">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Invoices searchParams={searchParams} />
    </Suspense>
  );
}
