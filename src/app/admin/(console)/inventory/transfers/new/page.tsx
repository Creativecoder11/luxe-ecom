import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Button } from "@/components/ui/button";
import { Alert, Card, EmptyState } from "@/components/ui/display";
import { Field, Select } from "@/components/ui/form-controls";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { listTransferableStock } from "@/modules/inventory/transfer.service";
import { listWarehouses } from "@/modules/inventory/warehouse.service";
import { NewTransferForm } from "../transfer-forms";

export const metadata: Metadata = { title: "New transfer" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function NewTransfer({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("transfers");
  if (!can(actor, "inventory.transfer")) return <AccessDenied permission="inventory.transfer" />;
  const sp = await searchParams;
  const warehouses = await listWarehouses(actor);
  const sources = warehouses.filter((w) => w.allowed);
  const source = typeof sp.from === "string" ? sources.find((w) => w.id === sp.from) : undefined;
  const stock = source ? await listTransferableStock(actor, source.id) : null;
  return (
    <>
      <AdminPageHeader title="New transfer" description="Saved as a draft. Stock moves when the transfer is dispatched." />
      {warehouses.length < 2 ? (
        <Alert tone="warning">Add a second warehouse first. <Link href="/admin/inventory/transfers/warehouses?new" className="underline">Add warehouse</Link></Alert>
      ) : (
        <div className="space-y-6">
          <Card className="p-5">
            <form className="flex flex-wrap items-end gap-3">
              <Field id="trf-from" label="Source warehouse" className="min-w-56 flex-1">
                {(aria) => (
                  <Select {...aria} name="from" defaultValue={source?.id ?? ""}>
                    <option value="">Choose a warehouse</option>
                    {sources.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                  </Select>
                )}
              </Field>
              <Button type="submit" variant="outline">{source ? "Change source" : "Show stock"}</Button>
            </form>
          </Card>
          {source && stock ? (
            stock.items.length === 0 ? (
              <EmptyState title="No stock to transfer" description={`${source.name} has no unreserved stock.`} />
            ) : (
              <NewTransferForm key={source.id} from={{ id: source.id, name: source.name }} destinations={warehouses.filter((w) => w.id !== source.id).map((w) => ({ id: w.id, name: w.name }))} stock={stock.items} />
            )
          ) : null}
        </div>
      )}
    </>
  );
}

export default function NewTransferPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewTransfer searchParams={searchParams} />
    </Suspense>
  );
}
