import type { Metadata } from "next";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Card, CardContent } from "@/components/ui/display";
import { DISTRICTS } from "@/lib/bd-geo";
import { automationAssignees } from "@/modules/automation/automation.service";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { RuleForm } from "../rule-forms";

export const metadata: Metadata = { title: "New rule" };

async function NewRule() {
  const actor = await requireModule("automation");
  if (!can(actor, "automation.manage")) return <AccessDenied permission="automation.manage" />;
  const staff = await automationAssignees(actor);
  return (
    <>
      <AdminPageHeader title="New rule" description="New rules are off until you switch them on." />
      <Card><CardContent className="pt-5"><RuleForm staff={staff} districts={DISTRICTS.map((d) => ({ code: d.code, name: d.name }))} /></CardContent></Card>
    </>
  );
}

export default function NewRulePage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewRule />
    </Suspense>
  );
}
