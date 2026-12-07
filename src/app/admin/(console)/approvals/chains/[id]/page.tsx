import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert, Card } from "@/components/ui/display";
import { NotFoundError } from "@/lib/errors";
import { getChain, listApprovers } from "@/modules/approvals/approvals.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { ChainForm } from "../../chain-form";

export const metadata: Metadata = { title: "Approval chain" };

async function ChainDetail({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireModule("approvals");
  const { id } = await params;
  if (!can(actor, "approvals.manage")) return <AccessDenied permission="approvals.manage" />;
  const chain = await getChain(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const approvers = chain.openRequests === 0 ? await listApprovers(actor) : null;
  return (
    <>
      <AdminPageHeader title={chain.name} description={chain.isActive ? "Active" : "Inactive"} />
      <div className="max-w-3xl">
        {approvers ? (
          <ChainForm chain={{ id: chain.id, name: chain.name, steps: chain.approvalSteps.map((s) => (s.roleId ? { kind: "ROLE" as const, id: s.roleId } : { kind: "USER" as const, id: s.userId ?? "" })) }} roles={approvers.roles} users={approvers.users} />
        ) : (
          <>
            <Alert tone="warning" className="mb-4">{chain.openRequests} open request(s) use this chain, so it cannot be edited. Deactivate it and create another one, or wait until they are decided.</Alert>
            <Card className="p-5">
              <ol className="space-y-2 text-sm">
                {chain.approvalSteps.map((s) => <li key={s.id}><span className="text-muted-foreground">Step {s.position}</span> {s.role ? `Role: ${s.role.name}` : s.user?.name}</li>)}
              </ol>
            </Card>
          </>
        )}
      </div>
      <Link href="/admin/approvals/chains" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Approval chains</Link>
    </>
  );
}

export default function ChainPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <ChainDetail params={params} />
    </Suspense>
  );
}
