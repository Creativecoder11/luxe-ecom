import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { dhakaTime } from "@/lib/calendar-day";
import { formatDate } from "@/lib/format";
import { recordApprovals } from "@/modules/approvals/records.service";
import { requireModule } from "@/modules/features/guard";
import { getMyHr } from "@/modules/hr/hr.service";
import { ATTENDANCE_STATUS, canMoveLeave, LEAVE_STATUS } from "@/modules/hr/rules";
import { RecordApprovalState } from "../../approvals/record-approval";
import { cancelMyLeaveAction, requestMyLeaveAction } from "../actions";
import { leaveFields } from "../leave-fields";
import { LeaveBalanceCard } from "../leave-balance-card";

export const metadata: Metadata = { title: "My HR" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function MyHr({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("hr");
  const sp = await searchParams;
  const mine = await getMyHr(actor, typeof sp.month === "string" ? sp.month : undefined);
  if (!mine) return <EmptyState title="No employee record is linked to your account" description="Ask an HR manager to link your staff account to your employee record." />;
  const approvals = await recordApprovals(actor, "LeaveRequest", mine.leave.map((l) => l.id));
  return (
    <>
      <AdminPageHeader title="My HR" description={`${mine.employee.name} · ${mine.employee.code}${mine.employee.department ? ` · ${mine.employee.department.name}` : ""}`} />
      <div className="grid gap-6 xl:grid-cols-[1fr_24rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader className="sm:flex-row sm:items-center sm:justify-between">
              <CardTitle>Attendance, {mine.month}</CardTitle>
              <span className="flex gap-2">
                <Link href={`/admin/hr/me?month=${mine.previousMonth}`} className={buttonVariants({ variant: "outline", size: "sm" })}>Previous month</Link>
                <Link href={`/admin/hr/me?month=${mine.nextMonth}`} className={buttonVariants({ variant: "outline", size: "sm" })}>Next month</Link>
              </span>
            </CardHeader>
            {mine.attendance.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted-foreground">Nothing recorded for this month.</p>
            ) : (
              <Table>
                <THead><tr><Th>Date</Th><Th>Status</Th><Th>In</Th><Th>Out</Th><Th>Note</Th></tr></THead>
                <TBody>
                  {mine.attendance.map((a) => (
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
            <CardHeader><CardTitle>My leave requests</CardTitle></CardHeader>
            {mine.leave.length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted-foreground">No requests yet.</p>
            ) : (
              <Table>
                <THead><tr><Th>Kind</Th><Th>Dates</Th><Th>Status</Th>{approvals ? <Th>Approval</Th> : null}<Th>Change</Th></tr></THead>
                <TBody>
                  {mine.leave.map((l) => (
                    <Tr key={l.id}>
                      <Td>{l.leaveType}{l.reason ? <p className="text-xs text-muted-foreground">{l.reason}</p> : null}</Td>
                      <Td className="whitespace-nowrap">{formatDate(l.startsOn)} – {formatDate(l.endsOn)}</Td>
                      <Td><Badge tone={LEAVE_STATUS[l.status].tone}>{LEAVE_STATUS[l.status].label}</Badge>{l.decisionNote ? <p className="mt-1 text-xs text-muted-foreground">{l.decisionNote}</p> : null}</Td>
                      {approvals ? <Td><RecordApprovalState approvals={approvals} type="LeaveRequest" id={l.id} ready={l.status === "PENDING"} /></Td> : null}
                      <Td>{canMoveLeave(l.status, "CANCELLED") ? <RecordForm action={cancelMyLeaveAction} idPrefix={`cancel-${l.id}`} submitLabel="Cancel request" pendingLabel="Cancelling…" variant="outline" confirm="This withdraws the request." fields={[{ kind: "hidden", name: "leaveId", value: l.id }]} /> : null}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
          </Card>
        </div>
        <div className="space-y-6 self-start">
          <LeaveBalanceCard balances={mine.balances} />
          <Card>
            <CardHeader><CardTitle>Ask for leave</CardTitle></CardHeader>
            <div className="px-5 pb-5">
              <RecordForm action={requestMyLeaveAction} idPrefix="my-leave" submitLabel="Request leave" pendingLabel="Requesting…" fields={leaveFields()} />
              <p className="mt-3 text-xs text-muted-foreground">
                {mine.balances ? "Annual and sick leave are checked against your balance. " : "Leave balances are not tracked yet. "}
                An approver decides each request unless the leave policy says no approval is needed. An approved leave can no longer be cancelled here.
              </p>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

export default function MyHrPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <MyHr searchParams={searchParams} />
    </Suspense>
  );
}
