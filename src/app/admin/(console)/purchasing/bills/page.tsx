import { Download, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { KpiCard } from "@/components/admin/kpi-card";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { AGING_BUCKETS, AGING_LABEL, BILL_FILTERS, BILL_STATUS_LABEL, BILL_STATUS_TONE, parseBillFilter } from "@/modules/purchasing/bill-rules";
import { getPayablesAging, listBills, listBillSuppliers } from "@/modules/purchasing/bill.service";
import { Pager } from "../../pager";

export const metadata: Metadata = { title: "Supplier bills" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Bills({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("payables");
  if (!can(actor, "payables.view")) return <AccessDenied permission="payables.view" />;
  const sp = await searchParams;
  const filter = parseBillFilter(first(sp.filter));
  const supplier = first(sp.supplier);
  const q = first(sp.q);
  const [r, aging, suppliers] = await Promise.all([listBills(actor, { filter, supplierId: supplier, q, page: Number(first(sp.page) ?? 1) || 1 }), getPayablesAging(actor), listBillSuppliers(actor)]);
  const params = { filter: filter === "open" ? undefined : filter, supplier, q };
  const exportParams = new URLSearchParams(Object.entries({ filter, supplier, q }).filter((e): e is [string, string] => !!e[1]));
  return (
    <>
      <AdminPageHeader
        title="Supplier bills"
        description="Bills from suppliers, the payments made on them and what is still owed."
        actions={
          <>
            <a href={`/admin/purchasing/bills/export?${exportParams}`} className={buttonVariants({ variant: "outline" })}><Download /> Export CSV</a>
            {can(actor, "payables.manage") ? <Link href="/admin/purchasing/bills/new" className={buttonVariants()}><Plus /> New bill</Link> : null}
          </>
        }
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <KpiCard label="Owed to suppliers" value={formatMoney(aging.owedMinor)} definition="Balance of unpaid and partly paid bills." />
        <KpiCard label="Overdue" value={formatMoney(aging.overdueMinor)} definition="Part of that balance past its due date." />
        <KpiCard label="Open bills" value={String(aging.openBills)} definition="Unpaid and partly paid bills." />
      </div>
      <form className="mb-4 flex flex-wrap gap-2" role="search" aria-label="Filter bills">
        <Select name="filter" aria-label="Bills to show" defaultValue={filter} className="w-36">
          {Object.entries(BILL_FILTERS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </Select>
        <Select name="supplier" aria-label="Supplier" defaultValue={supplier ?? ""} className="w-48">
          <option value="">All suppliers</option>
          {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        <Input name="q" aria-label="Search bills" placeholder="Number or supplier" defaultValue={q ?? ""} className="w-48" />
        <Button type="submit" variant="outline">Filter</Button>
      </form>
      <Card className="mb-6">
        {r.rows.length === 0 ? (
          <EmptyState title="No bills found" className="border-0" description="Change the filter, or record a bill." />
        ) : (
          <Table>
            <THead><tr><Th>Number</Th><Th>Supplier</Th><Th>Bill date</Th><Th>Due</Th><Th>Status</Th><Th className="text-right">Amount</Th><Th className="text-right">Balance</Th></tr></THead>
            <TBody>
              {r.rows.map((b) => (
                <Tr key={b.id}>
                  <Td><Link href={`/admin/purchasing/bills/${b.id}`} className="font-mono font-medium hover:underline">{b.number}</Link><p className="text-xs text-muted-foreground">{b.supplierRef}</p></Td>
                  <Td>{b.supplierName}{b.purchaseOrderNumber ? <p className="font-mono text-xs text-muted-foreground">{b.purchaseOrderNumber}</p> : null}</Td>
                  <Td className="text-muted-foreground">{formatDate(b.billDate)}</Td>
                  <Td>{formatDate(b.dueDate ?? b.billDate)}{b.daysLate ? <p className="text-xs font-medium text-danger">{b.daysLate} day(s) late</p> : null}</Td>
                  <Td><Badge tone={BILL_STATUS_TONE[b.status]}>{BILL_STATUS_LABEL[b.status]}</Badge></Td>
                  <Td className="text-right tabular-nums">{formatMoney(b.amountMinor, b.currency)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(b.balanceMinor, b.currency)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={params} basePath="/admin/purchasing/bills" />
      </Card>
      <Card>
        <CardHeader><CardTitle>Balances by supplier</CardTitle><CardDescription>Open balance by days past the due date.</CardDescription></CardHeader>
        {aging.suppliers.length === 0 ? (
          <EmptyState title="Nothing owed" className="border-0" description="Open bills appear here." />
        ) : (
          <Table>
            <THead><tr><Th>Supplier</Th>{AGING_BUCKETS.map((b) => <Th key={b} className="text-right">{AGING_LABEL[b]}</Th>)}<Th className="text-right">Total</Th></tr></THead>
            <TBody>
              {aging.suppliers.map((s) => (
                <Tr key={s.supplierId}>
                  <Td><Link href={`/admin/purchasing/bills?supplier=${s.supplierId}`} className="font-medium hover:underline">{s.supplierName}</Link></Td>
                  {AGING_BUCKETS.map((b) => <Td key={b} className="text-right tabular-nums">{s.buckets[b] ? formatMoney(s.buckets[b]) : "—"}</Td>)}
                  <Td className="text-right font-medium tabular-nums">{formatMoney(s.totalMinor)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}

export default function BillsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Bills searchParams={searchParams} />
    </Suspense>
  );
}
