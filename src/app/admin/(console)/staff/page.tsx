import { ShieldCheck, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { Input, Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { can, isOwner } from "@/modules/identity/actor";
import { OWNER_ROLE_KEY } from "@/modules/identity/permissions";
import { listRoles } from "@/modules/identity/roles.service";
import { listStaffScopes } from "@/modules/identity/scope";
import { requireStaff } from "@/modules/identity/session";
import { listStaff } from "@/modules/identity/staff.service";
import { Pager } from "../pager";
import { updateStaffProfileAction } from "./actions";
import { StaffScopeForm } from "./scope-form";
import { AddStaffForm, ResetPasswordForm, StaffRoleForm, StaffStatusForm, type RoleOption } from "./staff-forms";

export const metadata: Metadata = { title: "Staff" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

async function StaffContent({ searchParams }: Pick<PageProps<"/admin/staff">, "searchParams">) {
  const actor = await requireStaff();
  if (!can(actor, "staff.view")) return <AccessDenied permission="staff.view" />;
  const sp = await searchParams;
  const filters = { q: first(sp.q), status: first(sp.status), roleId: first(sp.role) };
  const filtered = Boolean(filters.q || filters.status || filters.roleId);
  const [result, roles, scopes] = await Promise.all([listStaff(actor, { ...filters, page: Number(first(sp.page) ?? 1) || 1 }), listRoles(actor), listStaffScopes(actor)]);
  const staff = result.rows;
  const limitable = staff.filter((m) => m.role.key !== OWNER_ROLE_KEY);
  const warehouseName = (id: string) => scopes.warehouses.find((w) => w.id === id)?.name ?? "inactive warehouse";
  const locationName = (id: string) => scopes.locations.find((l) => l.id === id)?.name ?? "inactive location";
  const manage = can(actor, "staff.manage");
  const roleOptions: RoleOption[] = roles.map((r) => ({
    id: r.id,
    name: r.name,
    assignable: r.key !== OWNER_ROLE_KEY || isOwner(actor),
  }));

  return (
    <>
      <AdminPageHeader
        title="Staff"
        description={`${result.total} staff account${result.total === 1 ? "" : "s"}${filtered ? " match" : ""}. Access is controlled by roles.`}
        actions={
          <>
            <Link href="/admin/staff/teams" className={buttonVariants({ variant: "outline" })}>
              <Users /> Teams
            </Link>
            <Link href="/admin/staff/roles" className={buttonVariants({ variant: "outline" })}>
              <ShieldCheck /> Roles & permissions
            </Link>
          </>
        }
      />

      <Card className="mb-4 p-3">
        <form className="flex flex-wrap items-center gap-2 text-sm" role="search" aria-label="Filter staff">
          <label htmlFor="st-q" className="sr-only">Search staff</label>
          <Input id="st-q" name="q" defaultValue={filters.q ?? ""} placeholder="Name, email or job title" className="h-9 w-56" />
          <label htmlFor="st-role" className="sr-only">Filter by role</label>
          <Select id="st-role" name="role" defaultValue={filters.roleId ?? ""} className="h-9 w-44">
            <option value="">All roles</option>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
          <label htmlFor="st-status" className="sr-only">Status</label>
          <Select id="st-status" name="status" defaultValue={filters.status ?? ""} className="h-9 w-36">
            <option value="">All statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="SUSPENDED">Suspended</option>
          </Select>
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
          {filtered ? <Link href="/admin/staff" className={buttonVariants({ variant: "ghost", size: "sm" })}>Clear</Link> : null}
        </form>
      </Card>

      <Card>
        {staff.length === 0 ? <EmptyState title="No staff match" description="Try different filters." className="m-4" /> : (
        <Table>
          <THead>
            <tr>
              <Th>Name</Th>
              <Th>Role</Th>
              <Th>Status</Th>
              <Th>Added</Th>
              {manage ? <Th className="text-right">Actions</Th> : null}
            </tr>
          </THead>
          <TBody>
            {staff.map((member) => {
              const self = member.id === actor.staffId;
              const protectedOwner = member.role.key === OWNER_ROLE_KEY && !isOwner(actor);
              const editable = manage && !self && !protectedOwner;
              return (
                <Tr key={member.id}>
                  <Td>
                    <p className="font-medium">
                      {member.user.name} {self ? <Badge className="ml-1">You</Badge> : null}
                    </p>
                    <p className="text-xs text-muted-foreground">{member.user.email}</p>
                    {member.jobTitle ? <p className="text-xs text-subtle-foreground">{member.jobTitle}</p> : null}
                    {manage && !protectedOwner ? (
                      <ActionForm
                        action={updateStaffProfileAction}
                        collapsedLabel="Edit details"
                        submitLabel="Save details"
                        className="mt-2 min-w-56"
                        fields={[
                          { kind: "hidden", name: "staffId", value: member.id },
                          { kind: "text", name: "name", label: "Full name", defaultValue: member.user.name, required: true },
                          { kind: "tel", name: "phone", label: "Mobile number", defaultValue: member.user.phone ?? "" },
                          { kind: "text", name: "jobTitle", label: "Job title", defaultValue: member.jobTitle ?? "" },
                        ]}
                      />
                    ) : null}
                  </Td>
                  <Td>
                    {editable ? (
                      <StaffRoleForm staffId={member.id} staffName={member.user.name} roleId={member.role.id} roles={roleOptions} />
                    ) : (
                      member.role.name
                    )}
                  </Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">
                      {member.status === "ACTIVE" ? <Badge tone="success">Active</Badge> : <Badge tone="danger">Suspended</Badge>}
                      {member.user.mustChangePassword ? <Badge tone="warning">Temporary password</Badge> : null}
                    </div>
                  </Td>
                  <Td className="whitespace-nowrap text-muted-foreground">{formatDate(member.createdAt)}</Td>
                  {manage ? (
                    <Td>
                      {editable ? (
                        <div className="flex flex-col items-end gap-1">
                          <StaffStatusForm staffId={member.id} status={member.status} />
                          {member.status === "ACTIVE" ? <ResetPasswordForm staffId={member.id} /> : null}
                        </div>
                      ) : (
                        <p className="text-right text-xs text-subtle-foreground">{self ? "Your account" : "Owner only"}</p>
                      )}
                    </Td>
                  ) : null}
                </Tr>
              );
            })}
          </TBody>
        </Table>
        )}
        <Pager page={result.page} pageCount={result.pageCount} params={{ q: filters.q, role: filters.roleId, status: filters.status }} basePath="/admin/staff" />
      </Card>

      {scopes.available && limitable.length > 0 ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Record limits</CardTitle>
            <CardDescription>Narrow what a person can work on, on top of their role. Owners are never limited.</CardDescription>
          </CardHeader>
          <ul className="divide-y divide-border px-5 pb-3">
            {limitable.map((member) => {
              const scope = scopes.byStaffId.get(member.id);
              const limits = [
                scope?.assignedOnly ? "Only assigned records" : scopes.teamOnly.has(member.id) ? "Only their teams' records" : null,
                scope?.warehouseIds.length ? `Warehouses: ${scope.warehouseIds.map(warehouseName).join(", ")}` : null,
                scope?.locationIds.length ? `Retail locations: ${scope.locationIds.map(locationName).join(", ")}` : null,
              ].filter(Boolean);
              return (
                <li key={member.id} className="grid gap-3 py-3 sm:grid-cols-[14rem_1fr]">
                  <div>
                    <p className="text-sm font-medium">{member.user.name}</p>
                    <p className="text-xs text-muted-foreground">{member.role.name}</p>
                  </div>
                  <div className="space-y-2">
                    <p className="text-sm text-muted-foreground">{limits.length ? limits.join(" · ") : "No limits"}</p>
                    {manage && (member.id !== actor.staffId || isOwner(actor)) ? (
                      <StaffScopeForm
                        staffId={member.id}
                        staffName={member.user.name}
                        value={{ assignedOnly: scope?.assignedOnly ?? false, teamOnly: scopes.teamOnly.has(member.id), warehouseIds: scope?.warehouseIds ?? [], locationIds: scope?.locationIds ?? [] }}
                        warehouses={scopes.warehouses}
                        locations={scopes.locations}
                        teamsAvailable={scopes.teams !== null}
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}

      {manage ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Add staff member</CardTitle>
            <CardDescription>
              Creates an account with a one-time temporary password. The staff member signs in at /admin/login and must
              choose their own password.
            </CardDescription>
          </CardHeader>
          <div className="px-5 pb-5">
            <AddStaffForm roles={roleOptions} />
          </div>
        </Card>
      ) : null}
    </>
  );
}

export default function StaffPage({ searchParams }: PageProps<"/admin/staff">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <StaffContent searchParams={searchParams} />
    </Suspense>
  );
}
