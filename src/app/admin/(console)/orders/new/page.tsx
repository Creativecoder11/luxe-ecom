import { randomBytes } from "node:crypto";
import type { Metadata } from "next";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert } from "@/components/ui/display";
import { DISTRICTS, DIVISIONS } from "@/lib/bd-geo";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { listOrderableVariants } from "@/modules/orders/manual-order";
import { ManualOrderForm } from "./manual-order-form";

export const metadata: Metadata = { title: "New order" };

const districtGroups = DIVISIONS.map((division) => ({
  division,
  options: DISTRICTS.filter((d) => d.division === division).map((d) => ({ code: d.code, name: d.name })),
}));

async function NewOrder() {
  const actor = await requireStaff();
  if (!can(actor, "orders.create")) return <AccessDenied permission="orders.create" />;
  const variants = await listOrderableVariants(actor);
  return (
    <>
      <AdminPageHeader
        title="New order"
        description="For orders taken on Facebook or by phone. Prices come from the catalog; stock is reserved exactly as for website orders."
      />
      {variants.length === 0 ? (
        <Alert tone="warning">There are no published products with a price yet.</Alert>
      ) : (
        <ManualOrderForm variants={variants} districtGroups={districtGroups} idempotencyKey={randomBytes(18).toString("base64url")} />
      )}
    </>
  );
}

export default function NewOrderPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewOrder />
    </Suspense>
  );
}
