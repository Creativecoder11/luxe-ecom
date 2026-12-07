import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatMoney } from "@/lib/money";
import { minorToInput } from "@/modules/catalog/admin-queries";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { getPriceList, listPriceableVariants } from "@/modules/wholesale/price-list.service";
import { Pager } from "../../../pager";
import { removeListPriceAction, removePriceRuleAction, renamePriceListAction, setListPriceAction, setPriceRuleAction } from "../../actions";
import { WholesaleNav } from "../../wholesale-nav";

export const metadata: Metadata = { title: "Price list" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function PriceListDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await requireModule("wholesale");
  if (!can(actor, "wholesale.view")) return <AccessDenied permission="wholesale.view" />;
  const q = first(sp.q);
  const manage = can(actor, "wholesale.manage");
  const [r, variants] = await Promise.all([
    getPriceList(actor, id, { q, page: Number(first(sp.page) ?? 1) || 1 }).catch((e: unknown) => {
      if (e instanceof NotFoundError) notFound();
      throw e;
    }),
    manage ? listPriceableVariants(actor) : [],
  ]);
  const c = r.list.currency;
  return (
    <>
      <AdminPageHeader title={r.list.name} description={`${r.list.code} · ${r.total} product${r.total === 1 ? "" : "s"}. Accounts pay the lowest of the list price and the breaks their quantity reaches.`} actions={<WholesaleNav />} />
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="min-w-0 space-y-4">
          <Card className="p-3">
            <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Search this list">
              <label htmlFor="pl-q" className="sr-only">Search</label>
              <Input id="pl-q" name="q" defaultValue={q ?? ""} placeholder="Product or SKU" className="h-9 w-64" />
              <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Search</button>
            </form>
          </Card>
          <Card>
            {r.rows.length === 0 ? (
              <EmptyState title={q ? "No products match" : "No prices yet"} description="Products that are not on this list are quoted at their retail price." className="m-4" />
            ) : (
              <Table>
                <THead><tr><Th>Product</Th><Th className="text-right">Retail</Th><Th className="text-right">List price</Th><Th>Quantity breaks</Th>{manage ? <Th><span className="sr-only">Change</span></Th> : null}</tr></THead>
                <TBody>
                  {r.rows.map((row) => (
                    <Tr key={row.variantId}>
                      <Td className="align-top"><p>{row.label}</p><p className="font-mono text-xs text-muted-foreground">{row.sku}</p>{row.sellable ? null : <Badge tone="warning">Not sellable</Badge>}</Td>
                      <Td className="text-right align-top tabular-nums">{row.retailMinor === null ? "—" : formatMoney(row.retailMinor, c)}</Td>
                      <Td className="text-right align-top tabular-nums">{formatMoney(row.amountMinor, c)}</Td>
                      <Td className="align-top">
                        {row.rules.length === 0 ? <span className="text-muted-foreground">None</span> : null}
                        <ul className="space-y-1">
                          {row.rules.map((rule) => (
                            <li key={rule.id} className="flex flex-wrap items-center gap-2 text-sm tabular-nums">
                              <span>from {rule.minQty}: {formatMoney(rule.amountMinor, c)}</span>
                              {manage ? <RecordForm idPrefix={`rm-${rule.id}`} action={removePriceRuleAction} submitLabel="Remove" variant="outline" confirm="Remove this break?" fields={[{ kind: "hidden", name: "listId", value: id }, { kind: "hidden", name: "ruleId", value: rule.id }]} /> : null}
                            </li>
                          ))}
                        </ul>
                      </Td>
                      {manage ? (
                        <Td className="space-y-2 align-top">
                          <RecordForm idPrefix={`price-${row.variantId}`} action={setListPriceAction} collapsedLabel="Change price" submitLabel="Save price" fields={[{ kind: "hidden", name: "listId", value: id }, { kind: "hidden", name: "variantId", value: row.variantId }, { kind: "text", name: "amount", label: "Price (৳)", defaultValue: minorToInput(row.amountMinor), required: true, inputMode: "decimal" }]} />
                          <RecordForm idPrefix={`rule-${row.variantId}`} action={setPriceRuleAction} collapsedLabel="Add break" submitLabel="Save break" fields={[{ kind: "hidden", name: "listId", value: id }, { kind: "hidden", name: "variantId", value: row.variantId }, { kind: "text", name: "minQty", label: "From quantity", required: true, inputMode: "numeric" }, { kind: "text", name: "amount", label: "Price each (৳)", required: true, inputMode: "decimal" }]} />
                          <RecordForm idPrefix={`off-${row.variantId}`} action={removeListPriceAction} collapsedLabel="Remove product" variant="danger" submitLabel="Remove product" confirm="The product and its breaks leave this list. Accounts are then quoted its retail price." fields={[{ kind: "hidden", name: "listId", value: id }, { kind: "hidden", name: "variantId", value: row.variantId }]} />
                        </Td>
                      ) : null}
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
            <Pager page={r.page} pageCount={r.pageCount} params={{ q }} basePath={`/admin/wholesale/price-lists/${id}`} />
          </Card>
        </div>
        {manage ? (
          <div className="space-y-6">
            <Card>
              <CardHeader><CardTitle>Add a product</CardTitle><CardDescription>Saving a product that is already listed changes its price.</CardDescription></CardHeader>
              <CardContent>
                <RecordForm idPrefix="add" action={setListPriceAction} submitLabel="Save price" fields={[{ kind: "hidden", name: "listId", value: id }, { kind: "select", name: "variantId", label: "Product", required: true, options: [{ value: "", label: "Choose a product" }, ...variants.map((v) => ({ value: v.id, label: v.label }))] }, { kind: "text", name: "amount", label: "Price (৳)", required: true, inputMode: "decimal" }]} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Rename</CardTitle></CardHeader>
              <CardContent>
                <RecordForm idPrefix="rename" action={renamePriceListAction} submitLabel="Save name" variant="outline" fields={[{ kind: "hidden", name: "listId", value: id }, { kind: "text", name: "name", label: "Name", defaultValue: r.list.name, required: true, maxLength: 80 }]} />
              </CardContent>
            </Card>
          </div>
        ) : null}
      </div>
    </>
  );
}

export default function PriceListPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <PriceListDetail params={params} searchParams={searchParams} />
    </Suspense>
  );
}
