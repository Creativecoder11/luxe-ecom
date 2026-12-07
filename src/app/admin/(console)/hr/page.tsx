import { CalendarCheck, CalendarDays, Network, Plus, UserRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { requireModule } from "@/modules/features/guard";
import { listDepartments, listEmployees } from "@/modules/hr/hr.service";
import { EMPLOYEE_STATUS, NO_DEPARTMENT } from "@/modules/hr/rules";
import { can } from "@/modules/identity/actor";
import { Pager } from "../pager";

export const metadata: Metadata = { title: "HR" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function Employees({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("hr");
  const sp = await searchParams;
  if (!can(actor, "hr.view")) return <AccessDenied permission="hr.view" />;
  const filters = { q: first(sp.q), departmentId: first(sp.department), status: first(sp.status) };
  const [result, departments] = await Promise.all([listEmployees(actor, { ...filters, page: Number(first(sp.page) ?? 1) || 1 }), listDepartments(actor)]);
  const filtered = Boolean(filters.q || filters.departmentId || filters.status);
  return (
    <>
      <AdminPageHeader
        title="HR"
        description="Employees, attendance and leave. Payroll and leave balances are not tracked: no policy is documented for them."
        actions={
          <>
            <Link href="/admin/hr/me" className={buttonVariants({ variant: "outline" })}><UserRound /> My HR</Link>
            <Link href="/admin/hr/attendance" className={buttonVariants({ variant: "outline" })}><CalendarCheck /> Attendance</Link>
            <Link href="/admin/hr/leave" className={buttonVariants({ variant: "outline" })}><CalendarDays /> Leave</Link>
            <Link href="/admin/hr/departments" className={buttonVariants({ variant: "outline" })}><Network /> Departments</Link>
            {can(actor, "hr.manage") ? <Link href="/admin/hr/new" className={buttonVariants()}><Plus /> Add employee</Link> : null}
          </>
        }
      />
      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter employees">
          <label htmlFor="emp-q" className="sr-only">Search</label>
          <Input id="emp-q" name="q" defaultValue={filters.q ?? ""} placeholder="Name, code or designation" className="h-9 w-full sm:w-64" />
          <label htmlFor="emp-dept" className="sr-only">Department</label>
          <Select id="emp-dept" name="department" defaultValue={filters.departmentId ?? ""} className="h-9 w-48">
            <option value="">All departments</option>
            <option value={NO_DEPARTMENT}>No department</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </Select>
          <label htmlFor="emp-status" className="sr-only">Status</label>
          <Select id="emp-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-40">
            <option value="">All statuses</option>
            {Object.entries(EMPLOYEE_STATUS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
          {filtered ? <Link href="/admin/hr" className="px-2 text-muted-foreground hover:underline">Clear filters</Link> : null}
        </form>
      </Card>
      <Card>
        {result.rows.length === 0 ? (
          <EmptyState title={filtered ? "No employees match" : "No employees yet"} description={filtered ? "Change or clear the filters." : "Add departments first, then employees."} className="border-0" />
        ) : (
          <Table>
            <THead><tr><Th>Employee</Th><Th>Department</Th><Th>Contact</Th><Th>Joined</Th><Th>Status</Th></tr></THead>
            <TBody>
              {result.rows.map((e) => (
                <Tr key={e.id}>
                  <Td>
                    <Link href={`/admin/hr/${e.id}`} className="font-medium hover:underline">{e.name}</Link>
                    <p className="text-xs text-muted-foreground"><span className="font-mono">{e.code}</span>{e.designation ? ` · ${e.designation}` : ""}</p>
                  </Td>
                  <Td>{e.department?.name ?? "—"}</Td>
                  <Td className="text-xs">{e.phoneE164 ? <p>{e.phoneE164}</p> : null}{e.email ? <p>{e.email}</p> : null}{!e.phoneE164 && !e.email ? "—" : null}</Td>
                  <Td className="whitespace-nowrap">{e.joinedOn ? formatDate(e.joinedOn) : "—"}</Td>
                  <Td><Badge tone={EMPLOYEE_STATUS[e.status].tone}>{EMPLOYEE_STATUS[e.status].label}</Badge></Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={result.page} pageCount={result.pageCount} params={{ q: filters.q, department: filters.departmentId, status: filters.status }} basePath="/admin/hr" />
      </Card>
    </>
  );
}

export default function HrPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Employees searchParams={searchParams} />
    </Suspense>
  );
}
