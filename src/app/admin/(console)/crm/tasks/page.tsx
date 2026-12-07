import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { ActionForm } from "@/components/admin/action-form";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Input } from "@/components/ui/form-controls";
import { formatDateTime } from "@/lib/format";
import { listAssignableStaff } from "@/modules/crm/customer-360";
import { taskDueState } from "@/modules/crm/rules";
import { listTasks, TASK_STATUS_LABEL } from "@/modules/crm/work.service";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";
import { taskFields } from "../../support/form-fields";
import { Pager } from "../../pager";
import { createTaskAction, moveTaskAction } from "../actions";

export const metadata: Metadata = { title: "Follow-ups" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

const DUE = { overdue: { label: "Overdue", tone: "danger" }, today: { label: "Due today", tone: "warning" }, upcoming: { label: "Upcoming", tone: "neutral" }, done: { label: "Done", tone: "success" } } as const;

async function Tasks({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const actor = await requireStaff();
  if (!can(actor, "customers.view")) return <AccessDenied permission="customers.view" />;
  const scope = sp.scope === "all" ? "all" : "mine";
  const status = sp.status === "done" ? "done" : "open";
  const q = first(sp.q);
  const [result, staff] = await Promise.all([listTasks(actor, { scope, status, q, page: Number(first(sp.page) ?? 1) || 1 }), listAssignableStaff(actor)]);
  const { rows: tasks, overdue } = result;
  const manage = can(actor, "customers.manage");
  const now = new Date();
  const params = { scope: scope === "all" ? "all" : undefined, status: status === "done" ? "done" : undefined, q };
  const tab = (label: string, q: string, active: boolean) => <Link href={`/admin/crm/tasks${q}`} aria-current={active ? "page" : undefined} className={`rounded-md px-3 py-1.5 text-sm ${active ? "bg-primary text-primary-foreground" : "hover:bg-surface-muted"}`}>{label}</Link>;
  return (
    <>
      <AdminPageHeader title="Follow-ups" description={status === "open" ? `${result.total} open${overdue ? `, ${overdue} overdue` : ""}. Reminders show here; nothing is sent by SMS or email yet.` : "Completed and cancelled follow-ups."} />
      <div className="mb-4 flex flex-wrap gap-1">
        {tab("My open", "", scope === "mine" && status === "open")}
        {tab("Everyone's open", "?scope=all", scope === "all" && status === "open")}
        {tab("My done", "?status=done", scope === "mine" && status === "done")}
        {tab("All done", "?scope=all&status=done", scope === "all" && status === "done")}
        <form className="flex items-center gap-2 sm:ml-auto" role="search" aria-label="Search follow-ups">
          {params.scope ? <input type="hidden" name="scope" value={params.scope} /> : null}
          {params.status ? <input type="hidden" name="status" value={params.status} /> : null}
          <label htmlFor="task-q" className="sr-only">Search follow-ups</label>
          <Input id="task-q" name="q" defaultValue={q ?? ""} placeholder="Title, customer or number" className="h-9 w-56" />
          <button type="submit" className="h-9 rounded-md border border-border-strong px-3 text-sm">Search</button>
        </form>
      </div>
      {manage ? <Card className="mb-4 p-4"><ActionForm action={createTaskAction} collapsedLabel="New follow-up" submitLabel="Assign follow-up" columns={2} fields={taskFields({}, staff, actor.userId)} /></Card> : null}
      {tasks.length === 0 ? (
        <Card><EmptyState title={q ? "No follow-ups match" : status === "open" ? "Nothing to follow up" : "Nothing here yet"} description={q ? "Try a different search." : undefined} className="m-4" /></Card>
      ) : (
        <ul className="space-y-3">
          {tasks.map((t) => {
            const due = DUE[taskDueState(t.status, t.dueAt, now)];
            const links = [
              t.order ? { href: can(actor, "orders.view") ? `/admin/orders/${t.order.id}` : null, label: t.order.number } : null,
              t.ticket ? { href: can(actor, "support.view") ? `/admin/support/${t.ticket.id}` : null, label: t.ticket.number } : null,
              t.lead ? { href: `/admin/crm/leads?stage=all&q=${t.lead.number}`, label: t.lead.number } : null,
            ].filter((l) => l !== null);
            return (
              <li key={t.id}>
                <Card className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold">{t.title}</p>
                    {t.notes ? <p className="text-muted-foreground">{t.notes}</p> : null}
                    <p className="text-muted-foreground">
                      {formatDateTime(t.dueAt)} · {t.assignee.name}
                      {t.customer ? <> · <Link href={`/admin/crm/customers/${t.customer.id}`} className="underline">{t.customer.name}</Link></> : null}
                      {links.map((l) => <span key={l.label}> · {l.href ? <Link href={l.href} className="underline">{l.label}</Link> : l.label}</span>)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={due.tone}>{status === "done" ? TASK_STATUS_LABEL[t.status] : due.label}</Badge>
                    {manage && status === "open" ? (
                      <>
                        {t.status === "OPEN" ? <ActionForm action={moveTaskAction} submitLabel="Start" variant="outline" fields={[{ kind: "hidden", name: "taskId", value: t.id }, { kind: "hidden", name: "status", value: "IN_PROGRESS" }]} /> : null}
                        <ActionForm action={moveTaskAction} submitLabel="Mark done" fields={[{ kind: "hidden", name: "taskId", value: t.id }, { kind: "hidden", name: "status", value: "COMPLETED" }]} />
                        <ActionForm action={moveTaskAction} submitLabel="Cancel" variant="outline" fields={[{ kind: "hidden", name: "taskId", value: t.id }, { kind: "hidden", name: "status", value: "CANCELLED" }]} />
                      </>
                    ) : null}
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
      <Pager page={result.page} pageCount={result.pageCount} params={params} basePath="/admin/crm/tasks" />
    </>
  );
}

export default function TasksPage({ searchParams }: PageProps<"/admin/crm/tasks">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Tasks searchParams={searchParams} />
    </Suspense>
  );
}
