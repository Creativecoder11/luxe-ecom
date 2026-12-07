import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { FILTERABLE_MOVEMENT_TYPES, listMovements } from "@/modules/inventory/inventory.service";
import { Pager } from "../../pager";

export const metadata: Metadata = { title: "Stock ledger" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
const SOURCE_LABEL: Record<string, string> = { Order: "Order", ReturnRequest: "Return", GoodsReceipt: "Goods receipt", Adjustment: "Adjustment", StockTransfer: "Transfer", WorkOrder: "Work order" };

const TYPE_LABEL: Record<string, string> = {
  OPENING_BALANCE: "Opening balance", RECEIPT: "Received", ADJUSTMENT_IN: "Adjusted in", ADJUSTMENT_OUT: "Adjusted out",
  DAMAGE: "Damaged", RESERVE: "Reserved", RELEASE: "Released", SALE: "Sold", RETURN_RESTOCK: "Returned to stock",
  TRANSFER_OUT: "Transferred out", TRANSFER_IN: "Transferred in", PRODUCTION_CONSUME: "Used in production", PRODUCTION_OUTPUT: "Produced",
};

async function Movements({ searchParams }: Pick<PageProps<"/admin/inventory/movements">, "searchParams">) {
  const actor = await requireStaff();
  if (!can(actor, "inventory.view")) return <AccessDenied permission="inventory.view" />;
  const sp = await searchParams;
  const filters = { variantId: first(sp.variant), q: first(sp.q), type: first(sp.type), warehouseId: first(sp.warehouse) };
  const result = await listMovements(actor, { ...filters, page: Number(first(sp.page) ?? 1) || 1 });
  const filtered = Boolean(filters.variantId || filters.q || filters.type || result.warehouse);
  const several = result.warehouses.length > 1;
  const only = filters.variantId ? result.rows[0]?.variant : undefined;
  const source = (m: (typeof result.rows)[number]) => {
    if (!m.sourceType) return null;
    const label = SOURCE_LABEL[m.sourceType] ?? m.sourceType;
    const href =
      m.sourceType === "Order" && m.sourceId && can(actor, "orders.view")
        ? `/admin/orders/${m.sourceId}`
        : m.sourceType === "ReturnRequest" && m.sourceId && can(actor, "returns.manage")
          ? `/admin/returns/${m.sourceId}`
          : m.purchaseOrderId && can(actor, "purchasing.view")
            ? `/admin/purchasing/${m.purchaseOrderId}`
            : null;
    return <p className="text-subtle-foreground">{href ? <Link href={href} className="underline">{label}</Link> : label}</p>;
  };
  return (
    <>
      <AdminPageHeader
        title="Stock ledger"
        description="Every stock change, with who made it and why. Entries cannot be edited or deleted."
        actions={<Link href="/admin/inventory" className={buttonVariants({ variant: "outline" })}>Stock levels</Link>}
      />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter stock movements">
          {filters.variantId ? <input type="hidden" name="variant" value={filters.variantId} /> : null}
          <label htmlFor="mv-q" className="sr-only">Search by product or SKU</label>
          <Input id="mv-q" name="q" defaultValue={filters.q ?? ""} placeholder="Product or SKU" className="h-9 w-56" />
          <label htmlFor="mv-type" className="sr-only">Type</label>
          <Select id="mv-type" name="type" defaultValue={filters.type ?? ""} className="h-9 w-48">
            <option value="">All types</option>
            {FILTERABLE_MOVEMENT_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          </Select>
          {several ? (
            <>
              <label htmlFor="mv-warehouse" className="sr-only">Warehouse</label>
              <Select id="mv-warehouse" name="warehouse" defaultValue={result.warehouse?.id ?? ""} className="h-9 w-48">
                <option value="">All warehouses</option>
                {result.warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </Select>
            </>
          ) : null}
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
          {filtered ? <Link href="/admin/inventory/movements" className={buttonVariants({ variant: "ghost", size: "sm" })}>Clear</Link> : null}
          {only ? <span className="text-muted-foreground">Only <span className="font-mono">{only.sku}</span></span> : null}
        </form>
      </Card>
      <Card>
        {result.rows.length === 0 ? (
          <EmptyState title={filtered ? "No stock movements match" : "No stock movements yet"} className="border-0" description={filtered ? "Try different filters." : "Receipts, sales, returns and adjustments appear here."} />
        ) : (
          <Table>
            <THead>
              <tr>
                <Th>When</Th>
                <Th>Product</Th>
                <Th>Type</Th>
                <Th className="text-right">On hand</Th>
                <Th className="text-right">Reserved</Th>
                <Th>By / reason</Th>
              </tr>
            </THead>
            <TBody>
              {result.rows.map((m) => (
                <Tr key={m.id}>
                  <Td className="text-xs whitespace-nowrap text-muted-foreground">{formatDateTime(m.createdAt)}</Td>
                  <Td>
                    <p className="text-sm">{can(actor, "catalog.view") ? <Link href={`/admin/catalog/products/${m.variant.product.id}`} className="hover:underline">{m.variant.product.title}</Link> : m.variant.product.title}</p>
                    <p className="font-mono text-xs text-muted-foreground">{m.variant.sku}</p>
                  </Td>
                  <Td><Badge>{TYPE_LABEL[m.type] ?? m.type}</Badge>{several ? <p className="mt-1 text-xs text-muted-foreground">{m.warehouse.name}</p> : null}</Td>
                  <Td className="text-right tabular-nums">{m.onHandDelta !== 0 ? `${m.onHandDelta > 0 ? "+" : ""}${m.onHandDelta} → ${m.onHandAfter}` : m.onHandAfter}</Td>
                  <Td className="text-right tabular-nums">{m.reservedDelta !== 0 ? `${m.reservedDelta > 0 ? "+" : ""}${m.reservedDelta} → ${m.reservedAfter}` : m.reservedAfter}</Td>
                  <Td className="text-xs">
                    <p>{m.actorName ?? (m.actorType === "CUSTOMER" ? "Customer" : m.actorType === "SYSTEM" ? "System" : "Staff")}</p>
                    {m.note || m.reason ? <p className="text-muted-foreground">{m.note || m.reason}</p> : null}
                    {source(m)}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={result.page} pageCount={result.pageCount} params={{ variant: filters.variantId, q: filters.q, type: filters.type, warehouse: result.warehouse?.id }} basePath="/admin/inventory/movements" />
      </Card>
    </>
  );
}

export default function MovementsPage({ searchParams }: PageProps<"/admin/inventory/movements">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Movements searchParams={searchParams} />
    </Suspense>
  );
}
