import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { listWarehouseBalances, listWarehouses } from "@/modules/inventory/warehouse.service";
import { Pager } from "../../../pager";
import { saveWarehouseAction } from "../actions";
import { WarehouseActiveForm } from "../transfer-forms";

export const metadata: Metadata = { title: "Warehouses" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Warehouses({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("transfers");
  if (!can(actor, "inventory.transfer")) return <AccessDenied permission="inventory.transfer" />;
  const sp = await searchParams;
  const warehouses = await listWarehouses(actor, { includeInactive: true });
  const selected = warehouses.find((w) => w.id === first(sp.edit) && w.allowed);
  const balances = selected ? await listWarehouseBalances(actor, selected.id, Number(first(sp.page) ?? 1)) : null;
  const creating = !selected && sp.new !== undefined;
  const fields = (w?: (typeof warehouses)[number]) => [
    { kind: "hidden" as const, name: "warehouseId", value: w?.id ?? "" },
    { kind: "text" as const, name: "code", label: "Code", defaultValue: w?.code ?? "", hint: "Letters, digits and hyphens, e.g. DHK-2.", required: true },
    { kind: "text" as const, name: "name", label: "Name", defaultValue: w?.name ?? "", required: true },
    { kind: "textarea" as const, name: "address", label: "Address", defaultValue: w?.address ?? "", rows: 2 },
  ];
  return (
    <>
      <AdminPageHeader
        title="Warehouses"
        description="The default warehouse serves the online store and cannot be deactivated."
        actions={
          <>
            <Link href="/admin/inventory/transfers" className={buttonVariants({ variant: "outline" })}>All transfers</Link>
            <Link href="?new" className={buttonVariants()}><Plus /> Add warehouse</Link>
          </>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[1.2fr_1fr]">
        <div className="space-y-6">
          <Card>
            <Table>
              <THead><tr><Th>Warehouse</Th><Th>Status</Th><Th className="text-right">On hand</Th><Th className="text-right">Reserved</Th></tr></THead>
              <TBody>
                {warehouses.map((w) => (
                  <Tr key={w.id}>
                    <Td>
                      {w.allowed ? <Link href={`?edit=${w.id}`} className="font-medium hover:underline">{w.name}</Link> : <span className="font-medium">{w.name}</span>}
                      <p className="font-mono text-xs text-muted-foreground">{w.code}</p>
                    </Td>
                    <Td className="space-x-1">{w.isDefault ? <Badge tone="primary">Default</Badge> : null}{w.isActive ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>}</Td>
                    <Td className="text-right tabular-nums">{w.onHand ?? "—"}</Td>
                    <Td className="text-right tabular-nums">{w.reserved ?? "—"}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </Card>
          {balances ? (
            <Card>
              <CardHeader><CardTitle>Stock in {balances.warehouse.name}</CardTitle></CardHeader>
              {balances.rows.length === 0 ? (
                <EmptyState title="No stock here" className="border-0" description="Transfer stock in to see it listed." />
              ) : (
                <Table>
                  <THead><tr><Th>Item</Th><Th className="text-right">On hand</Th><Th className="text-right">Reserved</Th><Th className="text-right">Available</Th></tr></THead>
                  <TBody>
                    {balances.rows.map((b) => (
                      <Tr key={b.variantId}>
                        <Td><p>{b.label}</p><p className="font-mono text-xs text-muted-foreground">{b.sku}</p></Td>
                        <Td className="text-right tabular-nums">{b.onHand}</Td>
                        <Td className="text-right tabular-nums">{b.reserved}</Td>
                        <Td className="text-right tabular-nums">{b.available}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              )}
              <Pager page={balances.page} pageCount={balances.pageCount} params={{ edit: balances.warehouse.id }} basePath="/admin/inventory/transfers/warehouses" />
            </Card>
          ) : null}
        </div>
        <div>
          {selected ? (
            <Card>
              <CardHeader><CardTitle>Edit {selected.name}</CardTitle></CardHeader>
              <div className="space-y-6 px-5 pb-5">
                <ActionForm key={selected.id} action={saveWarehouseAction} fields={fields(selected)} submitLabel="Save warehouse" />
                {selected.isDefault ? null : <WarehouseActiveForm key={`active-${selected.id}`} warehouseId={selected.id} name={selected.name} active={selected.isActive} />}
              </div>
            </Card>
          ) : creating ? (
            <Card>
              <CardHeader><CardTitle>New warehouse</CardTitle><CardDescription>Starts empty. Transfer stock in to use it.</CardDescription></CardHeader>
              <div className="px-5 pb-5"><ActionForm key="new" action={saveWarehouseAction} fields={fields()} submitLabel="Add warehouse" /></div>
            </Card>
          ) : (
            <EmptyState title="Select a warehouse" description="Choose a warehouse to edit it and see its stock, or add a new one." />
          )}
        </div>
      </div>
    </>
  );
}

export default function WarehousesPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Warehouses searchParams={searchParams} />
    </Suspense>
  );
}
