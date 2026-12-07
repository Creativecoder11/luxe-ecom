import { PackageOpen } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BreadcrumbJsonLd } from "@/components/storefront/json-ld";
import { ProductGrid } from "@/components/storefront/product-grid";
import { StorefrontPageHeader } from "@/components/storefront/page-header";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/display";
import { getPublishedCollections, getStorefrontCollection } from "@/modules/catalog/storefront";

/**
 * Published collections are prerendered at build and served from the CDN (ISR); catalog edits expire them
 * via CATALOG_TAG. Unknown and draft slugs render the noindex not-found page (D-020).
 */
export const instant = false;

export async function generateStaticParams() {
  const collections = await getPublishedCollections();
  return collections.length ? collections.map((c) => ({ slug: c.slug })) : [{ slug: "__none__" }];
}

export async function generateMetadata({ params }: PageProps<"/collections/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const collection = await getStorefrontCollection(slug);
  if (!collection) return { title: "Collection not found", robots: { index: false } };
  const title = collection.seoTitle ?? collection.name;
  const description = collection.seoDescription ?? collection.description?.slice(0, 155) ?? `Shop ${collection.name}.`;
  return { title, description, alternates: { canonical: `/collections/${collection.slug}` }, openGraph: { title, description } };
}

export default async function CollectionPage({ params }: PageProps<"/collections/[slug]">) {
  const { slug } = await params;
  const collection = await getStorefrontCollection(slug);
  if (!collection) notFound();
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: "Shop", path: "/shop" }, { name: collection.name, path: `/collections/${collection.slug}` }]} />
      <StorefrontPageHeader title={collection.name} description={collection.description ?? undefined} />
      <div className="mx-auto max-w-7xl px-4 py-8">
        <ProductGrid
          items={collection.items}
          empty={
            <EmptyState
              icon={<PackageOpen />}
              title="Nothing available right now"
              description="The products in this collection are not on sale at the moment."
              action={<Link href="/shop" className={buttonVariants()}>Shop all products</Link>}
            />
          }
        />
      </div>
    </>
  );
}
