import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { StorefrontPageHeader } from "@/components/storefront/page-header";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState, Skeleton } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { mediaUrl } from "@/lib/media";
import { formatMoney } from "@/lib/money";
import { comparisonEnabled, getComparison, MAX_COMPARE, parseCompareItems, specValue } from "@/modules/catalog/compare";

export const metadata: Metadata = { title: "Compare products", robots: { index: false } };

/** Product comparison (PRD §6, D-080). 404 while the module is off. The list is in the address only. */
async function Comparison({ searchParams }: { searchParams: PageProps<"/compare">["searchParams"] }) {
  if (!(await comparisonEnabled())) notFound();
  const slugs = parseCompareItems((await searchParams).items);
  const { products, specLabels } = await getComparison(slugs);
  if (products.length === 0) {
    return (
      <EmptyState
        title="Nothing to compare yet"
        description={`Choose "Add to compare" on up to ${MAX_COMPARE} products, then open the comparison.`}
        action={<Link href="/shop" className={buttonVariants()}>Browse products</Link>}
      />
    );
  }
  const without = (slug: string) => products.map((p) => p.product.slug).filter((s) => s !== slug).join(",");
  const cell = (value: string | null) => value ?? <span className="text-muted-foreground">—</span>;
  return (
    <div className="overflow-x-auto rounded-2xl border border-border bg-surface">
      <Table>
        <THead>
          <tr>
            <Th className="w-40">Product</Th>
            {products.map(({ product }) => (
              <Th key={product.id} className="min-w-44 align-top">
                <Link href={`/products/${product.slug}`} className="block font-semibold hover:underline">
                  {product.media[0] ? <Image src={mediaUrl(product.media[0].key)} alt={product.media[0].alt ?? product.title} width={160} height={160} className="mb-2 aspect-square w-full max-w-40 rounded-lg object-cover" /> : null}
                  {product.title}
                </Link>
                <Link href={without(product.slug) ? `/compare?items=${without(product.slug)}` : "/compare"} className="mt-1 inline-block text-xs font-normal text-muted-foreground underline">
                  Remove
                </Link>
              </Th>
            ))}
          </tr>
        </THead>
        <TBody>
          <Tr>
            <Th scope="row">Price from</Th>
            {products.map(({ product, fromMinor }) => <Td key={product.id} className="tabular-nums">{fromMinor === null ? cell(null) : formatMoney(fromMinor, product.currency)}</Td>)}
          </Tr>
          <Tr>
            <Th scope="row">Brand</Th>
            {products.map(({ product }) => <Td key={product.id}>{cell(product.brand?.name ?? null)}</Td>)}
          </Tr>
          <Tr>
            <Th scope="row">Category</Th>
            {products.map(({ product }) => <Td key={product.id}>{cell(product.lineage.at(-1)?.name ?? null)}</Td>)}
          </Tr>
          <Tr>
            <Th scope="row">Options</Th>
            {products.map(({ product }) => <Td key={product.id}>{cell(product.axes.length ? product.axes.map((a) => `${a.label}: ${a.options.map((o) => o.label).join(", ")}`).join("; ") : null)}</Td>)}
          </Tr>
          {specLabels.map((label) => (
            <Tr key={label}>
              <Th scope="row">{label}</Th>
              {products.map(({ product }) => <Td key={product.id}>{cell(specValue(product, label))}</Td>)}
            </Tr>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

export default function ComparePage({ searchParams }: PageProps<"/compare">) {
  return (
    <>
      <StorefrontPageHeader title="Compare products" description={`Up to ${MAX_COMPARE} products side by side. Prices are today's; the cart always charges the live price.`} />
      <div className="mx-auto max-w-7xl px-4 py-12">
        <Suspense fallback={<Skeleton className="h-96 w-full rounded-2xl" />}>
          <Comparison searchParams={searchParams} />
        </Suspense>
      </div>
    </>
  );
}
