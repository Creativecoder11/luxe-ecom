import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BreadcrumbJsonLd, JsonLd } from "@/components/storefront/json-ld";
import { Markup } from "@/components/storefront/markup";
import { StorefrontPageHeader } from "@/components/storefront/page-header";
import { extractFaq, markupSummary, parseMarkup } from "@/modules/content/markup";
import { getPublishedPages, getStorefrontPage } from "@/modules/content/page.service";

/**
 * Published pages are prerendered at build and served from the CDN (ISR); saving a page expires them via
 * CONTENT_TAG. Unknown and draft slugs render the noindex not-found page (D-020).
 */
export const instant = false;

export async function generateStaticParams() {
  const pages = await getPublishedPages();
  return pages.length ? pages.map((p) => ({ slug: p.slug })) : [{ slug: "__none__" }];
}

export async function generateMetadata({ params }: PageProps<"/pages/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const page = await getStorefrontPage(slug);
  if (!page) return { title: "Page not found", robots: { index: false } };
  const title = page.seoTitle ?? page.title;
  const description = page.seoDescription ?? markupSummary(parseMarkup(page.body)) ?? undefined;
  return { title, description, alternates: { canonical: `/pages/${page.slug}` }, openGraph: { title, description } };
}

export default async function ContentPage({ params }: PageProps<"/pages/[slug]">) {
  const { slug } = await params;
  const page = await getStorefrontPage(slug);
  if (!page) notFound();
  const blocks = parseMarkup(page.body);
  const faq = extractFaq(blocks);
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: "Home", path: "/" }, { name: page.title, path: `/pages/${page.slug}` }]} />
      {/* A single question heading is not a FAQ page. */}
      {faq.length >= 2 ? (
        <JsonLd
          data={{
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: faq.map((f) => ({ "@type": "Question", name: f.question, acceptedAnswer: { "@type": "Answer", text: f.answer } })),
          }}
        />
      ) : null}
      <StorefrontPageHeader title={page.title} />
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
        <Markup blocks={blocks} />
      </div>
    </>
  );
}
