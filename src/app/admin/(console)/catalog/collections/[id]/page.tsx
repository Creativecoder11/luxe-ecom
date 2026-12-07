import { ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { MigrationPending } from "@/components/admin/migration-pending";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { getCollection, listCollectionProductOptions, MAX_COLLECTION_PRODUCTS } from "@/modules/catalog/collection.service";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { CollectionEditor, CollectionLifecycle } from "../collection-forms";

export const metadata: Metadata = { title: "Collection" };

async function CollectionDetail({ params, searchParams }: PageProps<"/admin/catalog/collections/[id]">) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await requireStaff();
  if (!can(actor, "catalog.view")) return <AccessDenied permission="catalog.view" />;
  if (!(await gate7TablesReady())) return <MigrationPending title="Collection" />;
  const c = await getCollection(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const canEdit = can(actor, "catalog.update");
  const options = canEdit ? await listCollectionProductOptions(actor) : [];
  const published = c.status === "PUBLISHED";
  const canPublish = can(actor, "catalog.publish");
  const canDelete = can(actor, "catalog.delete");
  return (
    <>
      <AdminPageHeader
        title={c.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {published ? <Badge tone="success">Published</Badge> : <Badge>Draft</Badge>}
            <span className="font-mono">/collections/{c.slug}</span>
          </span>
        }
        actions={
          <>
            <Link href="/admin/catalog/collections" className={buttonVariants({ variant: "ghost" })}>All collections</Link>
            {published ? (
              <Link href={`/collections/${c.slug}`} target="_blank" className={buttonVariants({ variant: "outline" })}><ExternalLink /> View on store</Link>
            ) : null}
          </>
        }
      />
      {sp.created ? <Alert tone="success" className="mb-4">Draft created.</Alert> : null}
      <div className="space-y-6">
        {canPublish || (canDelete && !published) ? (
          <Card className="p-5">
            <CollectionLifecycle id={c.id} name={c.name} published={published} canPublish={canPublish} canDelete={canDelete} />
          </Card>
        ) : null}
        <CollectionEditor
          readOnly={!canEdit}
          value={{
            id: c.id,
            updatedAt: c.updatedAt.toISOString(),
            name: c.name,
            slug: c.slug,
            description: c.description ?? "",
            sortOrder: String(c.sortOrder),
            seoTitle: c.seoTitle ?? "",
            seoDescription: c.seoDescription ?? "",
            products: c.collectionProducts.map((p) => p.product),
          }}
          options={options}
          maxProducts={MAX_COLLECTION_PRODUCTS}
        />
      </div>
    </>
  );
}

export default function CollectionPage(props: PageProps<"/admin/catalog/collections/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <CollectionDetail {...props} />
    </Suspense>
  );
}
