import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Card } from "@/components/ui/display";
import { requireModule } from "@/modules/features/guard";
import { listDepartments, listLinkableStaff } from "@/modules/hr/hr.service";
import { can } from "@/modules/identity/actor";
import { saveEmployeeAction } from "../actions";
import { employeeFields } from "../employee-fields";

export const metadata: Metadata = { title: "Add employee" };

async function NewEmployee() {
  const actor = await requireModule("hr");
  if (!can(actor, "hr.manage")) return <AccessDenied permission="hr.manage" />;
  const [departments, staff] = await Promise.all([listDepartments(actor), listLinkableStaff(actor)]);
  return (
    <>
      <AdminPageHeader title="Add employee" description="The employee code is assigned when you save." />
      <Card className="max-w-3xl p-5">
        <RecordForm action={saveEmployeeAction} idPrefix="emp" columns={2} submitLabel="Add employee" pendingLabel="Adding…" fields={employeeFields({ departments, staff })} />
      </Card>
      <Link href="/admin/hr" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← All employees</Link>
    </>
  );
}

export default function NewEmployeePage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <NewEmployee />
    </Suspense>
  );
}
