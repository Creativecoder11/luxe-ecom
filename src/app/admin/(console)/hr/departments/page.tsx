import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { requireModule } from "@/modules/features/guard";
import { listDepartments } from "@/modules/hr/hr.service";
import { can } from "@/modules/identity/actor";
import { saveDepartmentAction } from "../actions";

export const metadata: Metadata = { title: "Departments" };

async function Departments() {
  const actor = await requireModule("hr");
  if (!can(actor, "hr.view") && !can(actor, "hr.manage")) return <AccessDenied permission="hr.view" />;
  const departments = await listDepartments(actor);
  const manage = can(actor, "hr.manage");
  return (
    <>
      <AdminPageHeader title="Departments" description="Inactive departments keep their employees but cannot be chosen for new ones." />
      {manage ? (
        <Card className="mb-6 max-w-xl">
          <CardHeader><CardTitle>Add a department</CardTitle></CardHeader>
          <div className="px-5 pb-5">
            <RecordForm action={saveDepartmentAction} idPrefix="dept-new" submitLabel="Add department" fields={[{ kind: "text", name: "name", label: "Name", required: true, maxLength: 80 }, { kind: "checkbox", name: "isActive", label: "Active", defaultChecked: true }]} />
          </div>
        </Card>
      ) : null}
      <Card>
        {departments.length === 0 ? (
          <EmptyState title="No departments yet" description="Departments group employees on the attendance sheet." className="border-0" />
        ) : (
          <Table>
            <THead><tr><Th>Department</Th><Th className="text-right">Employees</Th><Th>Status</Th>{manage ? <Th>Change</Th> : null}</tr></THead>
            <TBody>
              {departments.map((d) => (
                <Tr key={d.id}>
                  <Td className="font-medium">{d.name}</Td>
                  <Td className="text-right tabular-nums">{d._count.employees}</Td>
                  <Td><Badge tone={d.isActive ? "success" : "neutral"}>{d.isActive ? "Active" : "Inactive"}</Badge></Td>
                  {manage ? (
                    <Td>
                      <RecordForm
                        action={saveDepartmentAction}
                        idPrefix={`dept-${d.id}`}
                        collapsedLabel="Edit"
                        submitLabel="Save department"
                        fields={[{ kind: "hidden", name: "departmentId", value: d.id }, { kind: "text", name: "name", label: "Name", defaultValue: d.name, required: true, maxLength: 80 }, { kind: "checkbox", name: "isActive", label: "Active", defaultChecked: d.isActive }]}
                      />
                    </Td>
                  ) : null}
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      <Link href="/admin/hr" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← HR</Link>
    </>
  );
}

export default function DepartmentsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Departments />
    </Suspense>
  );
}
