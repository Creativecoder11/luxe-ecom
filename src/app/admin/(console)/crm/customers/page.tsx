import { Download } from "lucide-react";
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
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { listCustomers } from "@/modules/crm/customer-360";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { Pager } from "../../pager";

export const metadata: Metadata = { title: "Customers" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
type Tone = "neutral" | "info" | "success" | "warning" | "danger";

async function Customers({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "customers.view")) return <AccessDenied permission="customers.view" />;
  const filters = { q: first(sp.q), tag: first(sp.tag), page: Number(first(sp.page) ?? 1) || 1 };
  const r = await listCustomers(actor, filters);
  const exportHref = `/admin/crm/customers/export?${new URLSearchParams({ q: filters.q ?? "", tag: filters.tag ?? "" })}`;
  return (
    <>
      <AdminPageHeader
        title="Customers"
        description={`${r.total} customer${r.total === 1 ? "" : "s"}. One record per mobile number: website, Facebook and phone orders all land on the same customer.`}
        actions={can(actor, "customers.export") ? <a href={exportHref} className={buttonVariants({ variant: "outline" })}><Download aria-hidden="true" /> Export CSV</a> : undefined}
      />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Search customers">
          <label htmlFor="cu-q" className="sr-only">Search</label>
          <Input id="cu-q" name="q" defaultValue={filters.q ?? ""} placeholder={can(actor, "customers.pii") ? "Name, phone, email or Facebook" : "Name or full mobile number"} className="h-9 w-64" />
          <label htmlFor="cu-tag" className="sr-only">Tag</label>
          <Select id="cu-tag" name="tag" defaultValue={filters.tag ?? ""} className="h-9 w-44">
            <option value="">All tags</option>
            {r.tags.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Search</button>
          {!can(actor, "customers.pii") ? <span className="text-xs text-muted-foreground">Contact details are masked for your role.</span> : null}
        </form>
      </Card>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title={filters.q || filters.tag ? "No customers match" : "No customers yet"} description="Customers are created by orders, won leads and staff-entered orders." className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Customer</Th><Th>Mobile</Th><Th>Tags</Th><Th>Orders</Th><Th>Spent</Th><Th>Last order</Th><Th>Tickets</Th></tr></THead>
            <TBody>
              {r.rows.map((c) => (
                <Tr key={c.id}>
                  <Td>
                    <Link href={`/admin/crm/customers/${c.id}`} className="font-medium hover:underline">{c.name}</Link>
                    <p className="text-xs text-muted-foreground">{c.type === "WHOLESALE" ? "Wholesale" : "Retail"}{c.userId ? " · has account" : ""}</p>
                  </Td>
                  <Td className="font-mono text-xs">{c.phoneDisplay}</Td>
                  <Td><span className="flex flex-wrap gap-1">{c.tags.map((t) => <Badge key={t.tagId} tone={t.tag.tone as Tone}>{t.tag.name}</Badge>)}</span></Td>
                  <Td className="tabular-nums">{c._count.orders}</Td>
                  <Td className="tabular-nums">{formatMoney(c.spentMinor)}</Td>
                  <Td className="text-muted-foreground">{c.orders[0] ? formatDate(c.orders[0].placedAt) : "—"}</Td>
                  <Td className="tabular-nums">{c._count.tickets || "—"}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ q: filters.q, tag: filters.tag }} basePath="/admin/crm/customers" />
      </Card>
    </>
  );
}

export default function CustomersPage({ searchParams }: PageProps<"/admin/crm/customers">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Customers searchParams={searchParams} />
    </Suspense>
  );
}
