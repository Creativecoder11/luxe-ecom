import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Card } from "@/components/ui/display";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { listTradeOptions } from "@/modules/trade/trade.service";
import { createShipmentAction } from "../actions";
import { shipmentFields } from "../trade-fields";

export const metadata: Metadata = { title: "New shipment" };

async function NewShipment() {
  const actor = await requireModule("import-export");
  if (!can(actor, "trade.manage")) return <AccessDenied permission="trade.manage" />;
  const options = await listTradeOptions(actor);
  return (
    <>
      <AdminPageHeader title="New shipment" description="Saved as a draft. Documents, LC references and costs are added on the next page." />
      <Card className="max-w-3xl p-5">
        <RecordForm action={createShipmentAction} idPrefix="shipment" columns={2} submitLabel="Create shipment" pendingLabel="Creating…" fields={shipmentFields(options)} />
      </Card>
      <Link href="/admin/import-export" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← All shipments</Link>
    </>
  );
}

export default function NewShipmentPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewShipment />
    </Suspense>
  );
}
