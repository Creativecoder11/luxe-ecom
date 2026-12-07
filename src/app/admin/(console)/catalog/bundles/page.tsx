import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { MigrationPending } from "@/components/admin/migration-pending";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { getBundle, getBundleOptions, listBundles } from "@/modules/catalog/bundle.service";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { Pager } from "../../pager";
import { BundleForm, RemoveBundleButton } from "./bundle-forms";

export const metadata: Metadata = { title: "Bundles" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Bundles({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "catalog.view")) return <AccessDenied permission="catalog.view" />;
  if (!(await gate7TablesReady())) return <MigrationPending title="Bundles" />;
  const canEdit = can(actor, "catalog.update");
  const q = first(sp.q);
  const editId = first(sp.edit);
  const result = await listBundles(actor, { q, page: Number(first(sp.page) ?? 1) || 1 });
  const options = canEdit ? await getBundleOptions(actor) : null;
  const editing = canEdit && editId
    ? await getBundle(actor, editId).catch((e: unknown) => {
        if (e instanceof NotFoundError) notFound();
        throw e;
      })
    : null;

  return (
    <>
      <AdminPageHeader title="Bundles" description="Sold as one unit and stocked as the products inside. Availability is what the contents allow." />
      {sp.saved ? <Alert tone="success" className="mb-4">Bundle saved. Publish the product when it is ready.</Alert> : null}
      <form className="mb-4 flex gap-2" role="search" aria-label="Search bundles">
        <label htmlFor="bundle-q" className="sr-only">Search by product or SKU</label>
        <Input id="bundle-q" name="q" defaultValue={q ?? ""} placeholder="Search product or SKU" className="sm:w-72" />
        <button type="submit" className={buttonVariants({ variant: "outline" })}>Search</button>
      </form>
      <div className="grid gap-6 xl:grid-cols-[1fr_24rem]">
        <Card className="min-w-0 self-start">
          {result.rows.length === 0 ? (
            <EmptyState title={q ? "No bundles match" : "No bundles yet"} className="border-0" description="Create the product first, then choose what its bundle contains." action={<Link href="/admin/catalog/products/new" className={buttonVariants({ variant: "outline", size: "sm" })}>Create product</Link>} />
          ) : (
            <Table>
              <THead>
                <tr>
                  <Th>Bundle</Th>
                  <Th>Contents</Th>
                  <Th className="text-right">Price</Th>
                  <Th className="text-right">Cost</Th>
                  <Th className="text-right">Available</Th>
                  {canEdit ? <Th><span className="sr-only">Actions</span></Th> : null}
                </tr>
              </THead>
              <TBody>
                {result.rows.map((r) => (
                  <Tr key={r.variantId} className={editId === r.variantId ? "bg-accent-soft" : undefined}>
                    <Td>
                      <Link href={`/admin/catalog/products/${r.productId}`} className="font-medium hover:underline">{r.label}</Link>
                      <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span className="font-mono">{r.sku}</span>
                        {r.status === "ACTIVE" ? <Badge tone="success">Published</Badge> : <Badge>Draft</Badge>}
                        {!r.isActive ? <Badge>Inactive</Badge> : null}
                      </p>
                    </Td>
                    <Td>
                      {r.items.length ? (
                        <ul className="space-y-0.5 text-xs">{r.items.map((i) => <li key={i.sku}><span className="tabular-nums">{i.quantity} ×</span> {i.label}</li>)}</ul>
                      ) : (
                        <Badge tone="warning">No contents</Badge>
                      )}
                    </Td>
                    <Td className="text-right tabular-nums">{r.priceMinor !== null ? formatMoney(r.priceMinor) : "—"}</Td>
                    <Td className="text-right tabular-nums">{r.costMinor !== null ? formatMoney(r.costMinor) : "—"}</Td>
                    <Td className="text-right font-semibold tabular-nums">{r.available ?? "Not tracked"}</Td>
                    {canEdit ? (
                      <Td>
                        <div className="flex flex-wrap items-center gap-2">
                          <Link href={`/admin/catalog/bundles?edit=${r.variantId}`} className="text-sm font-medium hover:underline">Edit</Link>
                          {r.items.length ? <RemoveBundleButton variantId={r.variantId} label={r.label} /> : null}
                        </div>
                      </Td>
                    ) : null}
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
          <Pager page={result.page} pageCount={result.pageCount} params={{ q }} basePath="/admin/catalog/bundles" />
        </Card>
        {options ? (
          <Card className="self-start">
            <CardHeader>
              <CardTitle>{editing ? "Edit bundle" : "New bundle"}</CardTitle>
              <CardDescription>The contents of a bundle that has been ordered cannot change.</CardDescription>
            </CardHeader>
            <div className="px-5 pb-5">
              <BundleForm
                key={editing?.variantId ?? "new"}
                bundles={options.bundles}
                components={options.components}
                editing={editing ? { variantId: editing.variantId, label: editing.label, sku: editing.sku, items: editing.items.map((i) => ({ componentVariantId: i.componentVariantId, quantity: String(i.quantity) })) } : null}
              />
              {editing ? <Link href="/admin/catalog/bundles" className="mt-3 inline-block text-sm text-muted-foreground hover:underline">Create a new bundle instead</Link> : null}
            </div>
          </Card>
        ) : null}
      </div>
    </>
  );
}

export default function BundlesPage({ searchParams }: PageProps<"/admin/catalog/bundles">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Bundles searchParams={searchParams} />
    </Suspense>
  );
}
