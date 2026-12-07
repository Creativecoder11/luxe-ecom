import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert } from "@/components/ui/display";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { businessDate } from "@/modules/purchasing/bill-rules";
import { listBillablePurchaseOrders, listBillSuppliers } from "@/modules/purchasing/bill.service";
import { NewBillForm } from "../bill-forms";

export const metadata: Metadata = { title: "New supplier bill" };

async function NewBill() {
  const actor = await requireModule("payables");
  if (!can(actor, "payables.manage")) return <AccessDenied permission="payables.manage" />;
  if (!can(actor, "payables.view")) return <AccessDenied permission="payables.view" />;
  const [suppliers, purchaseOrders] = await Promise.all([listBillSuppliers(actor), listBillablePurchaseOrders(actor)]);
  const active = suppliers.filter((s) => s.isActive);
  return (
    <>
      <AdminPageHeader title="New supplier bill" description="Record the bill as the supplier issued it. Payments are added on the bill's page." />
      {active.length === 0 ? (
        <Alert tone="warning">Add a supplier first. <Link href="/admin/purchasing/suppliers?new" className="underline">Add supplier</Link></Alert>
      ) : (
        <NewBillForm suppliers={active.map((s) => ({ id: s.id, name: s.name }))} purchaseOrders={purchaseOrders} today={businessDate()} />
      )}
      <Link href="/admin/purchasing/bills" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← All bills</Link>
    </>
  );
}

export default function NewBillPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewBill />
    </Suspense>
  );
}
