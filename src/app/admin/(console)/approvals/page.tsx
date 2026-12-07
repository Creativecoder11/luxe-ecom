import { GitBranch, Plus, UserCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/admin/access-denied";
import { AdminPageHeader } from "@/components/admin/page-header";
import { AdminPageSkeleton } from "@/components/admin/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { Badge, Card, EmptyState } from "@/components/ui/display";
import { Select } from "@/components/ui/form-controls";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils/cn";
import { listRequests, type ApprovalView } from "@/modules/approvals/approvals.service";
import { APPROVAL_STATUS } from "@/modules/approvals/rules";
import { requireModule } from "@/modules/features/guard";
import { can } from "@/modules/identity/actor";
import { Pager } from "../pager";

export const metadata: Metadata = { title: "Approvals" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

const EMPTY: Record<ApprovalView, string> = {
  waiting: "Nothing is waiting for your decision.",
  mine: "You have not submitted a request.",
  all: "No requests yet.",
};

async function Approvals({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requireModule("approvals");
  const sp = await searchParams;
  const tabs: { key: ApprovalView; label: string }[] = [
    ...(can(actor, "approvals.decide") ? [{ key: "waiting" as const, label: "Waiting for me" }] : []),
    ...(can(actor, "approvals.request") ? [{ key: "mine" as const, label: "My requests" }] : []),
    ...(can(actor, "approvals.view") ? [{ key: "all" as const, label: "All requests" }] : []),
  ];
  const fallback = tabs[0];
  if (!fallback) return <AccessDenied permission="approvals.view" />;
  const view = (tabs.find((t) => t.key === first(sp.view)) ?? fallback).key;
  const status = view === "waiting" ? undefined : first(sp.status);
  const result = await listRequests(actor, { view, status, page: Number(first(sp.page) ?? 1) || 1 });
  return (
    <>
      <AdminPageHeader
        title="Approvals"
        description="Requests move through the steps of a chain. Nobody can decide their own request."
        actions={
          <>
            {can(actor, "approvals.decide") || can(actor, "approvals.manage") ? <Link href="/admin/approvals/delegations" className={buttonVariants({ variant: "outline" })}><UserCheck /> Delegations</Link> : null}
            {can(actor, "approvals.view") || can(actor, "approvals.manage") ? <Link href="/admin/approvals/chains" className={buttonVariants({ variant: "outline" })}><GitBranch /> Chains</Link> : null}
            {can(actor, "approvals.request") ? <Link href="/admin/approvals/new" className={buttonVariants()}><Plus /> New request</Link> : null}
          </>
        }
      />
      <nav aria-label="Requests" className="mb-4 flex flex-wrap gap-1">
        {tabs.map((t) => (
          <Link key={t.key} href={`/admin/approvals?view=${t.key}`} aria-current={t.key === view ? "page" : undefined} className={cn("rounded-md px-3 py-1.5 text-sm font-medium", t.key === view ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-surface-muted")}>
            {t.label}
          </Link>
        ))}
      </nav>
      {view === "waiting" ? null : (
        <Card className="mb-4 p-3">
          <form className="flex flex-wrap items-center gap-2 text-sm" aria-label="Filter requests">
            <input type="hidden" name="view" value={view} />
            <label htmlFor="apr-status" className="sr-only">Status</label>
            <Select id="apr-status" name="status" defaultValue={status ?? ""} className="h-9 w-48">
              <option value="">All statuses</option>
              {Object.entries(APPROVAL_STATUS).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
            </Select>
            <button type="submit" className="h-9 rounded-md border border-border-strong px-3">Filter</button>
          </form>
        </Card>
      )}
      <Card>
        {result.rows.length === 0 ? (
          <EmptyState title={EMPTY[view]} description={status ? "Choose another status." : undefined} className="border-0" />
        ) : (
          <Table>
            <THead><tr><Th>Number</Th><Th>Title</Th><Th>Chain</Th><Th>Requested by</Th><Th>Created</Th><Th>Status</Th><Th>Waiting on</Th></tr></THead>
            <TBody>
              {result.rows.map((r) => (
                <Tr key={r.id}>
                  <Td><Link href={`/admin/approvals/${r.id}`} className="font-medium whitespace-nowrap hover:underline">{r.number}</Link></Td>
                  <Td>{r.title}</Td>
                  <Td>{r.chainName}</Td>
                  <Td>{r.requestedBy}</Td>
                  <Td className="whitespace-nowrap">{formatDate(r.createdAt)}</Td>
                  <Td><Badge tone={APPROVAL_STATUS[r.status].tone}>{APPROVAL_STATUS[r.status].label}</Badge>{r.notApplied ? <Badge tone="danger" className="ml-2">Not applied</Badge> : null}</Td>
                  <Td>{r.waitingOn ?? "—"}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}
        <Pager page={result.page} pageCount={result.pageCount} params={{ view, status }} basePath="/admin/approvals" />
      </Card>
    </>
  );
}

export default function ApprovalsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<AdminPageSkeleton />}>
      <Approvals searchParams={searchParams} />
    </Suspense>
  );
}
