import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Alert, Card } from "@/components/ui/display";
import { listRequestableChains } from "@/modules/approvals/approvals.service";
import { REFERENCE_TYPES } from "@/modules/approvals/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { createRequestAction } from "../actions";

export const metadata: Metadata = { title: "New approval request" };

async function NewRequest() {
  const actor = await requireModule("approvals");
  if (!can(actor, "approvals.request")) return <AccessDenied permission="approvals.request" />;
  const chains = await listRequestableChains(actor);
  return (
    <>
      <AdminPageHeader title="New approval request" description="A decision on a request entered here is recorded only. To have it carried out, request approval on the page of the purchase order, leave request, journal entry or commission." />
      {chains.length === 0 ? (
        <Alert tone="warning">There is no active approval chain yet. Someone who manages approval chains has to create one.</Alert>
      ) : (
        <Card className="max-w-2xl p-5">
          <RecordForm
            action={createRequestAction}
            idPrefix="apr"
            columns={2}
            submitLabel="Submit request"
            pendingLabel="Submitting…"
            fields={[
              { kind: "select", name: "chainId", label: "Approval chain", required: true, wide: true, options: [{ value: "", label: "Choose a chain" }, ...chains.map((c) => ({ value: c.id, label: `${c.name} (${c._count.approvalSteps} step${c._count.approvalSteps === 1 ? "" : "s"})` }))] },
              { kind: "text", name: "title", label: "Title", required: true, wide: true, maxLength: 160 },
              { kind: "textarea", name: "detail", label: "Detail", wide: true, rows: 5, maxLength: 4000 },
              { kind: "select", name: "entityType", label: "Refers to", options: [{ value: "", label: "Nothing" }, ...REFERENCE_TYPES.map((t) => ({ value: t, label: t }))] },
              { kind: "text", name: "entityId", label: "Reference number", placeholder: "e.g. PO-000012", maxLength: 80 },
            ]}
          />
        </Card>
      )}
      <Link href="/admin/approvals" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Approvals</Link>
    </>
  );
}

export default function NewRequestPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewRequest />
    </Suspense>
  );
}
