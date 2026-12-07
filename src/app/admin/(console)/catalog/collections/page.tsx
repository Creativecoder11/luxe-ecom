import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { MigrationPending } from "@/components/admin/migration-pending";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { listCollections } from "@/modules/catalog/collection.service";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { Pager } from "../../pager";

export const metadata: Metadata = { title: "Collections" };

async function Collections({ searchParams }: Pick<PageProps<"/admin/catalog/collections">, "searchParams">) {
  const actor = await requireStaff();
  if (!can(actor, "catalog.view")) return <AccessDenied permission="catalog.view" />;
  if (!(await gate7TablesReady())) return <MigrationPending title="Collections" />;
  const sp = await searchParams;
  const { rows, page, pageCount } = await listCollections(actor, Number(sp.page ?? 1));
  const canCreate = can(actor, "catalog.create");
  return (
    <>
      <AdminPageHeader
        title="Collections"
        description="Hand-picked products with their own page on the store."
        actions={canCreate ? <Link href="/admin/catalog/collections/new" className={buttonVariants()}><Plus /> New collection</Link> : null}
      />
      {sp.deleted ? <Alert tone="success" className="mb-4">Draft deleted.</Alert> : null}
      <Card>
        {rows.length === 0 ? (
          <EmptyState title="No collections yet" className="border-0" description="Create a collection, add products and publish it." />
        ) : (
          <Table>
            <THead>
              <tr>
                <Th>Collection</Th>
                <Th>Status</Th>
                <Th className="text-right">Products</Th>
                <Th className="text-right">Position</Th>
                <Th>Updated</Th>
              </tr>
            </THead>
            <TBody>
              {rows.map((c) => (
                <Tr key={c.id}>
                  <Td>
                    <Link href={`/admin/catalog/collections/${c.id}`} className="font-medium hover:underline">{c.name}</Link>
                    <p className="font-mono text-xs text-subtle-foreground">/collections/{c.slug}</p>
                  </Td>
                  <Td>{c.status === "PUBLISHED" ? <Badge tone="success">Published</Badge> : <Badge>Draft</Badge>}</Td>
                  <Td className="text-right tabular-nums">{c._count.collectionProducts}</Td>
                  <Td className="text-right tabular-nums">{c.sortOrder}</Td>
                  <Td className="text-muted-foreground">{formatDate(c.updatedAt)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={page} pageCount={pageCount} params={{}} basePath="/admin/catalog/collections" />
      </Card>
    </>
  );
}

export default function CollectionsPage({ searchParams }: PageProps<"/admin/catalog/collections">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Collections searchParams={searchParams} />
    </Suspense>
  );
}
