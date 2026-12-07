/** schema.org data for search engines. `<` is escaped so stored text can never close the script element. */
export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }} />;
}

/** Breadcrumb trail built from links that exist on the page. */
export function BreadcrumbJsonLd({ trail }: { trail: { name: string; path: string }[] }) {
  const base = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
  return (
    <JsonLd
      data={{
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: trail.map((t, i) => ({ "@type": "ListItem", position: i + 1, name: t.name, item: `${base}${t.path}` })),
      }}
    />
  );
}
