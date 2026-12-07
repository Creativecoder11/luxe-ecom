import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { NotFoundError } from "@/lib/errors";
import { minorToInput } from "@/modules/catalog/admin-queries";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { requireNoLocationLimit } from "@/modules/features/guard";
import { usableWarehouses } from "@/modules/inventory/warehouse-choice";
import { getPurchaseOrder, listPurchasableVariants, listSuppliers } from "@/modules/purchasing/purchasing.service";
import { PurchaseOrderForm } from "../../po-forms";

export const metadata: Metadata = { title: "Edit purchase order" };

async function EditPurchaseOrder({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireStaff();
  await requireNoLocationLimit(actor);
  if (!can(actor, "purchasing.manage")) return <AccessDenied permission="purchasing.manage" />;
  if (!can(actor, "purchasing.view")) return <AccessDenied permission="purchasing.view" />;
  const po = await getPurchaseOrder(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  if (po.status !== "DRAFT") redirect(`/admin/purchasing/${po.id}`);
  const [suppliers, variants, warehouses] = await Promise.all([listSuppliers(actor), listPurchasableVariants(actor), usableWarehouses(actor)]);
  // What the draft already has stays selectable, even when it was deactivated or archived since.
  const supplierOptions = suppliers.some((s) => s.id === po.supplierId) ? suppliers : [po.supplier, ...suppliers];
  const warehouseOptions = warehouses.some((w) => w.id === po.warehouseId) ? warehouses : [po.warehouse, ...warehouses];
  const missing = po.items.filter((i) => !variants.some((v) => v.id === i.variantId)).map((i) => ({ id: i.variantId, label: i.variant.product.title, sku: i.variant.sku, costMinor: i.unitCostMinor }));
  return (
    <>
      <AdminPageHeader title={`Edit ${po.number}`} description="Still a draft. An approval requested before this change has to be requested again." />
      <PurchaseOrderForm
        suppliers={supplierOptions.map((s) => ({ id: s.id, name: s.name }))}
        warehouses={warehouseOptions.map((w) => ({ id: w.id, name: w.name }))}
        variants={[...missing, ...variants].map((v) => ({ id: v.id, label: v.label, sku: v.sku, cost: minorToInput(v.costMinor) }))}
        draft={{
          id: po.id,
          version: po.updatedAt.toISOString(),
          supplierId: po.supplierId,
          warehouseId: po.warehouseId,
          expectedAt: po.expectedAt?.toISOString().slice(0, 10) ?? "",
          notes: po.notes ?? "",
          items: po.items.map((i) => ({ variantId: i.variantId, quantity: String(i.quantityOrdered), unitCost: minorToInput(i.unitCostMinor) })),
        }}
      />
      <Link href={`/admin/purchasing/${po.id}`} className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← {po.number}</Link>
    </>
  );
}

export default function EditPurchaseOrderPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <EditPurchaseOrder params={params} />
    </Suspense>
  );
}
