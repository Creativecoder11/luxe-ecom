import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { ORDER_STATUS_LABEL } from "@/modules/orders/labels";
import { getReturnableLines, RETURN_REASONS } from "@/modules/returns/return.service";
import { RETURNABLE_ORDER } from "@/modules/returns/rules";
import { NewReturnForm } from "../return-forms";

export const metadata: Metadata = { title: "New return" };

async function NewReturn({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "returns.manage")) return <AccessDenied permission="returns.manage" />;
  const orderId = typeof sp.order === "string" ? sp.order : "";
  if (!orderId) notFound();
  const { order, lines } = await getReturnableLines(actor.businessId, orderId, actor).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  return (
    <>
      <AdminPageHeader title={`New return · ${order.number}`} description="Choose what is coming back. Stock is restocked only after inspection." />
      {!RETURNABLE_ORDER.has(order.status) ? (
        <Alert tone="warning">This order is “{ORDER_STATUS_LABEL[order.status]}”. Only delivered orders can be returned. <Link href={`/admin/orders/${order.id}`} className="underline">Back to the order</Link></Alert>
      ) : (
        <NewReturnForm
          orderId={order.id}
          reasons={RETURN_REASONS}
          lines={lines.map((l) => ({ id: l.id, label: l.variantTitle ? `${l.productTitle} (${l.variantTitle})` : l.productTitle, sku: l.sku, returnable: l.returnable, ordered: l.quantity }))}
        />
      )}
      {can(actor, "orders.view") ? <Link href={`/admin/orders/${order.id}`} className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Order {order.number}</Link> : null}
    </>
  );
}

export default function NewReturnPage({ searchParams }: PageProps<"/admin/returns/new">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewReturn searchParams={searchParams} />
    </Suspense>
  );
}
