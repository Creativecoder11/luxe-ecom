import { ClipboardList, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { listWorkOrders, variantLabel } from "@/modules/production/production.service";
import { QUALITY_STATUS, WORK_ORDER_STATUS } from "@/modules/production/rules";
import { Pager } from "../pager";

export const metadata: Metadata = { title: "Production" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Production({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("production");
  const sp = await searchParams;
  if (!can(actor, "production.view")) return <AccessDenied permission="production.view" />;
  const status = first(sp.status);
  const result = await listWorkOrders(actor, { status, page: Number(first(sp.page) ?? 1) || 1 });
  return (
    <>
      <AdminPageHeader
        title="Production"
        description="Work orders turn materials into finished stock. Completing one updates the product's average cost."
        actions={
          <>
            <Link href="/admin/production/boms" className={buttonVariants({ variant: "outline" })}><ClipboardList /> Bills of materials</Link>
            {can(actor, "production.manage") ? <Link href="/admin/production/new" className={buttonVariants()}><Plus /> New work order</Link> : null}
          </>
        }
      />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" aria-label="Filter work orders">
          <label htmlFor="wo-status" className="sr-only">Status</label>
          <Select id="wo-status" name="status" defaultValue={status ?? ""} className="h-9 w-48">
            <option value="">All statuses</option>
            {Object.entries(WORK_ORDER_STATUS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>
      <Card>
        {result.rows.length === 0 ? (
          <EmptyState title="No work orders" description={status ? "Choose another status." : "Create and activate a bill of materials, then a work order."} className="border-0" />
        ) : (
          <Table>
            <THead><tr><Th>Number</Th><Th>Product</Th><Th>Warehouse</Th><Th className="text-right">Planned</Th><Th className="text-right">Good</Th><Th className="text-right">Rejected</Th><Th>Status</Th><Th>Quality</Th><Th>Created</Th></tr></THead>
            <TBody>
              {result.rows.map((w) => (
                <Tr key={w.id}>
                  <Td><Link href={`/admin/production/${w.id}`} className="font-medium hover:underline">{w.number}</Link></Td>
                  <Td>{variantLabel(w.bom.variant)}<p className="text-xs text-muted-foreground"><span className="font-mono">{w.bom.variant.sku}</span> · BOM v{w.bom.version}</p></Td>
                  <Td>{w.warehouse.name}</Td>
                  <Td className="text-right tabular-nums">{w.plannedQty}</Td>
                  <Td className="text-right tabular-nums">{w.producedQty}</Td>
                  <Td className="text-right tabular-nums">{w.rejectedQty}</Td>
                  <Td><Badge tone={WORK_ORDER_STATUS[w.status].tone}>{WORK_ORDER_STATUS[w.status].label}</Badge></Td>
                  <Td><Badge tone={QUALITY_STATUS[w.qualityStatus].tone}>{QUALITY_STATUS[w.qualityStatus].label}</Badge></Td>
                  <Td className="whitespace-nowrap">{formatDate(w.createdAt)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={result.page} pageCount={result.pageCount} params={{ status }} basePath="/admin/production" />
      </Card>
    </>
  );
}

export default function ProductionPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Production searchParams={searchParams} />
    </Suspense>
  );
}
