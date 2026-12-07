import { Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { buttonVariants } from "@/components/ui/button";
import { Alert, Badge, Card, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { listChains } from "@/modules/approvals/approvals.service";
import { parseRequiredApprovals, PROTECTED_ACTION, RECORD_TYPES } from "@/modules/approvals/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { setChainActiveAction } from "../actions";

export const metadata: Metadata = { title: "Approval chains" };

async function Chains() {
  const actor = await requireModule("approvals");
  const manage = can(actor, "approvals.manage");
  if (!can(actor, "approvals.view") && !manage) return <AccessDenied permission="approvals.manage" />;
  const chains = await listChains(actor);
  const requirement = parseRequiredApprovals(process.env.APPROVAL_REQUIRED_FOR);
  return (
    <>
      <AdminPageHeader
        title="Approval chains"
        description="A chain with open requests cannot be edited: deactivate it and create another."
        actions={manage ? <Link href="/admin/approvals/chains/new" className={buttonVariants()}><Plus /> New chain</Link> : null}
      />
      {requirement.unknown.length ? <Alert tone="danger" className="mb-4">APPROVAL_REQUIRED_FOR has names that are not record types, so they protect nothing: {requirement.unknown.join(", ")}. Use {RECORD_TYPES.join(", ")}.</Alert> : null}
      {requirement.types.size && !chains.some((c) => c.isActive) ? <Alert tone="warning" className="mb-4">Actions below need an approval, but no chain is active, so nobody can approve them.</Alert> : null}
      <Card className="mb-6 max-w-3xl p-5">
        <h2 className="font-semibold">Actions that need an approval</h2>
        {requirement.types.size ? (
          <ul className="mt-2 list-disc pl-5 text-sm">{[...requirement.types].map((t) => <li key={t}>{PROTECTED_ACTION[t]}</li>)}</ul>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">None. Requests are possible but no action waits for them. Set with APPROVAL_REQUIRED_FOR.</p>
        )}
        <p className="mt-2 text-xs text-muted-foreground">They stay blocked while a request is pending or rejected, and after the record was edited.</p>
      </Card>
      <Card>
        {chains.length === 0 ? (
          <EmptyState title="No chains yet" description="A chain lists who approves, in order." className="border-0" />
        ) : (
          <Table>
            <THead><tr><Th>Chain</Th><Th>Steps</Th><Th className="text-right">Open requests</Th><Th>Status</Th>{manage ? <Th>Change</Th> : null}</tr></THead>
            <TBody>
              {chains.map((c) => (
                <Tr key={c.id}>
                  <Td>{manage ? <Link href={`/admin/approvals/chains/${c.id}`} className="font-medium hover:underline">{c.name}</Link> : c.name}</Td>
                  <Td>{c.approvalSteps.map((s) => s.role?.name ?? s.user?.name ?? "Unknown").join(" → ")}</Td>
                  <Td className="text-right tabular-nums">{c.openRequests}</Td>
                  <Td><Badge tone={c.isActive ? "success" : "neutral"}>{c.isActive ? "Active" : "Inactive"}</Badge></Td>
                  {manage ? (
                    <Td>
                      <RecordForm
                        key={String(c.isActive)}
                        action={setChainActiveAction}
                        idPrefix={`chain-${c.id}`}
                        submitLabel={c.isActive ? "Deactivate" : "Activate"}
                        variant="outline"
                        confirm={c.isActive ? "New requests cannot use this chain. Open requests continue." : undefined}
                        fields={[{ kind: "hidden", name: "chainId", value: c.id }, { kind: "hidden", name: "active", value: c.isActive ? "false" : "true" }]}
                      />
                    </Td>
                  ) : null}
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      <Link href="/admin/approvals" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Approvals</Link>
    </>
  );
}

export default function ChainsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Chains />
    </Suspense>
  );
}
