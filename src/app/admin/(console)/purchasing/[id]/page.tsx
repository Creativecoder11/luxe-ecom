import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { NotFoundError } from "@/lib/errors";
import { formatDate, formatDateTime } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { recordApprovals } from "@/modules/approvals/records.service";
import { isModuleEnabled } from "@/modules/features/flags";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { requireNoLocationLimit } from "@/modules/features/guard";
import { getPurchaseOrder, getPurchaseOrderVat } from "@/modules/purchasing/purchasing.service";
import { RecordApprovalCard } from "../../approvals/record-approval";
import { PO_STATUS } from "../po-status";
import { PurchaseOrderActions, ReceiveForm } from "../po-forms";

export const metadata: Metadata = { title: "Purchase order" };

async function PurchaseOrderDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: PageProps<"/admin/purchasing/[id]">["searchParams"] }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const actor = await requireStaff();
  await requireNoLocationLimit(actor);
  if (!can(actor, "purchasing.view")) return <AccessDenied permission="purchasing.view" />;
  const po = await getPurchaseOrder(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const [approvals, vat] = await Promise.all([recordApprovals(actor, "PurchaseOrder", [po.id]), getPurchaseOrderVat(actor, po.id)]);
  const billsOn = can(actor, "payables.view") && (await isModuleEnabled(actor.businessId, "payables"));
  const seeProduct = can(actor, "catalog.view");
  const seeStock = can(actor, "inventory.view");
  const status = PO_STATUS[po.status]!;
  const receivable = ["ORDERED", "PARTIALLY_RECEIVED"].includes(po.status) && can(actor, "purchasing.manage");
  const remainingItems = po.items.filter((i) => i.quantityReceived < i.quantityOrdered);
  const label = (i: (typeof po.items)[number]) => `${i.variant.product.title}${i.variant.title && i.variant.title !== "Default" ? ` · ${i.variant.title}` : ""}`;

  return (
    <>
      <AdminPageHeader
        title={po.number}
        description={<span className="flex items-center gap-2"><Badge tone={status.tone}>{status.label}</Badge> <Link href={`/admin/purchasing/suppliers/${po.supplier.id}`} className="underline">{po.supplier.name}</Link></span>}
        actions={
          <>
            {po.status === "DRAFT" && can(actor, "purchasing.manage") ? <Link href={`/admin/purchasing/${po.id}/edit`} className={buttonVariants({ variant: "outline", size: "sm" })}>Edit draft</Link> : null}
            {billsOn ? <Link href={`/admin/purchasing/bills?filter=all&supplier=${po.supplier.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>Supplier&apos;s bills</Link> : null}
          </>
        }
      />
      {sp.created ? <Alert tone="success" className="mb-4">Draft created. Place it with the supplier when approved.</Alert> : null}
      <div className="mb-6">
        <PurchaseOrderActions
          id={po.id}
          canPlace={po.status === "DRAFT" && can(actor, "purchasing.approve") && !approvals?.blocked.has(po.id)}
          canCancel={["DRAFT", "ORDERED"].includes(po.status) && can(actor, "purchasing.manage")}
        />
      </div>
      <div className="grid gap-6 xl:grid-cols-[1fr_24rem]">
        <Card>
          <Table>
            <THead>
              <tr>
                <Th>Item</Th>
                <Th className="text-right">Ordered</Th>
                <Th className="text-right">Received</Th>
                <Th className="text-right">Unit cost</Th>
                <Th className="text-right">Line</Th>
              </tr>
            </THead>
            <TBody>
              {po.items.map((i) => (
                <Tr key={i.id}>
                  <Td>
                    <p>{seeProduct ? <Link href={`/admin/catalog/products/${i.variant.product.id}`} className="hover:underline">{label(i)}</Link> : label(i)}</p>
                    <p className="text-xs text-muted-foreground"><span className="font-mono">{i.variant.sku}</span>{seeStock ? <> · <Link href={`/admin/inventory/movements?variant=${i.variantId}`} className="underline">Stock movements</Link></> : null}</p>
                  </Td>
                  <Td className="text-right tabular-nums">{i.quantityOrdered}</Td>
                  <Td className="text-right tabular-nums">{i.quantityReceived}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(i.unitCostMinor)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(i.unitCostMinor * i.quantityOrdered)}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
          <div className="space-y-1 border-t border-border p-5 text-sm text-muted-foreground">
            <p>Receive into {po.warehouse.name}</p>
            {po.expectedAt ? <p>Expected {formatDate(po.expectedAt)}</p> : null}
            {po.notes ? <p>Notes: {po.notes}</p> : null}
          </div>
        </Card>
        <div className="space-y-6">
          <RecordApprovalCard approvals={approvals} type="PurchaseOrder" id={po.id} ready={po.status === "DRAFT"} />
          {receivable && remainingItems.length ? (
            <Card>
              <CardHeader><CardTitle>Receive goods</CardTitle></CardHeader>
              <div className="px-5 pb-5">
                <ReceiveForm id={po.id} items={remainingItems.map((i) => ({ id: i.id, label: label(i), remaining: i.quantityOrdered - i.quantityReceived }))} />
              </div>
            </Card>
          ) : null}
          <Card>
            <CardHeader><CardTitle>Receipts</CardTitle></CardHeader>
            <ul className="space-y-2 px-5 pb-5 text-sm">
              {po.receipts.length === 0 ? <li className="text-muted-foreground">Nothing received yet.</li> : null}
              {po.receipts.map((r) => <li key={r.id}><span className="font-mono">{r.number}</span> · {formatDateTime(r.receivedAt)}</li>)}
            </ul>
          </Card>
          {vat ? (
            <Card>
              <CardHeader>
                <CardTitle>VAT on this order</CardTitle>
                <CardDescription>
                  {(vat.terms.rateBasisPoints / 100).toFixed(2).replace(/\.?0+$/, "")}% · prices {vat.terms.treatment === "EXCLUSIVE" ? "exclude" : "include"} VAT · {(vat.terms.recoveryBasisPoints / 100).toFixed(2).replace(/\.?0+$/, "")}% recoverable. Recoverable VAT stays out of stock cost.
                </CardDescription>
              </CardHeader>
              <ul className="space-y-2 px-5 pb-5 text-sm">
                {vat.receipts.length === 0 ? <li className="text-muted-foreground">No VAT recorded yet: it is recorded when goods are received.</li> : null}
                {vat.receipts.map((r) => (
                  <li key={r.number} className="flex flex-wrap justify-between gap-2">
                    <span className="font-mono">{r.number}</span>
                    <span className="tabular-nums">net {formatMoney(r.netMinor)} · VAT {formatMoney(r.vatMinor)} · recoverable {formatMoney(r.recoverableMinor)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
          <Link href="/admin/purchasing" className="text-sm text-muted-foreground hover:underline">← All purchase orders</Link>
        </div>
      </div>
    </>
  );
}

export default function PurchaseOrderPage({ params, searchParams }: PageProps<"/admin/purchasing/[id]">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <PurchaseOrderDetail params={params} searchParams={searchParams} />
    </Suspense>
  );
}
