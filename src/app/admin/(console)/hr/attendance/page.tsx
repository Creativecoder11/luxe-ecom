import { Download } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Button } from "@/components/ui/button";
import { Alert, Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input, Label, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { businessToday, isCalendarDay } from "@/lib/calendar-day";
import { requireModule } from "@/modules/features/guard";
import { getAttendanceSheet, listDepartments } from "@/modules/hr/hr.service";
import { ATTENDANCE_STATUS, MAX_EXPORT_DAYS, NO_DEPARTMENT } from "@/modules/hr/rules";
import { can } from "@/modules/identity/actor";
import { AttendanceSheet } from "./attendance-sheet";

export const metadata: Metadata = { title: "Attendance" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Attendance({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("hr");
  const sp = await searchParams;
  const manage = can(actor, "hr.manage");
  if (!can(actor, "hr.view") && !manage) return <AccessDenied permission="hr.view" />;
  const today = businessToday();
  const asked = first(sp.day);
  const day = asked && isCalendarDay(asked) ? asked : today;
  const departmentId = first(sp.department);
  const [rows, departments] = await Promise.all([getAttendanceSheet(actor, { day, departmentId }), listDepartments(actor)]);
  const future = day > today;
  return (
    <>
      <AdminPageHeader title="Attendance" description="One record per employee per day, in Dhaka time. Changing a saved record is kept as a correction in the audit log." />
      <Card className="mb-4 p-4">
        <form className="flex flex-wrap items-end gap-3" aria-label="Choose the sheet">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="att-day">Date</Label>
            <Input id="att-day" type="date" name="day" max={today} defaultValue={day} className="w-44" />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="att-dept">Department</Label>
            <Select id="att-dept" name="department" defaultValue={departmentId ?? ""} className="w-52">
              <option value="">All departments</option>
              <option value={NO_DEPARTMENT}>No department</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </div>
          <Button type="submit" variant="outline">Show sheet</Button>
        </form>
      </Card>
      {future ? <Alert tone="warning" className="mb-4">This date is in the future, so nothing can be recorded for it yet. Approved leave is shown.</Alert> : null}
      <Card className="mb-6">
        {rows.length === 0 ? (
          <EmptyState title="No employees on this sheet" description="Choose another department or date, or add employees." className="border-0" />
        ) : manage && !future ? (
          <AttendanceSheet key={`${day}-${departmentId ?? ""}`} day={day} rows={rows} />
        ) : (
          <Table>
            <THead><tr><Th>Employee</Th><Th>Status</Th><Th>In</Th><Th>Out</Th><Th>Note</Th></tr></THead>
            <TBody>
              {rows.map((r) => (
                <Tr key={r.employeeId}>
                  <Td>{r.name}<p className="font-mono text-xs text-muted-foreground">{r.code}</p></Td>
                  <Td>{r.status ? <Badge tone={ATTENDANCE_STATUS[r.status].tone}>{ATTENDANCE_STATUS[r.status].label}</Badge> : <span className="text-muted-foreground">Not recorded</span>}</Td>
                  <Td className="tabular-nums">{r.checkIn || "—"}</Td>
                  <Td className="tabular-nums">{r.checkOut || "—"}</Td>
                  <Td className="text-muted-foreground">{r.note}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {can(actor, "hr.view") ? (
        <Card className="max-w-2xl">
          <CardHeader><CardTitle>Export attendance</CardTitle></CardHeader>
          <form action="/admin/hr/attendance/export" method="get" className="flex flex-wrap items-end gap-3 px-5 pb-5">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="exp-from">From</Label>
              <Input id="exp-from" type="date" name="from" required defaultValue={`${day.slice(0, 7)}-01`} className="w-44" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="exp-to">To</Label>
              <Input id="exp-to" type="date" name="to" required defaultValue={day} className="w-44" />
            </div>
            {departmentId ? <input type="hidden" name="department" value={departmentId} /> : null}
            <Button type="submit" variant="outline"><Download /> Download CSV</Button>
            <p className="w-full text-xs text-muted-foreground">Up to {MAX_EXPORT_DAYS} days{departmentId ? ", for the department shown above" : ", all departments"}. No contact details.</p>
          </form>
        </Card>
      ) : null}
      <Link href="/admin/hr" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← HR</Link>
    </>
  );
}

export default function AttendancePage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Attendance searchParams={searchParams} />
    </Suspense>
  );
}
