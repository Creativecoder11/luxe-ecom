import type { Metadata } from "next";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Alert } from "@/components/ui/display";
import { listMappings } from "@/modules/accounting/account.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { MappingForm } from "../ledger-forms";
import { AccountsHeader } from "../shared";

export const metadata: Metadata = { title: "Posting rules" };

async function Mappings() {
  const actor = await requireModule("accounts");
  if (!can(actor, "accounting.view")) return <AccessDenied permission="accounting.view" />;
  const m = await listMappings(actor);
  return (
    <>
      <AccountsHeader active="mappings" title="Posting rules" description="Which account automatic posting uses. Changes apply to documents posted from now on." />
      {m.missing.length ? <Alert tone="warning" className="mb-4">Not set: {m.missing.join(", ")}. Documents that need them are not posted.</Alert> : null}
      <MappingForm main={m.main} expenses={m.expenses} readOnly={!can(actor, "accounting.manage")} />
    </>
  );
}

export default function MappingsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Mappings />
    </Suspense>
  );
}
