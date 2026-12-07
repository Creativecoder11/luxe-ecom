import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { listApprovers } from "@/modules/approvals/approvals.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { ChainForm } from "../../chain-form";

export const metadata: Metadata = { title: "New approval chain" };

async function NewChain() {
  const actor = await requireModule("approvals");
  if (!can(actor, "approvals.manage")) return <AccessDenied permission="approvals.manage" />;
  const { roles, users } = await listApprovers(actor);
  return (
    <>
      <AdminPageHeader title="New approval chain" description="A request passes the steps from first to last." />
      <div className="max-w-3xl"><ChainForm roles={roles} users={users} /></div>
      <Link href="/admin/approvals/chains" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Approval chains</Link>
    </>
  );
}

export default function NewChainPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewChain />
    </Suspense>
  );
}
