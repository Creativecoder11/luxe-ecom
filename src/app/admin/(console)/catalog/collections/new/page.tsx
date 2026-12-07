import type { Metadata } from "next";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { MigrationPending } from "@/components/admin/migration-pending";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { listCollectionProductOptions, MAX_COLLECTION_PRODUCTS } from "@/modules/catalog/collection.service";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { CollectionEditor } from "../collection-forms";

export const metadata: Metadata = { title: "New collection" };

async function NewCollection() {
  const actor = await requireStaff();
  for (const permission of ["catalog.view", "catalog.create"] as const) {
    if (!can(actor, permission)) return <AccessDenied permission={permission} />;
  }
  if (!(await gate7TablesReady())) return <MigrationPending title="New collection" />;
  const options = await listCollectionProductOptions(actor);
  return (
    <>
      <AdminPageHeader title="New collection" description="Saved as a draft. Publish it when the products are in place." />
      <CollectionEditor
        value={{ name: "", slug: "", description: "", sortOrder: "0", seoTitle: "", seoDescription: "", products: [] }}
        options={options}
        maxProducts={MAX_COLLECTION_PRODUCTS}
      />
    </>
  );
}

export default function NewCollectionPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewCollection />
    </Suspense>
  );
}
