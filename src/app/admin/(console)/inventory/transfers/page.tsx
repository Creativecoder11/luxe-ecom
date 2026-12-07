import { Plus, Warehouse } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { TRANSFER_STATUS_LABEL, TRANSFER_STATUS_TONE, TRANSFER_STATUSES } from "@/modules/inventory/transfer-rules";
import { listTransfers } from "@/modules/inventory/transfer.service";
import { Pager } from "../../pager";

export const metadata: Metadata = { title: "Transfers" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Transfers({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("transfers");
  if (!can(actor, "inventory.transfer")) return <AccessDenied permission="inventory.transfer" />;
  const sp = await searchParams;
  const status = first(sp.status);
  const r = await listTransfers(actor, { status, page: Number(first(sp.page) ?? 1) || 1 });
  return (
    <>
      <AdminPageHeader
        title="Transfers"
        description="Stock moved between warehouses. The online store always sells from the default warehouse."
        actions={
          <>
            <Link href="/admin/inventory/transfers/warehouses" className={buttonVariants({ variant: "outline" })}><Warehouse /> Warehouses</Link>
            <Link href="/admin/inventory/transfers/new" className={buttonVariants()}><Plus /> New transfer</Link>
          </>
        }
      />
      <form className="mb-4 flex gap-2" aria-label="Filter transfers">
        <Select name="status" aria-label="Status" defaultValue={status ?? ""} className="w-44">
          <option value="">All statuses</option>
          {TRANSFER_STATUSES.map((s) => <option key={s} value={s}>{TRANSFER_STATUS_LABEL[s]}</option>)}
        </Select>
        <Button type="submit" variant="outline">Filter</Button>
      </form>
      <Card>
        {r.rows.length === 0 ? (
          <EmptyState title={status ? "No transfers with this status" : "No transfers yet"} className="border-0" description={status ? "Choose another status." : "Add a second warehouse, then create a transfer."} />
        ) : (
          <Table>
            <THead><tr><Th>Number</Th><Th>From</Th><Th>To</Th><Th>Status</Th><Th className="text-right">Units</Th><Th className="text-right">Received</Th><Th>Created</Th></tr></THead>
            <TBody>
              {r.rows.map((t) => (
                <Tr key={t.id}>
                  <Td><Link href={`/admin/inventory/transfers/${t.id}`} className="font-mono font-medium hover:underline">{t.number}</Link></Td>
                  <Td>{t.fromWarehouse.name}</Td>
                  <Td>{t.toWarehouse.name}</Td>
                  <Td><Badge tone={TRANSFER_STATUS_TONE[t.status]}>{TRANSFER_STATUS_LABEL[t.status]}</Badge></Td>
                  <Td className="text-right tabular-nums">{t.units}</Td>
                  <Td className="text-right tabular-nums">{t.status === "RECEIVED" ? t.received : "—"}</Td>
                  <Td className="text-muted-foreground">{formatDate(t.createdAt)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={r.page} pageCount={r.pageCount} params={{ status }} basePath="/admin/inventory/transfers" />
      </Card>
    </>
  );
}

export default function TransfersPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Transfers searchParams={searchParams} />
    </Suspense>
  );
}
