import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Badge, Card, CardHeader, CardTitle } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { dhakaTime } from "@/lib/calendar-day";
import { NotFoundError } from "@/lib/errors";
import { formatDate } from "@/lib/format";
import { requireModule } from "@/modules/features/guard";
import { getEmployee, getLeaveBalances, listDepartments, listLinkableStaff } from "@/modules/hr/hr.service";
import { ATTENDANCE_STATUS, EMPLOYEE_STATUS, LEAVE_STATUS } from "@/modules/hr/rules";
import { can } from "@/modules/identity/actor";
import { saveEmployeeAction } from "../actions";
import { employeeFields } from "../employee-fields";
import { LeaveBalanceCard } from "../leave-balance-card";

export const metadata: Metadata = { title: "Employee" };

async function EmployeeDetail({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requireModule("hr");
  const { id } = await params;
  if (!can(actor, "hr.view")) return <AccessDenied permission="hr.view" />;
  const employee = await getEmployee(actor, id).catch((e: unknown) => {
    if (e instanceof NotFoundError) notFound();
    throw e;
  });
  const manage = can(actor, "hr.manage");
  const [departments, staff, balances] = await Promise.all([manage ? listDepartments(actor) : [], manage ? listLinkableStaff(actor, employee.id) : [], getLeaveBalances(actor, employee.id)]);
  const status = EMPLOYEE_STATUS[employee.status];
  return (
    <>
      <AdminPageHeader
        title={employee.name}
        description={<span className="flex flex-wrap items-center gap-2"><Badge tone={status.tone}>{status.label}</Badge> <span className="font-mono">{employee.code}</span> {employee.designation} {employee.department ? `· ${employee.department.name}` : ""}</span>}
      />
      <div className="grid gap-6 xl:grid-cols-[1fr_26rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader><CardTitle>Attendance, latest 31 records</CardTitle></CardHeader>
            {employee.attendances.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted-foreground">Nothing recorded yet.</p>
            ) : (
              <Table>
                <THead><tr><Th>Date</Th><Th>Status</Th><Th>In</Th><Th>Out</Th><Th>Note</Th></tr></THead>
                <TBody>
                  {employee.attendances.map((a) => (
                    <Tr key={a.id}>
                      <Td className="whitespace-nowrap">{formatDate(a.day)}</Td>
                      <Td><Badge tone={ATTENDANCE_STATUS[a.status].tone}>{ATTENDANCE_STATUS[a.status].label}</Badge></Td>
                      <Td className="tabular-nums">{a.checkIn ? dhakaTime(a.checkIn) : "—"}</Td>
                      <Td className="tabular-nums">{a.checkOut ? dhakaTime(a.checkOut) : "—"}</Td>
                      <Td className="text-muted-foreground">{a.note}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
          <Card>
            <CardHeader><CardTitle>Leave requests, latest 20</CardTitle></CardHeader>
            {employee.leaveRequests.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted-foreground">No requests.</p>
            ) : (
              <Table>
                <THead><tr><Th>Kind</Th><Th>From</Th><Th>To</Th><Th>Status</Th></tr></THead>
                <TBody>
                  {employee.leaveRequests.map((l) => (
                    <Tr key={l.id}>
                      <Td>{l.leaveType}{l.reason ? <p className="text-xs text-muted-foreground">{l.reason}</p> : null}</Td>
                      <Td className="whitespace-nowrap">{formatDate(l.startsOn)}</Td>
                      <Td className="whitespace-nowrap">{formatDate(l.endsOn)}</Td>
                      <Td><Badge tone={LEAVE_STATUS[l.status].tone}>{LEAVE_STATUS[l.status].label}</Badge>{l.decisionNote ? <p className="mt-1 text-xs text-muted-foreground">{l.decisionNote}</p> : null}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
        </div>
        <div className="space-y-6">
          <LeaveBalanceCard balances={balances} />
          <Card>
            <CardHeader><CardTitle>Details</CardTitle></CardHeader>
            <div className="px-5 pb-5">
              {manage ? (
                <RecordForm action={saveEmployeeAction} idPrefix="emp" submitLabel="Save employee" fields={employeeFields({ employee, departments, staff })} />
              ) : (
                <dl className="space-y-2 text-sm">
                  <div><dt className="text-muted-foreground">Mobile</dt><dd>{employee.phoneE164 ?? "—"}</dd></div>
                  <div><dt className="text-muted-foreground">Email</dt><dd>{employee.email ?? "—"}</dd></div>
                  <div><dt className="text-muted-foreground">Staff account</dt><dd>{employee.user?.name ?? "Not linked"}</dd></div>
                  <div><dt className="text-muted-foreground">Joined on</dt><dd>{employee.joinedOn ? formatDate(employee.joinedOn) : "—"}</dd></div>
                  <div><dt className="text-muted-foreground">Last day</dt><dd>{employee.leftOn ? formatDate(employee.leftOn) : "—"}</dd></div>
                </dl>
              )}
            </div>
          </Card>
          <Link href="/admin/hr" className="text-sm text-muted-foreground hover:underline">← All employees</Link>
        </div>
      </div>
    </>
  );
}

export default function EmployeePage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <EmployeeDetail params={params} />
    </Suspense>
  );
}
