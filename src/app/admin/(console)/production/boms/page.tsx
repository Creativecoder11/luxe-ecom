import { Plus } from "lucide-react";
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
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { listBoms, variantLabel } from "@/modules/production/production.service";
import { BOM_STATUS } from "@/modules/production/rules";

export const metadata: Metadata = { title: "Bills of materials" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function Boms({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("production");
  const sp = await searchParams;
  if (!can(actor, "production.view")) return <AccessDenied permission="production.view" />;
  const status = typeof sp.status === "string" && sp.status ? sp.status : undefined;
  const boms = await listBoms(actor, { status });
  return (
    <>
      <AdminPageHeader
        title="Bills of materials"
        description="Each product has one active version. Active versions cannot be edited: create a new version instead."
        actions={can(actor, "production.manage") ? <Link href="/admin/production/boms/new" className={buttonVariants()}><Plus /> New bill of materials</Link> : null}
      />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" aria-label="Filter bills of materials">
          <label htmlFor="bom-status" className="sr-only">Status</label>
          <Select id="bom-status" name="status" defaultValue={status ?? ""} className="h-9 w-48">
            <option value="">All statuses</option>
            {Object.entries(BOM_STATUS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>
      <Card>
        {boms.length === 0 ? (
          <EmptyState title="No bills of materials" description={status ? "Choose another status." : "List the materials a product is made from."} className="border-0" />
        ) : (
          <Table>
            <THead><tr><Th>Name</Th><Th>Product</Th><Th className="text-right">Version</Th><Th className="text-right">Units per batch</Th><Th className="text-right">Materials</Th><Th className="text-right">Work orders</Th><Th>Status</Th></tr></THead>
            <TBody>
              {boms.map((b) => (
                <Tr key={b.id}>
                  <Td><Link href={`/admin/production/boms/${b.id}`} className="font-medium hover:underline">{b.name}</Link></Td>
                  <Td>{variantLabel(b.variant)}<p className="font-mono text-xs text-muted-foreground">{b.variant.sku}</p></Td>
                  <Td className="text-right tabular-nums">{b.version}</Td>
                  <Td className="text-right tabular-nums">{b.outputQty}</Td>
                  <Td className="text-right tabular-nums">{b._count.bomItems}</Td>
                  <Td className="text-right tabular-nums">{b._count.workOrders}</Td>
                  <Td><Badge tone={BOM_STATUS[b.status].tone}>{BOM_STATUS[b.status].label}</Badge></Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      <Link href="/admin/production" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Work orders</Link>
    </>
  );
}

export default function BomsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Boms searchParams={searchParams} />
    </Suspense>
  );
}
