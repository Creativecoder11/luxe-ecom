import { Plus, ReceiptText, Users } from "lucide-react";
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
import { isModuleEnabled } from "@/modules/features/flags";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { requireNoLocationLimit } from "@/modules/features/guard";
import { listPurchaseOrders, listSuppliers } from "@/modules/purchasing/purchasing.service";
import { Pager } from "../pager";
import { PO_STATUS } from "./po-status";

export const metadata: Metadata = { title: "Purchasing" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Purchasing({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireStaff();
  await requireNoLocationLimit(actor);
  if (!can(actor, "purchasing.view")) return <AccessDenied permission="purchasing.view" />;
  const sp = await searchParams;
  const filters = { q: first(sp.q), status: first(sp.status), supplierId: first(sp.supplier) };
  const [result, suppliers, billsOn] = await Promise.all([
    listPurchaseOrders(actor, { ...filters, page: Number(first(sp.page) ?? 1) || 1 }),
    listSuppliers(actor, { includeInactive: true }),
    can(actor, "payables.view") ? isModuleEnabled(actor.businessId, "payables") : false,
  ]);
  const orders = result.rows;
  const filtered = Boolean(filters.q || filters.status || filters.supplierId);
  return (
    <>
      <AdminPageHeader
        title="Purchasing"
        description="Purchase orders to suppliers. Receiving goods adds stock and updates average cost."
        actions={
          <>
            {billsOn ? <Link href="/admin/purchasing/bills" className={buttonVariants({ variant: "outline" })}><ReceiptText /> Supplier bills</Link> : null}
            <Link href="/admin/purchasing/suppliers" className={buttonVariants({ variant: "outline" })}><Users /> Suppliers</Link>
            {can(actor, "purchasing.manage") ? <Link href="/admin/purchasing/new" className={buttonVariants()}><Plus /> New purchase order</Link> : null}
          </>
        }
      />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter purchase orders">
          <label htmlFor="po-q" className="sr-only">Search purchase orders</label>
          <Input id="po-q" name="q" defaultValue={filters.q ?? ""} placeholder="Number, supplier or SKU" className="h-9 w-56" />
          <label htmlFor="po-status" className="sr-only">Status</label>
          <Select id="po-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-44">
            <option value="">All statuses</option>
            {Object.entries(PO_STATUS).map(([key, s]) => <option key={key} value={key}>{s.label}</option>)}
          </Select>
          <label htmlFor="po-supplier" className="sr-only">Supplier</label>
          <Select id="po-supplier" name="supplier" defaultValue={filters.supplierId ?? ""} className="h-9 w-48">
            <option value="">All suppliers</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
          {filtered ? <Link href="/admin/purchasing" className={buttonVariants({ variant: "ghost", size: "sm" })}>Clear</Link> : null}
        </form>
      </Card>
      <Card>
        {orders.length === 0 ? (
          filtered ? (
            <EmptyState title="No purchase orders match" className="border-0" description="Try different filters." />
          ) : (
            <EmptyState title="No purchase orders yet" className="border-0" description="Add a supplier, then create a purchase order." />
          )
        ) : (
          <Table>
            <THead>
              <tr>
                <Th>Number</Th>
                <Th>Supplier</Th>
                <Th>Status</Th>
                <Th className="text-right">Received</Th>
                <Th className="text-right">Value</Th>
                <Th>Created</Th>
              </tr>
            </THead>
            <TBody>
              {orders.map((po) => {
                const ordered = po.items.reduce((n, i) => n + i.quantityOrdered, 0);
                const received = po.items.reduce((n, i) => n + i.quantityReceived, 0);
                const value = po.items.reduce((n, i) => n + i.quantityOrdered * i.unitCostMinor, 0);
                const status = PO_STATUS[po.status]!;
                return (
                  <Tr key={po.id}>
                    <Td><Link href={`/admin/purchasing/${po.id}`} className="font-mono font-medium hover:underline">{po.number}</Link></Td>
                    <Td><Link href={`/admin/purchasing/suppliers/${po.supplier.id}`} className="hover:underline">{po.supplier.name}</Link></Td>
                    <Td><Badge tone={status.tone}>{status.label}</Badge></Td>
                    <Td className="text-right tabular-nums">{received} / {ordered}</Td>
                    <Td className="text-right tabular-nums">{formatMoney(value)}</Td>
                    <Td className="text-muted-foreground">{formatDate(po.createdAt)}</Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        )}
        <Pager page={result.page} pageCount={result.pageCount} params={{ q: filters.q, status: filters.status, supplier: filters.supplierId }} basePath="/admin/purchasing" />
      </Card>
    </>
  );
}

export default function PurchasingPage({ searchParams }: PageProps<"/admin/purchasing">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Purchasing searchParams={searchParams} />
    </Suspense>
  );
}
