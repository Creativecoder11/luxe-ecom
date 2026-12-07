import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Alert, Card } from "@/components/ui/display";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { listActiveBoms, listProductionWarehouses } from "@/modules/production/production.service";
import { createWorkOrderAction } from "../actions";

export const metadata: Metadata = { title: "New work order" };

async function NewWorkOrder() {
  const actor = await requireModule("production");
  if (!can(actor, "production.manage")) return <AccessDenied permission="production.manage" />;
  const [boms, warehouses] = await Promise.all([listActiveBoms(actor), listProductionWarehouses(actor)]);
  return (
    <>
      <AdminPageHeader title="New work order" description="Saved as a draft. Releasing it fixes the material list." />
      {boms.length === 0 ? (
        <Alert tone="warning">Activate a bill of materials first. <Link href="/admin/production/boms" className="underline">Open bills of materials</Link></Alert>
      ) : (
        <Card className="max-w-2xl p-5">
          <RecordForm
            action={createWorkOrderAction}
            idPrefix="wo"
            submitLabel="Create work order"
            pendingLabel="Creating…"
            fields={[
              { kind: "select", name: "bomId", label: "Bill of materials", required: true, options: [{ value: "", label: "Choose a product" }, ...boms.map((b) => ({ value: b.id, label: b.label }))] },
              { kind: "select", name: "warehouseId", label: "Warehouse", hint: "Materials leave and finished units enter this warehouse.", required: true, defaultValue: warehouses.length === 1 ? warehouses[0]!.id : "", options: [{ value: "", label: "Choose a warehouse" }, ...warehouses.map((w) => ({ value: w.id, label: w.name }))] },
              { kind: "text", name: "plannedQty", label: "Units to make", inputMode: "numeric", required: true },
              { kind: "textarea", name: "note", label: "Note", maxLength: 500 },
            ]}
          />
        </Card>
      )}
      <Link href="/admin/production" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Work orders</Link>
    </>
  );
}

export default function NewWorkOrderPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewWorkOrder />
    </Suspense>
  );
}
