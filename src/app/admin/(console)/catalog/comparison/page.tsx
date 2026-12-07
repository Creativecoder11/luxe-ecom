import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { listAttributes } from "@/modules/catalog/attribute.service";
import { MAX_COMPARE } from "@/modules/catalog/compare";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";

export const metadata: Metadata = { title: "Product comparison" };

/** What shoppers see when comparing (D-080). 404 while the module is off. */
async function Comparison() {
  const actor = await requireModule("comparison");
  if (!can(actor, "catalog.view")) return <AccessDenied permission="catalog.view" />;
  const attributes = await listAttributes(actor);
  return (
    <>
      <AdminPageHeader
        title="Product comparison"
        description={`Shoppers choose "Add to compare" on up to ${MAX_COMPARE} product pages and see them side by side: price, brand, category, options and every specification below. Switch it off in Settings → Modules.`}
        actions={<Link href="/compare" className={buttonVariants({ variant: "outline" })} target="_blank">Open the comparison page</Link>}
      />
      <Card>
        <CardHeader>
          <CardTitle>Specifications compared</CardTitle>
          <CardDescription>Attribute values filled in on products appear as rows. Products without a value show a dash.</CardDescription>
        </CardHeader>
        {attributes.length === 0 ? (
          <EmptyState title="No attributes yet" description="Add attributes to compare more than price, brand and category." action={<Link href="/admin/catalog/attributes" className={buttonVariants()}>Add attributes</Link>} className="m-4" />
        ) : (
          <Table>
            <THead><tr><Th>Attribute</Th><Th>Products with a value</Th></tr></THead>
            <TBody>
              {attributes.map((a) => (
                <Tr key={a.id}>
                  <Td>{a.label}</Td>
                  <Td className="tabular-nums">{a._count.productValues}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}

export default function ComparisonPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Comparison />
    </Suspense>
  );
}
