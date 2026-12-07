import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { RecordForm } from "@/components/admin/record-form";
import { Alert, Badge, Card, CardDescription, CardHeader, CardTitle, EmptyState } from "@/components/ui/display";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { listTeams } from "@/modules/identity/team.service";
import { addTeamMemberAction, removeTeamMemberAction, saveTeamAction } from "./actions";

export const metadata: Metadata = { title: "Teams" };

type Team = NonNullable<Awaited<ReturnType<typeof listTeams>>>["teams"][number];

function TeamCard({ team, canManageTeams }: { team: Team; canManageTeams: boolean }) {
  const teamId = { kind: "hidden" as const, name: "teamId", value: team.id };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{team.name} {team.isActive ? null : <Badge>Inactive</Badge>}</CardTitle>
        <CardDescription>{team.members.length} member{team.members.length === 1 ? "" : "s"}</CardDescription>
      </CardHeader>
      <div className="space-y-4 px-5 pb-5">
        {team.members.length === 0 ? <p className="text-sm text-muted-foreground">Nobody is in this team.</p> : (
          <ul className="divide-y divide-border">
            {team.members.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span>{m.name}</span>
                {team.canChangeMembers && m.removable ? (
                  <RecordForm
                    idPrefix={`remove-${team.id}-${m.id}`}
                    action={removeTeamMemberAction}
                    fields={[teamId, { kind: "hidden", name: "staffId", value: m.id }]}
                    submitLabel="Remove"
                    pendingLabel="Removing…"
                    confirm={`Remove ${m.name} from ${team.name}? Members limited to this team stop seeing ${m.name}'s records.`}
                    variant="outline"
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {team.canChangeMembers && team.isActive && team.candidates.length > 0 ? (
          <RecordForm
            idPrefix={`add-${team.id}`}
            action={addTeamMemberAction}
            fields={[teamId, { kind: "select", name: "staffId", label: "Staff member", options: [{ value: "", label: "Choose a person" }, ...team.candidates.map((c) => ({ value: c.id, label: c.name }))] }]}
            submitLabel="Add to team"
            collapsedLabel="Add member"
            variant="outline"
          />
        ) : null}
        {canManageTeams ? (
          <RecordForm
            idPrefix={`team-${team.id}`}
            action={saveTeamAction}
            fields={[teamId, { kind: "text", name: "name", label: "Team name", defaultValue: team.name, required: true, maxLength: 60 }, { kind: "checkbox", name: "isActive", label: "Active", defaultChecked: team.isActive }]}
            submitLabel="Save team"
            collapsedLabel="Edit team"
            variant="outline"
          />
        ) : null}
      </div>
    </Card>
  );
}

async function Teams() {
  const actor = await requireStaff();
  if (!can(actor, "staff.view")) return <AccessDenied permission="staff.view" />;
  const result = await listTeams(actor);
  return (
    <>
      <AdminPageHeader title="Teams" description="Being in a team changes nothing by itself. A person sees only their teams' records once that limit is set on the Staff page." />
      {result === null ? (
        <Alert tone="info">Teams are not available until the pending database migration is applied.</Alert>
      ) : (
        <>
          {result.canManageTeams ? (
            <Card className="mb-6">
              <CardHeader><CardTitle>Add a team</CardTitle></CardHeader>
              <div className="px-5 pb-5">
                <RecordForm idPrefix="new-team" action={saveTeamAction} fields={[{ kind: "text", name: "name", label: "Team name", required: true, maxLength: 60 }]} submitLabel="Add team" className="max-w-md" />
              </div>
            </Card>
          ) : null}
          {result.teams.length === 0 ? (
            <Card><EmptyState title="No teams yet" description="A team groups staff who work on each other's orders, leads, tasks and tickets." className="m-4" /></Card>
          ) : (
            <div className="grid gap-6 xl:grid-cols-2">
              {result.teams.map((t) => <TeamCard key={t.id} team={t} canManageTeams={result.canManageTeams} />)}
            </div>
          )}
        </>
      )}
      <Link href="/admin/staff" className="mt-4 inline-block text-sm text-muted-foreground hover:underline">← Staff</Link>
    </>
  );
}

export default function TeamsPage() {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Teams />
    </Suspense>
  );
}
