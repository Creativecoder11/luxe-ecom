import { ChevronDown, Download } from "lucide-react";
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
import { formatDateTime } from "@/lib/format";
import { listAuditLogs } from "@/modules/audit/queries";
import { can } from "@/modules/identity/actor";
import { requireStaff } from "@/modules/identity/session";

export const metadata: Metadata = { title: "Audit log" };

type SearchParams = PageProps<"/admin/audit-logs">["searchParams"];

function first(value: string | string[] | undefined): string | undefined {
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
}

function pageHref(params: URLSearchParams, page: number) {
  const next = new URLSearchParams(params);
  next.set("page", String(page));
  return `/admin/audit-logs?${next.toString()}`;
}

async function AuditContent({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireStaff();
  if (!can(actor, "audit.view")) return <AccessDenied permission="audit.view" />;
  const sp = await searchParams;
  const filters = { entityType: first(sp.entityType), action: first(sp.action), entityId: first(sp.entityId), actorId: first(sp.actor), correlationId: first(sp.request), from: first(sp.from), to: first(sp.to), page: Number(first(sp.page) ?? 1) || 1 };
  const result = await listAuditLogs(actor, filters);
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries({ entityType: filters.entityType, action: filters.action, entityId: filters.entityId, actor: filters.actorId, request: filters.correlationId, from: filters.from, to: filters.to })) if (value) query.set(key, value);
  const filtered = query.size > 0;

  return (
    <>
      <AdminPageHeader
        title="Audit log"
        description="Append-only record of privileged actions. Entries cannot be edited or deleted."
        actions={can(actor, "audit.export") ? <a href={`/admin/audit-logs/export?${query}`} className={buttonVariants({ variant: "outline" })}><Download aria-hidden="true" /> Export CSV</a> : undefined}
      />
      <form className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center" role="search" aria-label="Filter audit log">
        {filters.entityId ? <input type="hidden" name="entityId" value={filters.entityId} /> : null}
        {filters.correlationId ? <input type="hidden" name="request" value={filters.correlationId} /> : null}
        <label htmlFor="audit-entity" className="sr-only">Entity type</label>
        <Select id="audit-entity" name="entityType" defaultValue={filters.entityType ?? ""} className="sm:w-48">
          <option value="">All entities</option>
          {result.entityTypes.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </Select>
        <label htmlFor="audit-action" className="sr-only">Action starts with</label>
        <Input id="audit-action" name="action" placeholder="Action, e.g. staff." defaultValue={filters.action ?? ""} className="sm:w-64" />
        <label htmlFor="audit-actor" className="sr-only">Staff member</label>
        <Select id="audit-actor" name="actor" defaultValue={filters.actorId ?? ""} className="sm:w-44">
          <option value="">Anyone</option>
          {result.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          From <Input type="date" name="from" defaultValue={filters.from ?? ""} className="w-40" />
        </label>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          To <Input type="date" name="to" defaultValue={filters.to ?? ""} className="w-40" />
        </label>
        <button type="submit" className={buttonVariants({ variant: "outline" })}>Filter</button>
        {filtered ? <Link href="/admin/audit-logs" className={buttonVariants({ variant: "ghost" })}>Clear</Link> : null}
      </form>

      {result.rows.length === 0 ? (
        <EmptyState title={filtered ? "No audit entries match" : "No audit entries yet"} description={filtered ? "Try different filters." : undefined} />
      ) : (
        <Card>
          <Table>
            <THead>
              <tr>
                <Th>When</Th>
                <Th>Actor</Th>
                <Th>Action</Th>
                <Th>Entity</Th>
                <Th>Details</Th>
              </tr>
            </THead>
            <TBody>
              {result.rows.map((row) => (
                <Tr key={row.id} className="align-top">
                  <Td className="whitespace-nowrap text-muted-foreground">{formatDateTime(row.createdAt)}</Td>
                  <Td>
                    {row.actor ? (
                      <>
                        <p className="font-medium">{row.actor.name}</p>
                        <p className="text-xs text-muted-foreground">{row.actor.email}</p>
                      </>
                    ) : (
                      <Badge>{row.actorType.toLowerCase()}</Badge>
                    )}
                  </Td>
                  <Td><code className="text-xs">{row.action}</code></Td>
                  <Td className="text-xs">
                    {row.entityType}
                    {row.entityId ? <Link href={`/admin/audit-logs?${new URLSearchParams({ entityType: row.entityType, entityId: row.entityId })}`} title="Show every entry for this record" className="block font-mono text-subtle-foreground hover:underline">{row.entityId}</Link> : null}
                  </Td>
                  <Td className="max-w-md text-xs">
                    {row.reason ? <p className="mb-1">Reason: {row.reason}</p> : null}
                    {row.before || row.after ? (
                      <details className="group/changes">
                        <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                          Changes <ChevronDown className="size-3.5 transition-transform group-open/changes:rotate-180" aria-hidden="true" />
                        </summary>
                        <pre className="mt-2 max-h-64 overflow-auto rounded bg-surface-muted p-2 text-[0.6875rem]">
                          {JSON.stringify({ before: row.before, after: row.after }, null, 2)}
                        </pre>
                      </details>
                    ) : null}
                    {row.ipAddress ? <p className="text-subtle-foreground">IP {row.ipAddress}</p> : null}
                    {row.correlationId ? <Link href={`/admin/audit-logs?${new URLSearchParams({ request: row.correlationId })}`} title="Show every entry of this request or job" className="block font-mono text-subtle-foreground hover:underline">Request {row.correlationId.slice(0, 8)}</Link> : null}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </Card>
      )}

      <nav aria-label="Pagination" className="mt-4 flex items-center justify-between text-sm">
        <p className="text-muted-foreground">
          Page {result.page} of {result.pageCount} · {result.total} entries
        </p>
        <div className="flex gap-2">
          {result.page > 1 ? <Link className={buttonVariants({ variant: "outline", size: "sm" })} href={pageHref(query, result.page - 1)}>Previous</Link> : null}
          {result.page < result.pageCount ? <Link className={buttonVariants({ variant: "outline", size: "sm" })} href={pageHref(query, result.page + 1)}>Next</Link> : null}
        </div>
      </nav>
    </>
  );
}

export default function AuditLogPage({ searchParams }: PageProps<"/admin/audit-logs">) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <AuditContent searchParams={searchParams} />
    </Suspense>
  );
}
