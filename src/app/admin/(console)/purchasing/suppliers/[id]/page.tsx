import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { KpiCard } from "@/components/admin/kpi-card";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { requireNoLocationLimit } from "@/modules/features/guard";
import { getSupplierPerformance } from "@/modules/purchasing/purchasing.service";
import { PO_STATUS } from "../../po-status";

export const metadata: Metadata = { title: "Supplier" };

async function SupplierDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireStaff();
  await requireNoLocationLimit(actor);
  if (!can(actor, "purchasing.view")) return <AccessDenied permission="purchasing.view" />;
  const { supplier, performance: p, recent, truncated } = await getSupplierPerformance(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "—");
  return (
    <>
      <AdminPageHeader
        title={supplier.name}
        description={[supplier.contactName, supplier.phone, supplier.email].filter(Boolean).join(" · ") || "Supplier"}
        actions={
          <>
            {supplier.isActive ? null : <Badge>Inactive</Badge>}
            <Link href={`/admin/purchasing?supplier=${supplier.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>Purchase orders</Link>
            {can(actor, "purchasing.manage") ? <Link href={`/admin/purchasing/suppliers?edit=${supplier.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>Edit supplier</Link> : null}
          </>
        }
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Goods received" value={formatMoney(p.receivedValueMinor)} definition="Quantity received × purchase unit cost, over the orders counted here." />
        <KpiCard label="Received of ordered" value={percent(p.unitsReceived, p.unitsOrdered)} definition={`${p.unitsReceived} of ${p.unitsOrdered} units on ${p.orders} placed orders. Drafts and cancelled orders are left out.`} />
        <KpiCard label="Complete on time" value={percent(p.onTime, p.dated)} definition={`${p.onTime} of ${p.dated} fully received orders with an expected date were complete by that day.`} />
        <KpiCard label="Average days to deliver" value={p.averageDays === null ? "—" : String(p.averageDays)} definition="From placing the order to its last receipt, for fully received orders." />
      </div>
      {p.open ? <p className="mb-4 text-sm">{p.open} open {p.open === 1 ? "order" : "orders"}{p.late ? <>, <span className="text-danger">{p.late} past the expected date</span></> : null}.</p> : null}
      <Card>
        <CardHeader><CardTitle>Latest purchase orders</CardTitle></CardHeader>
        {recent.length === 0 ? (
          <EmptyState title="No purchase orders" className="border-0" description="Orders to this supplier appear here." />
        ) : (
          <Table>
            <THead><tr><Th>Number</Th><Th>Status</Th><Th>Created</Th><Th>Expected</Th><Th className="text-right">Value</Th></tr></THead>
            <TBody>
              {recent.map((o) => (
                <Tr key={o.id}>
                  <Td><Link href={`/admin/purchasing/${o.id}`} className="font-mono font-medium hover:underline">{o.number}</Link></Td>
                  <Td><Badge tone={PO_STATUS[o.status]!.tone}>{PO_STATUS[o.status]!.label}</Badge></Td>
                  <Td className="whitespace-nowrap">{formatDate(o.createdAt)}</Td>
                  <Td className="whitespace-nowrap">{o.expectedAt ? formatDate(o.expectedAt) : "—"}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(o.totalMinor)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {truncated ? <p className="mt-2 text-xs text-muted-foreground">Figures cover the latest 500 orders.</p> : null}
      <p className="mt-4"><Link href="/admin/purchasing/suppliers" className="text-sm text-muted-foreground hover:underline">← All suppliers</Link></p>
    </>
  );
}

export default function SupplierPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <SupplierDetail params={params} />
    </Suspense>
  );
}
