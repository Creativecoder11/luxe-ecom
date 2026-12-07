import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { MigrationPending } from "@/components/admin/migration-pending";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils/cn";
import { gate7TablesReady } from "@/modules/features/schema-ready";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { EXPIRING_SOON_DAYS } from "@/modules/inventory/traceability.rules";
import { getTraceabilityOptions, listTraceability, type TraceFilter } from "@/modules/inventory/traceability.service";
import { Pager } from "../../pager";
import { AssignForm, RecordForm, RemoveRecordForm, UnassignButton } from "./traceability-forms";

export const metadata: Metadata = { title: "Batches and serials" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

const EXPIRY_BADGE = {
  none: null,
  ok: null,
  soon: <Badge tone="warning">Expiring soon</Badge>,
  expired: <Badge tone="danger">Expired</Badge>,
};

async function Traceability({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "inventory.view")) return <AccessDenied permission="inventory.view" />;
  if (!(await gate7TablesReady())) return <MigrationPending title="Batches and serials" />;
  const canWrite = can(actor, "inventory.adjust");
  const q = first(sp.q);
  const result = await listTraceability(actor, { filter: first(sp.filter), q, page: Number(first(sp.page) ?? 1) || 1 });
  const options = canWrite ? await getTraceabilityOptions(actor) : null;
  const assignId = canWrite ? first(sp.assign) : undefined;
  const assigning = assignId ? result.rows.find((r) => r.id === assignId && !r.order && !r.inTransit) : undefined;

  const tabs: [TraceFilter, string, number | null][] = [
    ["instock", "In stock", null],
    ["expiring", `Expiring in ${EXPIRING_SOON_DAYS} days`, result.counts.expiring],
    ["expired", "Expired", result.counts.expired],
    ["assigned", "Sent to customers", null],
    ["all", "All", null],
  ];
  const href = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const merged = { filter: result.filter === "instock" ? undefined : result.filter, q, page: result.page > 1 ? String(result.page) : undefined, ...patch };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    return `/admin/inventory/traceability${p.size ? `?${p}` : ""}`;
  };

  return (
    <>
      <AdminPageHeader title="Batches and serials" description="Records for products that require a batch, expiry date or serial number. They never change stock levels." />
      <nav aria-label="Record filter" className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
        {tabs.map(([value, label, count]) => (
          <Link key={value} href={href({ filter: value === "instock" ? undefined : value, page: undefined })} aria-current={result.filter === value ? "page" : undefined}
            className={cn("-mb-px border-b-2 px-3 py-2 text-sm whitespace-nowrap", result.filter === value ? "border-primary font-semibold" : "border-transparent text-muted-foreground hover:text-foreground")}>
            {label} {count !== null ? <span className="text-xs text-subtle-foreground">{count}</span> : null}
          </Link>
        ))}
      </nav>
      <form className="mb-4 flex gap-2" role="search" aria-label="Search records">
        {result.filter !== "instock" ? <input type="hidden" name="filter" value={result.filter} /> : null}
        <label htmlFor="tr-q" className="sr-only">Search by serial, batch, lot, product or order</label>
        <Input id="tr-q" name="q" defaultValue={q ?? ""} placeholder="Serial, batch, product or order" className="sm:w-72" />
        <button type="submit" className={buttonVariants({ variant: "outline" })}>Search</button>
      </form>
      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <Card className="min-w-0 self-start">
          {result.rows.length === 0 ? (
            <EmptyState title={q ? "No records match" : "No records here"} className="border-0" description={q ? "Search all records with the All tab." : "Products use records when their tracking mode is batch and expiry, or serial."} />
          ) : (
            <Table>
              <THead>
                <tr>
                  <Th>Product</Th>
                  <Th>Serial / batch</Th>
                  <Th>Expiry</Th>
                  <Th className="text-right">Units</Th>
                  <Th>Order and warranty</Th>
                  {canWrite ? <Th><span className="sr-only">Actions</span></Th> : null}
                </tr>
              </THead>
              <TBody>
                {result.rows.map((r) => (
                  <Tr key={r.id} className={assigning?.id === r.id ? "bg-accent-soft" : undefined}>
                    <Td>
                      <p className="font-medium">{r.label}</p>
                      <p className="text-xs text-muted-foreground"><span className="font-mono">{r.sku}</span> · {r.warehouse}</p>
                    </Td>
                    <Td>
                      {r.serialNo ? <p className="font-mono">{r.serialNo}</p> : null}
                      {r.batchNo ? <p className={r.serialNo ? "text-xs text-muted-foreground" : "font-mono"}>{r.serialNo ? "Batch " : ""}{r.batchNo}</p> : null}
                      <p className="text-xs text-muted-foreground">{[r.lotNo ? `Lot ${r.lotNo}` : null, r.receiptNumber].filter(Boolean).join(" · ")}</p>
                    </Td>
                    <Td><span className="mr-2 whitespace-nowrap">{r.expiryDate ? formatDate(r.expiryDate) : "—"}</span>{EXPIRY_BADGE[r.expiry]}</Td>
                    <Td className="text-right tabular-nums">{r.quantity}</Td>
                    <Td>
                      {r.order ? (can(actor, "orders.view") ? <Link href={`/admin/orders/${r.order.id}`} className="font-mono text-sm hover:underline">{r.order.number}</Link> : <span className="font-mono text-sm">{r.order.number}</span>) : <span className="text-muted-foreground">{r.inTransit ? "In transit" : "In stock"}</span>}
                      {r.warrantyUntil ? <p className="mt-1 text-xs"><Badge tone={r.inWarranty ? "success" : "neutral"}>{r.inWarranty ? "In warranty" : "Warranty ended"}</Badge> <span className="text-muted-foreground">{formatDate(r.warrantyUntil)}</span></p> : r.warrantyMonths ? <p className="mt-1 text-xs text-muted-foreground">{r.warrantyMonths} months warranty</p> : null}
                    </Td>
                    {canWrite ? (
                      <Td>
                        <div className="flex flex-wrap items-center gap-2">
                          {r.order ? (
                            <UnassignButton recordId={r.id} orderNumber={r.order.number} />
                          ) : r.inTransit ? null : (
                            <>
                              <Link href={href({ assign: r.id })} className="text-sm font-medium hover:underline">Link to order</Link>
                              <RemoveRecordForm recordId={r.id} />
                            </>
                          )}
                        </div>
                      </Td>
                    ) : null}
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
          <Pager page={result.page} pageCount={result.pageCount} params={{ filter: result.filter === "instock" ? undefined : result.filter, q }} basePath="/admin/inventory/traceability" />
        </Card>
        {options ? (
          <div className="space-y-6">
            {assigning ? (
              <Card>
                <CardHeader>
                  <CardTitle>Link to a shipped order</CardTitle>
                  <CardDescription>{assigning.label} · <span className="font-mono">{assigning.serialNo ?? assigning.batchNo}</span></CardDescription>
                </CardHeader>
                <div className="px-5 pb-5">
                  <AssignForm key={assigning.id} recordId={assigning.id} quantity={assigning.quantity} />
                  <Link href={href({ assign: undefined })} className="mt-3 inline-block text-sm text-muted-foreground hover:underline">Close</Link>
                </div>
              </Card>
            ) : null}
            <Card>
              <CardHeader>
                <CardTitle>Record units</CardTitle>
                <CardDescription>Only units that are on hand can be recorded.</CardDescription>
              </CardHeader>
              <div className="px-5 pb-5">
                {options.variants.length ? (
                  <RecordForm variants={options.variants} warehouses={options.warehouses} receipts={options.receipts.map((r) => ({ variantId: r.variantId, id: r.id, label: `${r.number} · ${formatDate(r.receivedAt)}` }))} />
                ) : (
                  <p className="text-sm text-muted-foreground">No product uses batch, expiry or serial tracking yet.</p>
                )}
              </div>
            </Card>
          </div>
        ) : null}
      </div>
    </>
  );
}

export default function TraceabilityPage({ searchParams }: PageProps<"/admin/inventory/traceability">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Traceability searchParams={searchParams} />
    </Suspense>
  );
}
