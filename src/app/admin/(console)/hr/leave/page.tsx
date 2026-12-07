import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Badge, Card, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { recordApprovals } from "@/modules/approvals/records.service";
import { requireModule } from "@/modules/features/guard";
import { listEmployeeOptions, listLeave } from "@/modules/hr/hr.service";
import { LEAVE_STATUS } from "@/modules/hr/rules";
import { can } from "@/modules/identity/actor";
import { RecordApprovalState } from "../../approvals/record-approval";
import { Pager } from "../../pager";
import { createLeaveAction, decideLeaveAction } from "../actions";
import { leaveFields } from "../leave-fields";

export const metadata: Metadata = { title: "Leave" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Leave({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("hr");
  const sp = await searchParams;
  const decide = can(actor, "hr.approve");
  const view = can(actor, "hr.view");
  if (!view && !decide) return <AccessDenied permission="hr.view" />;
  const status = first(sp.status);
  const [result, employees] = await Promise.all([listLeave(actor, { status, page: Number(first(sp.page) ?? 1) || 1 }), can(actor, "hr.manage") ? listEmployeeOptions(actor) : []]);
  const approvals = await recordApprovals(actor, "LeaveRequest", result.rows.map((r) => r.id));
  return (
    <>
      <AdminPageHeader title="Leave" description="Approving marks every calendar day of the request as leave, except days that already have attendance. Leave balances are not tracked: no leave policy is documented." />
      {employees.length ? (
        <Card className="mb-6 max-w-3xl">
          <CardHeader><CardTitle>Enter a request for an employee</CardTitle></CardHeader>
          <div className="px-5 pb-5">
            <RecordForm
              action={createLeaveAction}
              idPrefix="leave-new"
              columns={2}
              collapsedLabel="Enter leave request"
              submitLabel="Enter request"
              fields={[{ kind: "select", name: "employeeId", label: "Employee", required: true, wide: true, options: [{ value: "", label: "Choose an employee" }, ...employees.map((e) => ({ value: e.id, label: `${e.name} (${e.code})` }))] }, ...leaveFields()]}
            />
          </div>
        </Card>
      ) : null}
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" aria-label="Filter leave requests">
          <label htmlFor="lv-status" className="sr-only">Status</label>
          <Select id="lv-status" name="status" defaultValue={status ?? ""} className="h-9 w-48">
            <option value="">All statuses</option>
            {Object.entries(LEAVE_STATUS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
        </form>
      </Card>
      <Card>
        {result.rows.length === 0 ? (
          <EmptyState title="No leave requests" description={status ? "Choose another status." : "Requests from employees appear here."} className="border-0" />
        ) : (
          <Table>
            <THead><tr><Th>Employee</Th><Th>Kind</Th><Th>Dates</Th><Th className="text-right">Days</Th><Th>Status</Th>{approvals ? <Th>Approval</Th> : null}{decide ? <Th>Decision</Th> : null}</tr></THead>
            <TBody>
              {result.rows.map((r) => (
                <Tr key={r.id}>
                  <Td>
                    {view ? <Link href={`/admin/hr/${r.employee.id}`} className="font-medium hover:underline">{r.employee.name}</Link> : <p className="font-medium">{r.employee.name}</p>}
                    <p className="font-mono text-xs text-muted-foreground">{r.employee.code}</p>
                  </Td>
                  <Td>{r.leaveType}{r.reason ? <p className="text-xs text-muted-foreground">{r.reason}</p> : null}</Td>
                  <Td className="whitespace-nowrap">{formatDate(r.startsOn)} – {formatDate(r.endsOn)}</Td>
                  <Td className="text-right tabular-nums">{r.days}</Td>
                  <Td><Badge tone={LEAVE_STATUS[r.status].tone}>{LEAVE_STATUS[r.status].label}</Badge>{r.decisionNote ? <p className="mt-1 text-xs text-muted-foreground">{r.decisionNote}</p> : null}</Td>
                  {approvals ? <Td><RecordApprovalState approvals={approvals} type="LeaveRequest" id={r.id} ready={r.status === "PENDING"} /></Td> : null}
                  {decide ? (
                    <Td>
                      {r.status !== "PENDING" ? null : r.isOwn ? (
                        <span className="text-xs text-muted-foreground">Your own request: someone else decides it.</span>
                      ) : (
                        <RecordForm
                          action={decideLeaveAction}
                          idPrefix={`leave-${r.id}`}
                          collapsedLabel="Decide"
                          submitLabel="Save decision"
                          fields={[
                            { kind: "hidden", name: "leaveId", value: r.id },
                            { kind: "select", name: "decision", label: "Decision", required: true, options: [{ value: "", label: "Choose…" }, ...(approvals?.blocked.has(r.id) ? [] : [{ value: "APPROVED", label: "Approve" }]), { value: "REJECTED", label: "Reject" }] },
                            { kind: "text", name: "note", label: "Note", hint: "Required when you reject.", maxLength: 500 },
                          ]}
                        />
                      )}
                    </Td>
                  ) : null}
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={result.page} pageCount={result.pageCount} params={{ status }} basePath="/admin/hr/leave" />
      </Card>
      {view ? <Link href="/admin/hr" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← HR</Link> : null}
    </>
  );
}

export default function LeavePage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Leave searchParams={searchParams} />
    </Suspense>
  );
}
